import { createInboxProjectionFence } from './inboxProjectionFence';
import { subscribeCanonicalRefresh, createCanonicalRefreshGate } from './canonicalRefresh';
import { formatMoneyMinor } from './ordersView';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  OnlineOrderMutationLock,
  type OnlineOrderAcceptanceConfirmation,
  type OrdersWorkspace,
} from '@tux/application';
import {
  moneyMinor,
  paymentMethodAllowedForDeliveryZone,
  paymentMethodSupportsChannel,
  type MoneyMinor,
  type OrderSnapshot,
} from '@tux/domain';
import type { CachedOnlineOrderRequest } from '@tux/persistence';
import { IndexedDbOnlineOrderInboxStore } from '@tux/persistence/browser';
import type { TuxOnlineOrdersApi } from '@tux/platform-contracts';
import {
  createOperationsOnlineOrderAcceptanceClient,
  createOperationsOrdersClient,
  createOperationsSessionClient,
  type OperationsOrdersClient,
} from './sessionClient';
import {
  createOnlineOrderInboxRuntime,
  type OnlineOrderInboxRuntimeClient,
  type OnlineOrderInboxSnapshot,
} from './onlineOrderInboxClient';
import { BrowserOnlineOrderOperationsRemote } from './onlineOrderInboxSync';
import { findBrowserCommittedOnlineOrder } from './browserOnlineOrderAcceptanceRecovery';
import {
  OnlineOrderRequestedItems,
  parseOnlineOrderRequestedItems,
} from './OnlineOrderRequestedItems';
import {
  OnlinePaymentAllocationList,
  onlinePaymentLabel,
  readOnlinePaymentPlan,
} from './OnlinePaymentPlan';
import './OnlineOrderInboxPanel.css';

const EMPTY_SNAPSHOT: OnlineOrderInboxSnapshot = {
  requests: [],
  syncState: 'CACHED',
  errorMessage: null,
};

type OnlineOrderAcceptanceClient = {
  accept(
    request: CachedOnlineOrderRequest,
    confirmation: OnlineOrderAcceptanceConfirmation,
  ): ReturnType<TuxOnlineOrdersApi['accept']>;
};
export type OperationsOnlineOrderInboxClient = OnlineOrderInboxRuntimeClient &
  OnlineOrderAcceptanceClient;

let browserStorePromise: Promise<IndexedDbOnlineOrderInboxStore> | null = null;
let browserClientPromise: Promise<OnlineOrderInboxRuntimeClient> | null = null;
let browserAcceptanceClient: OnlineOrderAcceptanceClient | null = null;
const browserOnlineOrderMutations = new OnlineOrderMutationLock();

function money(minor: number): string {
  return formatMoneyMinor(moneyMinor(minor));
}

function parseMinorInput(value: string): MoneyMinor | null {
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, fraction = ''] = trimmed.split('.');
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(minor) ? moneyMinor(minor) : null;
}

function fulfillmentLabel(request: CachedOnlineOrderRequest): string {
  return request.fulfillmentPreference === 'DELIVERY' ? 'Delivery' : 'Pickup';
}

function paymentLabel(request: CachedOnlineOrderRequest): string {
  switch (request.paymentPreference) {
    case 'CASH':
      return 'Cash requested';
    case 'INSTAPAY':
      return 'Instapay requested';
    case 'MIXED':
      return 'Split payment requested';
  }
}

function missingFacts(request: CachedOnlineOrderRequest): readonly string[] {
  return [
    ...(request.fulfillmentPreference === 'DELIVERY' ? ['delivery zone and fee'] : []),
    'payment details for this older request',
  ];
}

async function browserOnlineOrderInboxStore(): Promise<IndexedDbOnlineOrderInboxStore> {
  if (browserStorePromise === null) {
    browserStorePromise = (async () => {
      const store = new IndexedDbOnlineOrderInboxStore();
      await store.initialize();
      return store;
    })();
  }
  return browserStorePromise;
}

async function browserOnlineOrderInboxClient(): Promise<OnlineOrderInboxRuntimeClient> {
  if (browserClientPromise === null) {
    browserClientPromise = (async () => {
      const store = await browserOnlineOrderInboxStore();
      const sessionClient = createOperationsSessionClient();
      return createOnlineOrderInboxRuntime({
        getActiveShopId: async () => {
          const state = await sessionClient.getState();
          if (!state.ok || state.value.status !== 'ACTIVE') {
            throw new Error('Active worker session required for online-order review.');
          }
          return state.value.shopId;
        },
        store,
        remote: new BrowserOnlineOrderOperationsRemote(),
      });
    })();
  }
  return browserClientPromise;
}

