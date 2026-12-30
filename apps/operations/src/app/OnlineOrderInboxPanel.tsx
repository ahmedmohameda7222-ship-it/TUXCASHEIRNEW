import { createInboxProjectionFence } from './inboxProjectionFence';
import { subscribeCanonicalRefresh, createCanonicalRefreshGate } from './canonicalRefresh';
import { formatMoneyMinor } from './ordersView';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  OnlineOrderMutationLock,
  type OnlineOrderAcceptanceConfirmation,
  type OrdersWorkspace,
  type OrderPlacementResult,
} from '@tux/application';
import { moneyMinor, type OrderSnapshot, type ShopId } from '@tux/domain';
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
        beforeLoad: async (shopId) => {
          await reconcileBrowserAcceptedOrdersForShop(shopId);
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
  const state = await createOperationsSessionClient().getState();
  if (!state.ok || state.value.status !== 'ACTIVE') {
    throw new Error('Active worker session required for online-order review.');
  }
  return reconcileBrowserAcceptedOrdersForShop(state.value.shopId, requestId);
}

async function reconcileBrowserAcceptedOrdersForShop(
  shopId: ShopId,
  requestId?: string,
): Promise<boolean> {
  const store = await browserOnlineOrderInboxStore();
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
    load: async () => (await browserOnlineOrderInboxClient()).load(),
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

function requestedPayment(request: CachedOnlineOrderRequest) {
  return readOnlinePaymentPlan(
    request as CachedOnlineOrderRequest & Parameters<typeof readOnlinePaymentPlan>[0],
  );
}

function deriveAcceptance(request: CachedOnlineOrderRequest, workspace: OrdersWorkspace) {
  const behavior = request.fulfillmentPreference === 'PICKUP' ? 'TAKE_AWAY' : 'DELIVERY';
  const types = workspace.configuration.orderTypes.filter(
    (type) => type.active && type.behavior === behavior,
  );
  const orderType = types.length === 1 ? types[0] : undefined;
  const delivery = behavior === 'DELIVERY';
  const originalZoneId = delivery ? request.deliveryZoneId : null;
  const originalFee =
    delivery &&
    request.deliveryFeeMinor !== null &&
    Number.isSafeInteger(request.deliveryFeeMinor) &&
    request.deliveryFeeMinor >= 0
      ? moneyMinor(request.deliveryFeeMinor)
      : null;
  if (
    !requestedPayment(request) ||
    !parseOnlineOrderRequestedItems(request.trustedItems) ||
    !orderType ||
    workspace.shopId !== request.shopId ||
    (delivery &&
      (!originalZoneId ||
        originalFee === null ||
        !request.deliveryZoneName?.trim() ||
        !request.deliveryAddress?.trim()))
  )
    throw new Error(
      'The original order details cannot be confirmed. Ask an owner or reject with a reason.',
    );
  const zoneChanged =
    delivery &&
    !workspace.configuration.deliveryZones.some(
      (zone) => zone.active && zone.id === originalZoneId && zone.feeMinor === originalFee,
    );
  const confirmation: OnlineOrderAcceptanceConfirmation = {
    orderTypeId: orderType.id,
    deliveryZoneId: originalZoneId,
    finalDeliveryFeeMinor: originalFee,
    payment: { mode: 'NONE' },
  };
  return { confirmation, zoneChanged };
}

export function incomingOnlineOrders(
  snapshot: OnlineOrderInboxSnapshot,
  resolved: ReadonlySet<string> = new Set(),
  shopId?: string,
) {
  return snapshot.requests.filter(
    (request) =>
      (request.status === 'PENDING' || request.status === 'PROCESSING') &&
      !resolved.has(request.requestId) &&
      (shopId === undefined || request.shopId === shopId),
  );
}

export function OnlineOrderInboxPanel({
  snapshot,
  busyRequestId,
  onReject,
  onAccept,
  onRetry,
  zoneWarningId,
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
  readonly zoneWarningId?: string | null;
  readonly onReject: (
    request: CachedOnlineOrderRequest,
    reason: string,
  ) => void | Promise<void | boolean>;
  readonly onAccept?: (
    request: CachedOnlineOrderRequest,
    confirmOriginalFee?: boolean,
  ) => void | Promise<void>;
}) {
  const [rejectingRequestId, setRejectingRequestId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const incoming = incomingOnlineOrders(snapshot);
  const decisionUnavailable =
    snapshotUnavailable || loading || snapshot.syncState !== 'SYNCED' || busyRequestId !== null;
  function closeReject(): void {
    setRejectingRequestId(null);
    setRejectReason('');
  }
  function submitReject(
    event: FormEvent<HTMLFormElement>,
    request: CachedOnlineOrderRequest,
  ): void {
    event.preventDefault();
    if (decisionUnavailable || rejectReason.trim().length === 0) return;
    void Promise.resolve(onReject(request, rejectReason.trim())).then(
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
          {snapshotUnavailable
            ? 'Unavailable'
            : loading
              ? 'Checking…'
              : incoming.length + ' waiting'}
        </span>
      </header>
      {snapshotUnavailable || snapshot.syncState === 'REMOTE_UNAVAILABLE' ? (
        <div className="online-order-connection">
          <span role="status" title={snapshot.errorMessage ?? undefined}>
            {snapshotUnavailable ? 'Could not load inbox.' : 'Refresh failed. Showing saved inbox.'}
          </span>
          {onRetry && (
            <button
              type="button"
              className="online-order-retry"
              disabled={refreshing || busyRequestId !== null}
              onClick={() => void onRetry()}
            >
              {refreshing ? 'Retrying…' : 'Retry'}
            </button>
          )}
        </div>
      ) : !loading && snapshot.syncState === 'CACHED' ? (
        <p className="online-order-cached" role="status">
          Saved inbox · checking connection
        </p>
      ) : null}
      {incoming.length > 0 && (
        <div className="online-order-grid" id="online-order-inbox-details">
          {incoming.map((request) => {
            const requestedPlan = requestedPayment(request);
            const requestedItems = parseOnlineOrderRequestedItems(request.trustedItems);
            const delivery = request.fulfillmentPreference === 'DELIVERY';
            const deliveryComplete =
              !delivery ||
              (request.deliveryAddress?.trim() &&
                request.deliveryZoneName?.trim() &&
                request.deliveryZoneId &&
                request.deliveryFeeMinor !== null);
            const canAccept =
              requestedPlan !== null && requestedItems !== null && Boolean(deliveryComplete);
            const confirmOriginalFee = zoneWarningId === request.requestId;
            return (
              <article
                className="online-order-card"
                key={request.requestId}
                aria-busy={busyRequestId === request.requestId}
              >
                <header>
                  <div>
                    <strong className="online-order-reference">
                      {request.onlineOrderNumber || 'Online order'}
                    </strong>
                    <span className="online-order-customer">{request.customerName}</span>
                    <span className="online-order-status">
                      {busyRequestId === request.requestId ? 'Processing…' : 'Waiting for decision'}
                    </span>
                  </div>
                  <time dateTime={request.createdAt}>
                    {new Intl.DateTimeFormat('en-EG', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                      timeZone: 'Africa/Cairo',
                    }).format(new Date(request.createdAt))}
                  </time>
                </header>
                {request.normalizedPhone !== null && (
                  <p className="online-order-contact">
                    <span>Contact number</span> <strong>{request.normalizedPhone}</strong>
                  </p>
                )}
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
                {delivery && (
                  <dl className="online-order-delivery">
                    {request.deliveryAddress && (
                      <div>
                        <dt>Delivery address</dt>
                        <dd>{request.deliveryAddress}</dd>
                      </div>
                    )}
                    {request.deliveryZoneName && (
                      <div>
                        <dt>Delivery zone</dt>
                        <dd>{request.deliveryZoneName}</dd>
                      </div>
                    )}
                    {request.deliveryFeeMinor !== null && (
                      <div>
                        <dt>Delivery fee</dt>
                        <dd>{money(request.deliveryFeeMinor)}</dd>
                      </div>
                    )}
                  </dl>
                )}
                {requestedItems ? (
                  <OnlineOrderRequestedItems items={requestedItems} />
                ) : (
                  <p className="online-order-warning">Requested item details are unavailable.</p>
                )}
                {request.orderNote !== null && (
                  <p className="board-note online-order-customer-note">
                    Customer note: {request.orderNote}
                  </p>
                )}
                {requestedPlan && (
                  <section className="online-order-payment-summary">
                    <h3>Customer payment plan</h3>
                    <OnlinePaymentAllocationList plan={requestedPlan} showTotal={false} />
                    <p className="board-note">Payment is not confirmed or received yet.</p>
                  </section>
                )}
                {!canAccept && (
                  <p className="online-order-warning">
                    The original order details cannot be confirmed. Ask an owner or reject with a
                    reason.
                  </p>
                )}
                {confirmOriginalFee && (
                  <p className="online-order-warning">
                    The delivery zone has changed. Accept only if you can deliver at the original
                    fee.
                  </p>
                )}
                {rejectingRequestId === request.requestId ? (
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
                        disabled={decisionUnavailable || rejectReason.trim().length === 0}
                      >
                        Confirm Reject
                      </button>
                      <button
                        className="board-quiet-button"
                        type="button"
                        disabled={busyRequestId !== null}
                        onClick={closeReject}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="online-order-actions">
                    <button
                      className="board-danger-button"
                      type="button"
                      disabled={decisionUnavailable}
                      onClick={() => {
                        setRejectReason('');
                        setRejectingRequestId(request.requestId);
                      }}
                    >
                      Reject
                    </button>
                    <button
                      className="board-primary-button"
                      type="button"
                      disabled={decisionUnavailable || !canAccept || !onAccept}
                      onClick={() => void onAccept?.(request, confirmOriginalFee)}
                    >
                      {confirmOriginalFee ? 'Accept original fee' : 'Accept order'}
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function useOnlineOrderInboxController({
  client: providedClient,
  ordersClient: providedOrdersClient,
  shopId,
}: {
  readonly client?: OperationsOnlineOrderInboxClient | undefined;
  readonly ordersClient?: OperationsOrdersClient | undefined;
  readonly shopId?: string | undefined;
} = {}) {
  const client = useMemo(
    () => providedClient ?? createOperationsOnlineOrderInboxClient(),
    [providedClient, shopId],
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
  const [zoneWarningId, setZoneWarningId] = useState<string | null>(null);
  const [resolvedRequestIds, setResolvedRequestIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const fence = useMemo(createInboxProjectionFence, [client]);
  const snapshotInitialized = useRef(false);
  const gateRef = useRef<ReturnType<typeof createCanonicalRefreshGate> | null>(null);
  const applySnapshot = (next: OnlineOrderInboxSnapshot) => {
    snapshotInitialized.current = true;
    setSnapshot(next);
    setHasSnapshot(true);
  };
  useEffect(() => {
    let active = true;
    snapshotInitialized.current = false;
    setHasSnapshot(false);
    setSnapshot(EMPTY_SNAPSHOT);
    setResolvedRequestIds(new Set());
    setZoneWarningId(null);
    setActionError(null);
    const unsubscribe = client.subscribe((next) => {
      if (
        active &&
        ((fence.canPublish() && next.syncState !== 'CACHED') ||
          (!snapshotInitialized.current && next.syncState === 'CACHED'))
      )
        applySnapshot(next);
    });
    const read = fence.beginRead();
    void client
      .load()
      .then((next) => {
        if (active && read.isCurrent()) applySnapshot(next);
      })
      .catch((error: unknown) => {
        if (active && read.isCurrent())
          setActionError(
            error instanceof Error ? error.message : 'Could not load incoming web orders.',
          );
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

  const canonicalReady = hasSnapshot && !refreshing && busyRequestId === null;
  const readiness = useRef({ ready: canonicalReady, revision: 0 });
  if (readiness.current.ready !== canonicalReady)
    readiness.current = { ready: canonicalReady, revision: readiness.current.revision + 1 };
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
    const off = subscribeCanonicalRefresh(shopId, 'ONLINE_ORDERS', gate.request);
    return () => {
      off();
      gate.dispose();
      gateRef.current = null;
    };
  }, [client, fence, shopId]);
  useEffect(() => {
    gateRef.current?.resume();
  }, [canonicalReady]);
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
    if (snapshot.syncState !== 'SYNCED' || !fence.beginAction()) return false;
    setBusyRequestId(requestId);
    setActionError(null);
    try {
      await action();
      return true;
    } catch (error) {
      setActionError(
        error instanceof Error
          ? error.message
          : 'Online-order decision failed. The request is still in the inbox.',
      );
      return false;
    } finally {
      fence.finishAction();
      setBusyRequestId(null);
      gateRef.current?.request();
    }
  }
  function replaceRequest(request: CachedOnlineOrderRequest) {
    setSnapshot((current) => ({
      ...current,
      requests: current.requests.map((row) =>
        row.requestId === request.requestId ? request : row,
      ),
    }));
  }
  function resolveRequest(requestId: string) {
    setResolvedRequestIds((current) => new Set(current).add(requestId));
    setSnapshot((current) => ({
      ...current,
      requests: current.requests.filter((row) => row.requestId !== requestId),
    }));
    setZoneWarningId((current) => (current === requestId ? null : current));
  }
  async function ensureClaim(request: CachedOnlineOrderRequest): Promise<CachedOnlineOrderRequest> {
    const current = incomingOnlineOrders(snapshot, resolvedRequestIds, shopId).find(
      (row) => row.requestId === request.requestId,
    );
    if (!current) throw new Error('This order is no longer waiting. Refresh the inbox.');
    const claimed =
      current.status === 'PROCESSING' ? current : await client.claim(current.requestId);
    if (
      claimed.requestId !== current.requestId ||
      claimed.shopId !== current.shopId ||
      claimed.status !== 'PROCESSING' ||
      !claimed.processingOrderId
    )
      throw new Error('A valid online-order claim could not be confirmed.');
    replaceRequest(claimed);
    return claimed;
  }
  async function accept(
    request: CachedOnlineOrderRequest,
    confirmOriginalFee = false,
  ): Promise<Extract<OrderPlacementResult, { ok: true }>['value'] | null> {
    let order: Extract<OrderPlacementResult, { ok: true }>['value'] | null = null;
    await run(request.requestId, async () => {
      const loaded = await ordersClient.loadWorkspace(`online-order:${request.requestId}`);
      if (!loaded.ok) throw new Error(loaded.error.message);
      const original = deriveAcceptance(request, loaded.value);
      if (original.zoneChanged && (!confirmOriginalFee || zoneWarningId !== request.requestId)) {
        setZoneWarningId(request.requestId);
        return;
      }
      const claimed = await ensureClaim(request);
      const derived = deriveAcceptance(claimed, loaded.value);
      if (
        derived.zoneChanged &&
        (!confirmOriginalFee ||
          zoneWarningId !== request.requestId ||
          derived.confirmation.finalDeliveryFeeMinor !==
            original.confirmation.finalDeliveryFeeMinor ||
          derived.confirmation.deliveryZoneId !== original.confirmation.deliveryZoneId)
      ) {
        setZoneWarningId(request.requestId);
        return;
      }
      const result = await client.accept(claimed, derived.confirmation);
      if (!result.ok) throw new Error(result.error.message);
      resolveRequest(request.requestId);
      order = result.value;
    });
    return order;
  }
  async function reject(request: CachedOnlineOrderRequest, reason: string): Promise<boolean> {
    return run(request.requestId, async () => {
      const claimed = await ensureClaim(request);
      await client.reject(claimed.requestId, claimed.processingOrderId!, reason);
      resolveRequest(request.requestId);
    });
  }
  const visibleSnapshot = {
    ...snapshot,
    requests: incomingOnlineOrders(snapshot, resolvedRequestIds, shopId),
  };
  return {
    snapshot: visibleSnapshot,
    count: hasSnapshot ? visibleSnapshot.requests.length : null,
    loading: !hasSnapshot && actionError === null,
    snapshotUnavailable: !hasSnapshot && actionError !== null,
    refreshing,
    busyRequestId,
    actionError,
    zoneWarningId,
    retryInbox,
    accept,
    reject,
  };
}

export type OnlineOrderInboxControllerState = ReturnType<typeof useOnlineOrderInboxController>;
export function OnlineOrderInboxView({
  controller,
  onAccepted,
  onRejected,
}: {
  readonly controller: OnlineOrderInboxControllerState;
  readonly onAccepted?:
    ((order: OrderSnapshot, postCommitWarnings: readonly string[]) => void) | undefined;
  readonly onRejected?: (() => void) | undefined;
}) {
  return (
    <>
      {controller.actionError !== null && (
        <div className="board-inline-error" role="alert">
          {controller.actionError}
        </div>
      )}
      <OnlineOrderInboxPanel
        snapshot={controller.snapshot}
        loading={controller.loading}
        snapshotUnavailable={controller.snapshotUnavailable}
        refreshing={controller.refreshing}
        onRetry={controller.retryInbox}
        busyRequestId={controller.busyRequestId}
        zoneWarningId={controller.zoneWarningId}
        onReject={async (request, reason) => {
          const success = await controller.reject(request, reason);
          if (success) onRejected?.();
          return success;
        }}
        onAccept={async (request, confirmOriginalFee) => {
          const order = await controller.accept(request, confirmOriginalFee);
          if (order) onAccepted?.(order.order, order.postCommitWarnings);
        }}
      />
    </>
  );
}
export function OnlineOrderInboxPanelController({
  client,
  ordersClient,
  onAccepted,
  onRejected,
  shopId,
}: {
  readonly client?: OperationsOnlineOrderInboxClient | undefined;
  readonly ordersClient?: OperationsOrdersClient | undefined;
  readonly onAccepted?:
    ((order: OrderSnapshot, postCommitWarnings: readonly string[]) => void) | undefined;
  readonly onRejected?: (() => void) | undefined;
  readonly shopId?: string | undefined;
}) {
  const controller = useOnlineOrderInboxController({ client, ordersClient, shopId });
  return (
    <OnlineOrderInboxView controller={controller} onAccepted={onAccepted} onRejected={onRejected} />
  );
}