function acceptanceClient(): OnlineOrderAcceptanceClient {
  browserAcceptanceClient ??= createOperationsOnlineOrderAcceptanceClient();
  return browserAcceptanceClient;
}

async function reconcileBrowserAcceptedOrders(requestId?: string): Promise<boolean> {
  const store = await browserOnlineOrderInboxStore();
  const state = await createOperationsSessionClient().getState();
  if (!state.ok || state.value.status !== 'ACTIVE') {
    throw new Error('Active worker session required for online-order review.');
  }
  const shopId = state.value.shopId;
  let requests: readonly CachedOnlineOrderRequest[];
  if (requestId === undefined) {
    requests = await store.list(shopId);
  } else {
    const request = await store.get(shopId, requestId);
    requests = request === null ? [] : [request];
  }

  let reconciled = false;
  for (const request of requests) {
    if (request.status !== 'PROCESSING' || request.processingOrderId === null) continue;
    if (await findBrowserCommittedOnlineOrder(shopId, request.processingOrderId)) {
      await store.markAccepted(shopId, request.requestId, request.processingOrderId);
      reconciled = true;
    }
  }
  return reconciled;
}

export function createOperationsOnlineOrderInboxClient(): OperationsOnlineOrderInboxClient {
  const desktop = window.tuxDesktop?.onlineOrders;
  if (desktop !== undefined) {
    return {
      ...desktop,
      accept: (request, confirmation) => desktop.accept(request.requestId, confirmation),
    };
  }

  return {
    load: async () => {
      await reconcileBrowserAcceptedOrders();
      return (await browserOnlineOrderInboxClient()).load();
    },
    claim: async (requestId) => {
      return browserOnlineOrderMutations.run(requestId, async () => {
        return (await browserOnlineOrderInboxClient()).claim(requestId);
      });
    },
    release: async (requestId, processingOrderId) => {
      return browserOnlineOrderMutations.run(requestId, async () => {
        const reconciled = await reconcileBrowserAcceptedOrders(requestId);
        if (reconciled) throw new Error('Online order has already been accepted locally.');
        return (await browserOnlineOrderInboxClient()).release(requestId, processingOrderId);
      });
    },
    reject: async (requestId, processingOrderId, reason) => {
      return browserOnlineOrderMutations.run(requestId, async () => {
        const reconciled = await reconcileBrowserAcceptedOrders(requestId);
        if (reconciled) throw new Error('Online order has already been accepted locally.');
        return (await browserOnlineOrderInboxClient()).reject(requestId, processingOrderId, reason);
      });
    },
    accept: async (request, confirmation) => {
      return browserOnlineOrderMutations.run(request.requestId, async () => {
        const reconciled = await reconcileBrowserAcceptedOrders(request.requestId);
        if (reconciled) throw new Error('Online order has already been accepted locally.');
        const store = await browserOnlineOrderInboxStore();
        const state = await createOperationsSessionClient().getState();
        if (!state.ok || state.value.status !== 'ACTIVE') {
          throw new Error('Active worker session required for online-order acceptance.');
        }
        const trusted = await store.get(state.value.shopId, request.requestId);
        if (
          trusted === null ||
          trusted.status !== 'PROCESSING' ||
          trusted.processingOrderId === null
        ) {
          throw new Error('A trusted PROCESSING online-order claim is required before acceptance.');
        }
        const result = await acceptanceClient().accept(trusted, confirmation);
        if (result.ok) {
          await store.markAccepted(
            state.value.shopId,
            trusted.requestId,
            trusted.processingOrderId,
          );
        }
        return result;
      });
    },
    subscribe: (listener) => {
      let active = true;
      let unsubscribe = (): void => undefined;
      void browserOnlineOrderInboxClient().then((client) => {
        if (!active) return;
        unsubscribe = client.subscribe(listener);
      });
      return () => {
        active = false;
        unsubscribe();
      };
    },
  };
}

function ModernOnlineOrderAcceptance({
  request,
  workspace,
  busy,
  onAccept,
}: {
  readonly request: CachedOnlineOrderRequest;
  readonly workspace: OrdersWorkspace;
  readonly busy: boolean;
  readonly onAccept: (
    request: CachedOnlineOrderRequest,
    confirmation: OnlineOrderAcceptanceConfirmation,
  ) => void | Promise<void>;
}) {
  const behavior = request.fulfillmentPreference === 'PICKUP' ? 'TAKE_AWAY' : 'DELIVERY';
  const types = workspace.configuration.orderTypes.filter(
    (type) => type.active && type.behavior === behavior,
  );
  const orderType = types.length === 1 ? types[0] : undefined;
  const zone =
    behavior === 'DELIVERY'
      ? workspace.configuration.deliveryZones.find(
          (zone) =>
            zone.active &&
            zone.id === request.deliveryZoneId &&
            zone.feeMinor === request.deliveryFeeMinor,
        )
      : undefined;
  const originalZoneId = behavior === 'DELIVERY' ? request.deliveryZoneId : null;
  const originalFee =
    behavior === 'DELIVERY' &&
    request.deliveryFeeMinor !== null &&
    Number.isSafeInteger(request.deliveryFeeMinor) &&
    request.deliveryFeeMinor >= 0
      ? moneyMinor(request.deliveryFeeMinor)
      : null;
  if (
    !orderType ||
    (behavior === 'DELIVERY' &&
      (!originalZoneId ||
        originalFee === null ||
        !request.deliveryZoneName?.trim() ||
        !request.deliveryAddress?.trim()))
  )
    return (
      <p className="online-order-warning" role="alert">
        The original order details cannot be confirmed. Ask an owner to review the request or reject
        it with a reason.
      </p>
    );
  return (
    <>
      {behavior === 'DELIVERY' && !zone && (
        <p className="online-order-warning" role="status">
          The delivery zone has changed since this order was placed. Accept only if you can deliver
          at the original fee, or reject with a reason.
        </p>
      )}
      <button
        className="board-primary-button"
        type="button"
        disabled={busy}
        onClick={() =>
          void onAccept(request, {
            orderTypeId: orderType.id,
            deliveryZoneId: originalZoneId,
            finalDeliveryFeeMinor: originalFee,
            payment: { mode: 'NONE' },
          })
        }
      >
        Accept order
      </button>
    </>
  );
}

function OnlineOrderAcceptanceForm({
  request,
  workspace,
  busy,
  onAccept,
}: {
  readonly request: CachedOnlineOrderRequest;
  readonly workspace: OrdersWorkspace;
  readonly busy: boolean;
  readonly onAccept: (
    request: CachedOnlineOrderRequest,
    confirmation: OnlineOrderAcceptanceConfirmation,
  ) => void | Promise<void>;
}) {
  const [orderTypeId, setOrderTypeId] = useState('');
  const [deliveryZoneId, setDeliveryZoneId] = useState('');
  const [paymentMethodId, setPaymentMethodId] = useState('');
  const [cashReceived, setCashReceived] = useState('');
  const [paymentReference, setPaymentReference] = useState('');
  const [manualConfirmed, setManuallyConfirmed] = useState(false);

  const requiredBehavior = request.fulfillmentPreference === 'DELIVERY' ? 'DELIVERY' : 'TAKE_AWAY';
  const orderTypes = workspace.configuration.orderTypes.filter(
    (orderType) => orderType.active && orderType.behavior === requiredBehavior,
  );
  const deliveryZones = workspace.configuration.deliveryZones.filter((zone) => zone.active);
  const selectedOrderType = orderTypes.find((orderType) => orderType.id === orderTypeId) ?? null;
  const selectedZone = deliveryZones.find((zone) => zone.id === deliveryZoneId) ?? null;
  const paymentMethodZoneRules = workspace.configuration.settings?.paymentMethodZoneRules;
  const paymentDeliveryZoneId =
    request.fulfillmentPreference === 'DELIVERY' ? selectedZone?.id : null;
  const paymentMethods = workspace.configuration.paymentMethods.filter(
    (method) =>
      method.active &&
      paymentMethodSupportsChannel(method, 'ONLINE') &&
      paymentMethodAllowedForDeliveryZone(method, paymentDeliveryZoneId, paymentMethodZoneRules),
  );
  const selectedPayment = paymentMethods.find((method) => method.id === paymentMethodId) ?? null;
  const finalFeeMinor =
    request.fulfillmentPreference === 'DELIVERY' ? (selectedZone?.feeMinor ?? null) : null;
  const cashReceivedMinor =
    selectedPayment?.logicType === 'CASH' ? parseMinorInput(cashReceived) : null;

  const deliveryReady =
    request.fulfillmentPreference === 'PICKUP' || (selectedZone !== null && finalFeeMinor !== null);
  const paymentReady =
    selectedPayment !== null &&
    (selectedPayment.logicType !== 'CASH' || cashReceivedMinor !== null) &&
    (!selectedPayment.requiresReference || paymentReference.trim().length > 0) &&
    (!selectedPayment.manualConfirmationRequired || manualConfirmed);
  const canSubmit = selectedOrderType !== null && deliveryReady && paymentReady && !busy;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!canSubmit || selectedOrderType === null || selectedPayment === null) return;
    const confirmation: OnlineOrderAcceptanceConfirmation = {
      orderTypeId: selectedOrderType.id,
      deliveryZoneId:
        request.fulfillmentPreference === 'DELIVERY' ? (selectedZone?.id ?? null) : null,
      finalDeliveryFeeMinor: request.fulfillmentPreference === 'DELIVERY' ? finalFeeMinor : null,
      payment: {
        mode: 'SINGLE',
        methodId: selectedPayment.id,
        cashReceivedMinor: selectedPayment.logicType === 'CASH' ? cashReceivedMinor : null,
        reference: selectedPayment.requiresReference ? paymentReference : null,
        manualConfirmed: selectedPayment.manualConfirmationRequired ? manualConfirmed : false,
      },
    };
    void onAccept(request, confirmation);
  }

  return (
    <form className="online-order-reject-form online-order-acceptance-form" onSubmit={submit}>
      <div className="online-order-confirmed-authority">
        <span>Current operator</span>
        <strong>{workspace.operator.displayName}</strong>
      </div>
      <div className="online-order-acceptance-fields">
        <label>
          Fulfillment type
          <select
            aria-label="Fulfillment type"
            value={orderTypeId}
            onChange={(event) => setOrderTypeId(event.target.value)}
          >
            <option value="">Select current POS type</option>
            {orderTypes.map((orderType) => (
              <option key={orderType.id} value={orderType.id}>
                {orderType.name}
              </option>
            ))}
          </select>
        </label>
        {request.fulfillmentPreference === 'DELIVERY' ? (
          <>
            <label>
              Delivery zone
              <select
                aria-label="Delivery zone"
                value={deliveryZoneId}
                onChange={(event) => {
                  const nextZoneId = event.target.value;
                  setDeliveryZoneId(nextZoneId);
                }}
              >
                <option value="">Select current zone</option>
                {deliveryZones.map((zone) => (
                  <option key={zone.id} value={zone.id}>
                    {zone.name} · configured {money(zone.feeMinor)}
                  </option>
                ))}
              </select>
            </label>
            <p>
              Delivery fee:{' '}
              <strong>{finalFeeMinor === null ? 'Choose a zone' : money(finalFeeMinor)}</strong>
            </p>
          </>
        ) : null}
        <label>
          Payment method
          <select
            aria-label="Payment method"
            value={paymentMethodId}
            onChange={(event) => {
              setPaymentMethodId(event.target.value);
              setCashReceived('');
              setPaymentReference('');
              setManuallyConfirmed(false);
            }}
          >
            <option value="">Select authoritative payment</option>
            {paymentMethods.map((method) => (
              <option key={method.id} value={method.id}>
                {method.displayName}
              </option>
            ))}
          </select>
        </label>
        {selectedPayment?.logicType === 'CASH' ? (
          <label>
            Cash received
            <input
              inputMode="decimal"
              placeholder="EGP received"
              value={cashReceived}
              onChange={(event) => setCashReceived(event.target.value)}
            />
          </label>
        ) : null}
        {selectedPayment?.requiresReference ? (
          <label>
            Payment reference
            <input
              type="text"
              maxLength={200}
              placeholder="Transaction or provider reference"
              value={paymentReference}
              onChange={(event) => setPaymentReference(event.target.value)}
            />
          </label>
        ) : null}
        {selectedPayment?.manualConfirmationRequired ? (
          <label className="payment-confirmation">
            <input
              type="checkbox"
              checked={manualConfirmed}
              onChange={(event) => setManuallyConfirmed(event.currentTarget.checked)}
            />
            <span>Payment manually confirmed</span>
          </label>
        ) : null}
      </div>
      <p className="online-order-item-count">
        Customer payment preference is advisory only. The selected POS payment allocates the final
        canonical total.
      </p>
      <div>
        <button className="board-primary-button" type="submit" disabled={!canSubmit}>
          Accept in POS
        </button>
      </div>
    </form>
  );
}

export function OnlineOrderInboxPanel({
  snapshot,
  busyRequestId,
  onClaim,
  onRelease,
  onReject,
  acceptanceWorkspaces = {},
  acceptanceErrors = {},
  acceptedRequestIds = new Set<string>(),
  onAccept,
  onRetry,
  refreshing = false,
  loading = false,
  snapshotUnavailable = false,
}: {
  readonly snapshot: OnlineOrderInboxSnapshot;
  readonly busyRequestId: string | null;
  readonly onRetry?: () => void | Promise<void>;
  readonly refreshing?: boolean;
  readonly loading?: boolean;
  readonly snapshotUnavailable?: boolean;
  readonly onClaim: (requestId: string) => void | Promise<void | boolean>;
  readonly onRelease: (
    requestId: string,
    processingOrderId: string,
  ) => void | Promise<void | boolean>;
  readonly onReject: (
    requestId: string,
    processingOrderId: string,
    reason: string,
  ) => void | Promise<void | boolean>;
  readonly acceptanceWorkspaces?: Readonly<Record<string, OrdersWorkspace | null>>;
  readonly acceptanceErrors?: Readonly<Record<string, string | null>>;
  readonly acceptedRequestIds?: ReadonlySet<string>;
  readonly onAccept?: (
    request: CachedOnlineOrderRequest,
    confirmation: OnlineOrderAcceptanceConfirmation,
  ) => void | Promise<void>;
}) {
  const [rejectingRequestId, setRejectingRequestId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  // Do not re-show a committed request if a stale server read still lists it.
  const incoming = snapshot.requests.filter(
    (request) => !acceptedRequestIds.has(request.requestId),
  );
  const waiting = incoming.filter((request) => request.status === 'PENDING').length;
  const processing = incoming.length - waiting;

  function closeReject(): void {
    setRejectingRequestId(null);
    setRejectReason('');
  }

  function submitReject(
    event: FormEvent<HTMLFormElement>,
    request: CachedOnlineOrderRequest,
  ): void {
    event.preventDefault();
    if (request.processingOrderId === null || rejectReason.trim().length === 0) return;
    void Promise.resolve(
      onReject(request.requestId, request.processingOrderId, rejectReason.trim()),
    ).then(
      (success) => {
        if (success !== false) closeReject();
      },
      () => undefined,
    );
  }

  return (
    <section
      className="online-order-inbox"
      data-empty={incoming.length === 0}
      aria-labelledby="online-order-inbox-title"
    >
      <header className="online-order-inbox-heading">
        <h2 id="online-order-inbox-title">Incoming web orders</h2>
        <span className="online-order-summary-count" aria-live="polite">
          {snapshotUnavailable ? 'Unavailable' : loading ? 'Checking…' : waiting + ' waiting'}
          {!loading && processing > 0 ? ' · ' + processing + ' in review' : null}
        </span>
      </header>
      {snapshotUnavailable || snapshot.syncState === 'REMOTE_UNAVAILABLE' ? (
        <div className="online-order-connection">
          <span role="status" title={snapshot.errorMessage ?? undefined}>
            {snapshotUnavailable ? 'Could not load inbox.' : 'Refresh failed. Showing saved inbox.'}
          </span>
          {onRetry ? (
            <button
              type="button"
              className="online-order-retry"
              disabled={refreshing}
              onClick={() => void onRetry()}
            >
              {refreshing ? 'Retrying…' : 'Retry'}
            </button>
          ) : null}
        </div>
      ) : !loading && snapshot.syncState === 'CACHED' ? (
        <p className="online-order-cached" role="status">
          Saved inbox · checking connection
        </p>
      ) : null}
      {incoming.length > 0 ? (
        <div className="online-order-grid" id="online-order-inbox-details">
          {incoming.map((request) => {
            const isBusy = busyRequestId === request.requestId;
            const isProcessing = request.status === 'PROCESSING';
            const facts = missingFacts(request);
            const requestedPlan = readOnlinePaymentPlan(
              request as CachedOnlineOrderRequest & Parameters<typeof readOnlinePaymentPlan>[0],
            );
            const requestedItems = parseOnlineOrderRequestedItems(request.trustedItems);
            const acceptanceWorkspace = acceptanceWorkspaces[request.requestId];
            const acceptanceError = acceptanceErrors[request.requestId] ?? null;
            return (
              <article
                className="online-order-card"
                key={request.requestId}
                data-reviewing={isProcessing}
              >
                <header>
                  <div>
                    <span className="online-order-status">
                      {isProcessing ? 'In review' : 'New order'}
                    </span>
                    <strong>
                      {request.onlineOrderNumber ? `${request.onlineOrderNumber} · ` : ''}
                      {request.customerName}
                    </strong>
                  </div>
                  <time dateTime={request.createdAt}>
                    {new Intl.DateTimeFormat('en-EG', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                      timeZone: 'Africa/Cairo',
                    }).format(new Date(request.createdAt))}
                  </time>
                </header>

                <dl className="online-order-facts">
                  <div>
                    <dt>Fulfillment</dt>
                    <dd>{fulfillmentLabel(request)}</dd>
                  </div>
                  <div>
                    <dt>Payment</dt>
                    <dd>
                      {requestedPlan ? onlinePaymentLabel(requestedPlan) : paymentLabel(request)}
                    </dd>
                  </div>
                  <div>
                    <dt>{requestedPlan ? 'Order total' : 'Requested subtotal'}</dt>
                    <dd>{money(requestedPlan?.totalMinor ?? request.itemsSubtotalMinor)}</dd>
                  </div>
                </dl>

                {request.normalizedPhone === null ? null : (
                  <p className="online-order-contact">
                    <span>Contact number</span> <strong>{request.normalizedPhone}</strong>
                  </p>
                )}
                {isProcessing && requestedPlan ? (
                  <section className="online-order-payment-summary">
                    <h3>Customer payment plan</h3>
                    <OnlinePaymentAllocationList plan={requestedPlan} />
                    <p className="board-note">Payment is not confirmed or received yet.</p>
                  </section>
                ) : null}
                {isProcessing && request.deliveryAddress !== null ? (
                  <p>{request.deliveryAddress}</p>
                ) : null}
                {isProcessing &&
                  (requestedItems === null ? (
                    <div className="online-order-warning" role="alert">
                      Requested item details are unavailable; this request cannot be accepted yet.
                    </div>
                  ) : (
                    <>
                      <p className="online-order-item-count">
                        {requestedItems.length} item line{requestedItems.length === 1 ? '' : 's'}
                      </p>
                      <OnlineOrderRequestedItems items={requestedItems} />
                    </>
                  ))}
                {request.orderNote === null ? null : (
                  <p className="board-note">Customer note: {request.orderNote}</p>
                )}

                {isProcessing && !requestedPlan ? (
                  <div className="online-order-authority-note">
                    <strong>Confirm before accepting</strong>
                    <p>{facts.join('; ')}.</p>
                  </div>
                ) : null}

                {rejectingRequestId === request.requestId && request.processingOrderId !== null ? (
                  <form
                    className="online-order-reject-form"
                    onSubmit={(event) => submitReject(event, request)}
                  >
                    <label>
                      Rejection reason
                      <input
                        value={rejectReason}
                        maxLength={240}
                        onChange={(event) => setRejectReason(event.target.value)}
                        autoFocus
                      />
                    </label>
                    <div>
                      <button
                        className="board-danger-button"
                        type="submit"
                        disabled={isBusy || rejectReason.trim().length === 0}
                      >
                        Confirm Reject
                      </button>
                      <button className="board-quiet-button" type="button" onClick={closeReject}>
                        Keep reviewing
                      </button>
                    </div>
                  </form>
                ) : isProcessing && request.processingOrderId !== null ? (
                  <>
                    <div className="online-order-actions">
                      <button
                        className="board-secondary-button"
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void onRelease(request.requestId, request.processingOrderId!)
                        }
                      >
                        Close review
                      </button>
                      <button
                        className="board-danger-button"
                        type="button"
                        disabled={isBusy}
                        onClick={() => setRejectingRequestId(request.requestId)}
                      >
                        Reject
                      </button>
                    </div>
                    {requestedItems === null ? (
                      <p className="online-order-item-count">
                        Reviewable item details are required before acceptance.
                      </p>
                    ) : acceptanceError !== null ? (
                      <div className="board-inline-error" role="alert">
                        {acceptanceError}
                      </div>
                    ) : acceptanceWorkspace === undefined ? (
                      <p className="online-order-item-count">Checking order…</p>
                    ) : acceptanceWorkspace === null || onAccept === undefined ? (
                      <p className="online-order-item-count">
                        Could not check the order. Try again.
                      </p>
                    ) : requestedPlan ? (
                      <ModernOnlineOrderAcceptance
                        request={request}
                        workspace={acceptanceWorkspace}
                        busy={isBusy}
                        onAccept={onAccept}
                      />
                    ) : (
                      <OnlineOrderAcceptanceForm
                        request={request}
                        workspace={acceptanceWorkspace}
                        busy={isBusy}
                        onAccept={onAccept}
                      />
                    )}
                  </>
                ) : (
                  <div className="online-order-actions">
                    <button
                      className="board-primary-button"
                      type="button"
                      disabled={isBusy}
                      onClick={() => void onClaim(request.requestId)}
                    >
                      Review
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

export function OnlineOrderInboxPanelController({
  client: providedClient,
  ordersClient: providedOrdersClient,
  onAccepted,
  onRejected,
}: {
  readonly client?: OperationsOnlineOrderInboxClient;
  readonly ordersClient?: OperationsOrdersClient;
  readonly onAccepted?: (order: OrderSnapshot) => void;
  readonly onRejected?: () => void;
}) {
  const client = useMemo(
    () => providedClient ?? createOperationsOnlineOrderInboxClient(),
    [providedClient],
  );
  const ordersClient = useMemo(
    () => providedOrdersClient ?? createOperationsOrdersClient(),
    [providedOrdersClient],
  );
  const [snapshot, setSnapshot] = useState<OnlineOrderInboxSnapshot>(EMPTY_SNAPSHOT);
  const [hasSnapshot, setHasSnapshot] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busyRequestId, setBusyRequestId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [acceptanceWorkspaces, setAcceptanceWorkspaces] = useState<
    Readonly<Record<string, OrdersWorkspace | null>>
  >({});
  const [acceptanceErrors, setAcceptanceErrors] = useState<Readonly<Record<string, string | null>>>(
    {},
  );
  const [acceptedRequestIds, setAcceptedRequestIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const fence = useMemo(createInboxProjectionFence, [client]);
  const snapshotInitialized = useRef(false);
  const applySnapshot = (next: OnlineOrderInboxSnapshot) => {
    snapshotInitialized.current = true;
    setSnapshot(next);
    setHasSnapshot(true);
  };
  useEffect(() => {
    let active = true;
    snapshotInitialized.current = false;
    const unsubscribe = client.subscribe((next) => {
      if (
        active &&
        ((fence.canPublish() && next.syncState !== 'CACHED') ||
          (!snapshotInitialized.current && next.syncState === 'CACHED'))
      ) {
        applySnapshot(next);
      }
    });
    const read = fence.beginRead();
    void client
      .load()
      .then((next) => {
        if (active && read.isCurrent()) applySnapshot(next);
      })
      .catch((error: unknown) => {
        if (active && read.isCurrent()) {
          setActionError(
            error instanceof Error ? error.message : 'Could not load incoming web orders.',
          );
        }
      })
      .finally(() => {
        read.finish();
        gateRef.current?.resume();
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [client, fence]);

  const canonicalReady =
    hasSnapshot &&
    !refreshing &&
    busyRequestId === null &&
    !snapshot.requests.some((request) => request.status === 'PROCESSING');
  const readiness = useRef({ ready: canonicalReady, revision: 0 });
  if (readiness.current.ready !== canonicalReady)
    readiness.current = { ready: canonicalReady, revision: readiness.current.revision + 1 };
  const gateRef = useRef<ReturnType<typeof createCanonicalRefreshGate> | null>(null);
  useEffect(() => {
    const gate = createCanonicalRefreshGate({
      isReady: () => readiness.current.ready && fence.canRead(),
      revision: () => readiness.current.revision + fence.revision(),
      read: async () => {
        const read = fence.beginRead();
        try {
          return await client.load();
        } finally {
          read.finish();
        }
      },
      apply: applySnapshot,
    });
    gateRef.current = gate;
    const off = subscribeCanonicalRefresh(undefined, 'ONLINE_ORDERS', gate.request);
    return () => {
      off();
      gate.dispose();
      gateRef.current = null;
    };
  }, [client, fence]);
  useEffect(() => {
    gateRef.current?.resume();
  }, [canonicalReady]);
  useEffect(() => {
    let active = true;
    const processingRequests = snapshot.requests.filter(
      (request) => request.status === 'PROCESSING',
    );
    if (processingRequests.length === 0) {
      setAcceptanceWorkspaces({});
      setAcceptanceErrors({});
      return () => {
        active = false;
      };
    }

    void Promise.all(
      processingRequests.map(async (request) => {
        const result = await ordersClient.loadWorkspace(`online-order:${request.requestId}`);
        return { requestId: request.requestId, result };
      }),
    ).then((results) => {
      if (!active) return;
      const workspaces: Record<string, OrdersWorkspace | null> = {};
      const errors: Record<string, string | null> = {};
      for (const { requestId, result } of results) {
        if (result.ok) {
          workspaces[requestId] = result.value;
          errors[requestId] = null;
        } else {
          workspaces[requestId] = null;
          errors[requestId] = result.error.message;
        }
      }
      setAcceptanceWorkspaces(workspaces);
      setAcceptanceErrors(errors);
    });

    return () => {
      active = false;
    };
  }, [ordersClient, snapshot.requests]);

  async function retryInbox(): Promise<void> {
    if (refreshing || !fence.canRead()) return;
    const read = fence.beginRead();
    setRefreshing(true);
    setActionError(null);
    try {
      const next = await client.load();
      if (read.isCurrent()) applySnapshot(next);
    } catch (error) {
      if (read.isCurrent())
        setActionError(
          error instanceof Error ? error.message : 'Could not refresh incoming web orders.',
        );
    } finally {
      read.finish();
      setRefreshing(false);
      gateRef.current?.resume();
    }
  }

  async function run(requestId: string, action: () => Promise<unknown>): Promise<boolean> {
    if (!fence.beginAction()) return false;
    setBusyRequestId(requestId);
    setActionError(null);
    try {
      await action();
      return true;
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Online-order review action failed.');
      return false;
    } finally {
      fence.finishAction();
      setBusyRequestId(null);
      gateRef.current?.request();
    }
  }

  // Claim/release return the server-authorized lifecycle row; rejection returns
  // an acknowledgement. Apply those receipts explicitly while subscription
  // publications are blocked, without changing order/payment authority.
  const replaceReviewRequest = (request: CachedOnlineOrderRequest) => {
    setSnapshot((current) => ({
      ...current,
      requests: current.requests.map((row) =>
        row.requestId === request.requestId ? request : row,
      ),
    }));
  };
  const removeReviewedRequest = (requestId: string) => {
    setSnapshot((current) => ({
      ...current,
      requests: current.requests.filter((row) => row.requestId !== requestId),
    }));
  };

  async function accept(
    request: CachedOnlineOrderRequest,
    confirmation: OnlineOrderAcceptanceConfirmation,
  ): Promise<void> {
    await run(request.requestId, async () => {
      const result = await client.accept(request, confirmation);
      if (!result.ok) throw new Error(result.error.message);
      setAcceptedRequestIds((current) => new Set(current).add(request.requestId));
      removeReviewedRequest(request.requestId);
      onAccepted?.(result.value.order);
      return result;
    });
  }

  return (
    <>
      {actionError === null ? null : (
        <div className="board-inline-error" role="alert">
          {actionError}
        </div>
      )}
      <OnlineOrderInboxPanel
        snapshot={snapshot}
        loading={!hasSnapshot && actionError === null}
        snapshotUnavailable={!hasSnapshot && actionError !== null}
        refreshing={refreshing}
        onRetry={retryInbox}
        busyRequestId={busyRequestId}
        acceptanceWorkspaces={acceptanceWorkspaces}
        acceptanceErrors={acceptanceErrors}
        acceptedRequestIds={acceptedRequestIds}
        onClaim={(requestId) =>
          run(requestId, async () => replaceReviewRequest(await client.claim(requestId)))
        }
        onRelease={(requestId, processingOrderId) =>
          run(requestId, async () =>
            replaceReviewRequest(await client.release(requestId, processingOrderId)),
          )
        }
        onReject={(requestId, processingOrderId, reason) =>
          run(requestId, async () => {
            await client.reject(requestId, processingOrderId, reason);
            removeReviewedRequest(requestId);
            onRejected?.();
          })
        }
        onAccept={accept}
      />
    </>
  );
}
