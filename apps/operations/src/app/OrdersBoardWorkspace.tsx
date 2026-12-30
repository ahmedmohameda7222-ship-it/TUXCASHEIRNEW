import { subscribeCanonicalRefresh, createCanonicalRefreshGate } from './canonicalRefresh';
import type { OrdersBoardSnapshot } from '@tux/application';
import { renderOrderReceiptHtml } from '@tux/printing';
import {
  moneyMinor,
  orderLifecycle,
  type OrderId,
  type OrderSnapshot,
  type OrderStatus,
  type PaymentDraft,
} from '@tux/domain';
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { OperationsOrdersBoardClient, OperationsOrdersClient } from './sessionClient';
import {
  OnlineOrderInboxPanelController,
  OnlineOrderInboxView,
  type OnlineOrderInboxControllerState,
} from './OnlineOrderInboxPanel';
import { RejectedOnlineOrderList, useRejectedOnlineOrders } from './RejectedOnlineOrders';
import {
  OnlinePaymentAllocationList,
  OnlinePaymentPlanEditor,
  readOnlinePaymentPlan,
  type OnlinePaymentPlanView,
  type OnlinePaymentAllocationView,
} from './OnlinePaymentPlan';
import { OnlinePaymentCollection } from './OnlinePaymentCollection';
import { formatMoneyMinor, formatOrderReference } from './ordersView';
import { onlinePrintNotice } from './onlinePrintNotice';

type BoardTab = OrderStatus | 'REJECTED';
type CancellationReasonMode = 'CONFIGURED' | 'LEGACY_FREE_TEXT';
type CancellationReasonOption = {
  readonly id: string;
  readonly key: string;
  readonly label: string;
  readonly version: number;
  readonly scope: 'BUSINESS' | 'SHOP';
};
type CancellationSubmission = {
  readonly foodPrepared: boolean;
  readonly reason: string;
  readonly reasonCodeId?: string;
  readonly note?: string;
};
type ReturnSubmission = {
  readonly reason: string;
  readonly reasonCodeId?: string;
  readonly note?: string;
};

const TABS: readonly { status: OrderStatus; label: string }[] = [
  { status: 'ACTIVE', label: 'Active' },
  { status: 'DONE', label: 'Done' },
  { status: 'CANCELLED', label: 'Cancelled' },
  { status: 'RETURNED', label: 'Returned' },
];

function isOutForDelivery(order: OrderSnapshot): boolean {
  return (
    order.status === 'ACTIVE' &&
    order.fulfillment.behavior === 'DELIVERY' &&
    orderLifecycle(order).dispatchedAt != null
  );
}
function needsDispatch(order: OrderSnapshot): boolean {
  return (
    order.status === 'ACTIVE' &&
    order.fulfillment.behavior === 'DELIVERY' &&
    !isOutForDelivery(order)
  );
}
function needsPickupReady(order: OrderSnapshot): boolean {
  return (
    order.status === 'ACTIVE' &&
    order.source === 'ONLINE' &&
    order.fulfillment.behavior === 'TAKE_AWAY' &&
    orderLifecycle(order).readyForPickupAt == null
  );
}
function displayStatus(order: OrderSnapshot): string {
  return isOutForDelivery(order)
    ? 'Out for delivery'
    : order.status === 'ACTIVE' &&
        order.source === 'ONLINE' &&
        order.fulfillment.behavior === 'TAKE_AWAY'
      ? needsPickupReady(order)
        ? 'Preparing'
        : 'Ready for pickup'
      : order.status;
}

function money(minor: number): string {
  return formatMoneyMinor(moneyMinor(minor));
}

function ageLabel(createdAt: string, nowMs: number): string {
  const minutes = Math.max(0, Math.floor((nowMs - Date.parse(createdAt)) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder === 0 ? `${hours} hr` : `${hours}h ${remainder}m`;
}

function timeLabel(createdAt: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(
    new Date(createdAt),
  );
}

function productConfiguration(order: OrderSnapshot): ReactNode {
  return order.items.map((item) => (
    <li key={item.id}>
      <div className="board-item-line">
        <strong>{item.quantity}×</strong>
        <span>{item.productName}</span>
      </div>
      {item.modifiers.length > 0 ? (
        <p>
          {item.modifiers.map((modifier) => `${modifier.quantity}× ${modifier.label}`).join(' · ')}
        </p>
      ) : null}
      {item.comboBeverages.length > 0 ? (
        <p>{item.comboBeverages.map((beverage) => beverage.label).join(' · ')}</p>
      ) : null}
      {item.removedIngredients?.map((entry) => (
        <p className="ingredient-without" key={entry.id}>
          Without {entry.label}
        </p>
      ))}
      {item.itemNote === null ? null : <p className="board-note">Item note: {item.itemNote}</p>}
    </li>
  ));
}

function orderNoMatches(order: OrderSnapshot, query: string): boolean {
  const normalized = query.trim().replace(/^#/, '').toUpperCase();
  return !normalized || formatOrderReference(order).toUpperCase().includes(normalized);
}

function DetailsDrawer({
  order,
  busy,
  onClose,
  onMarkDone,
  onDispatch,
  onReadyForPickup,
  onCancel,
  onReturn,
  onReprint,
  onWhatsAppCustomer,
  intendedPlan,
  onEditPlan,
}: {
  readonly intendedPlan?: OnlinePaymentPlanView | undefined;
  readonly onEditPlan: (allocations: readonly OnlinePaymentAllocationView[]) => void;
  readonly order: OrderSnapshot;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onMarkDone: (order: OrderSnapshot) => Promise<void>;
  readonly onReadyForPickup: (order: OrderSnapshot) => Promise<void>;
  readonly onDispatch: (order: OrderSnapshot) => Promise<void>;
  readonly onCancel: (order: OrderSnapshot) => void;
  readonly onReturn: (order: OrderSnapshot) => void;
  readonly onReprint: (orderId: OrderId) => Promise<void>;
  readonly onWhatsAppCustomer:
    | ((customer: { readonly normalizedPhone: string; readonly displayPhone: string }) => void)
    | undefined;
}) {
  const [receiptPreview, setReceiptPreview] = useState(false);
  const [editingPlan, setEditingPlan] = useState(false);
  const originalPlan = order.onlinePaymentIntent
    ? readOnlinePaymentPlan(order.onlinePaymentIntent)
    : null;
  const pendingPlan =
    order.status === 'ACTIVE' && !order.onlinePaymentSettlement ? originalPlan : null;
  const currentPlan = intendedPlan ?? pendingPlan;
  const lifecycle = orderLifecycle(order);
  const cancellation = lifecycle.cancellation;
  const returned = lifecycle.returned;
  const delivery = order.fulfillment.behavior === 'DELIVERY' ? order.fulfillment.delivery : null;
  return (
    <div className="board-drawer-backdrop" role="presentation" onMouseDown={onClose}>
      <aside
        className="board-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="board-details-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="board-drawer-heading">
          <div>
            <p className="eyebrow">{displayStatus(order)}</p>
            <h2 id="board-details-title">{formatOrderReference(order)}</h2>
            <p>
              {order.fulfillment.orderTypeLabel} · {timeLabel(order.createdAt)}
            </p>
          </div>
          <button type="button" className="board-quiet-button" onClick={onClose}>
            Close
          </button>
        </header>

        {returned === null ? null : (
          <section className="board-detail-section board-exception-detail">
            <h3>Delivery Failed</h3>
            <p>{returned.reason}</p>
            <dl className="board-detail-grid">
              <dt>Historical order total</dt>
              <dd>{money(order.totalMinor)}</dd>
              <dt>Recognized revenue</dt>
              <dd>{money(0)}</dd>
              <dt>Net recognized payment</dt>
              <dd>{money(0)}</dd>
              <dt>Inventory restored</dt>
              <dd>No</dd>
            </dl>
            <p className="board-note">
              Original tender allocations are retained below. This status is not a separate record
              of physical cash returned.
            </p>
          </section>
        )}

        {order.source === 'ONLINE' && order.fulfillment.behavior !== 'DELIVERY' ? (
          <section className="board-detail-section">
            <h3>Customer</h3>
            <dl className="board-detail-grid">
              <dt>Name</dt>
              <dd>
                {order.onlineCustomer?.name ?? order.fulfillment.customerName ?? 'Not provided'}
              </dd>
              <dt>Contact number</dt>
              <dd>
                {order.onlineCustomer?.normalizedPhone ??
                  order.fulfillment.customerPhone ??
                  'Not provided'}
              </dd>
            </dl>
          </section>
        ) : null}
        <section className="board-detail-section">
          <h3>Items</h3>
          <ul className="board-items board-items-detailed">{productConfiguration(order)}</ul>
          {order.orderNote === null ? null : (
            <p className="board-note">Order note: {order.orderNote}</p>
          )}
        </section>

        {order.fulfillment.behavior === 'DELIVERY' ? (
          <section className="board-detail-section">
            <h3>Delivery</h3>
            <dl className="board-detail-grid">
              <dt>Customer</dt>
              <dd>{order.fulfillment.delivery.customerName}</dd>
              <dt>Phone</dt>
              <dd>{order.fulfillment.delivery.normalizedPhone}</dd>
              <dt>Zone</dt>
              <dd>{order.fulfillment.delivery.zoneLabel}</dd>
              <dt>Address</dt>
              <dd>{order.fulfillment.delivery.address}</dd>
              <dt>Delivery fee</dt>
              <dd>{money(order.deliveryFeeMinor)}</dd>
              {lifecycle.dispatchedAt == null ? null : (
                <>
                  <dt>Dispatched</dt>
                  <dd>{timeLabel(lifecycle.dispatchedAt)}</dd>
                </>
              )}
            </dl>
          </section>
        ) : null}

        {pendingPlan && currentPlan ? (
          <section className="board-detail-section">
            <h3>Customer payment plan</h3>
            <OnlinePaymentAllocationList plan={pendingPlan} />
            {intendedPlan ? (
              <>
                <h3>Current intended payment</h3>
                <OnlinePaymentAllocationList plan={currentPlan} />
              </>
            ) : null}
            <p className="board-note">Payment not collected yet.</p>
            {editingPlan ? (
              <OnlinePaymentPlanEditor
                plan={currentPlan}
                busy={busy}
                onChange={onEditPlan}
                onCancel={() => setEditingPlan(false)}
              />
            ) : (
              <button
                type="button"
                className="board-secondary-button"
                onClick={() => setEditingPlan(true)}
                disabled={busy}
              >
                Edit payment
              </button>
            )}
          </section>
        ) : (
          <section className="board-detail-section">
            <h3>
              {returned !== null
                ? 'Recorded payment allocations'
                : order.status === 'ACTIVE' && delivery !== null
                  ? 'Expected payment'
                  : 'Payment'}
            </h3>
            <dl className="board-detail-grid">
              {order.payments.map((payment) => (
                <div className="board-detail-pair" key={payment.id}>
                  <dt>{payment.method.label}</dt>
                  <dd>{money(payment.allocatedMinor)}</dd>
                </div>
              ))}
              <dt>Total</dt>
              <dd>
                <strong>{money(order.totalMinor)}</strong>
              </dd>
              <dt>Worker</dt>
              <dd>{order.operatorName}</dd>
            </dl>
          </section>
        )}

        {cancellation === null ? null : (
          <section className="board-detail-section board-exception-detail">
            <h3>Cancellation</h3>
            <p>{cancellation.reason}</p>
            {'note' in cancellation && cancellation.note ? (
              <p className="board-note">Note: {cancellation.note}</p>
            ) : null}
            <p>
              {cancellation.foodPrepared
                ? "Food was prepared · stock wasn't restored"
                : 'Food was not prepared · stock restored'}
            </p>
            <p>
              By {cancellation.workerName} · {timeLabel(cancellation.at)}
            </p>
          </section>
        )}

        <section className="board-detail-actions">
          <button
            type="button"
            className="board-secondary-button"
            onClick={() => setReceiptPreview((open) => !open)}
          >
            {receiptPreview ? 'Hide Receipt Preview' : 'Preview Receipt'}
          </button>
          {order.status === 'DONE' ||
          order.status === 'RETURNED' ||
          (order.status === 'ACTIVE' && order.source === 'ONLINE') ? (
            <button
              type="button"
              className="board-secondary-button"
              disabled={busy}
              onClick={() => void onReprint(order.id)}
            >
              Reprint
            </button>
          ) : null}
          {delivery !== null && onWhatsAppCustomer !== undefined ? (
            <button
              type="button"
              className="board-secondary-button"
              onClick={() =>
                onWhatsAppCustomer({
                  normalizedPhone: delivery.normalizedPhone,
                  displayPhone: delivery.normalizedPhone,
                })
              }
            >
              WhatsApp Customer
            </button>
          ) : null}
          {order.status === 'ACTIVE' ? (
            <>
              <button
                type="button"
                className="board-primary-button"
                disabled={busy}
                onClick={() =>
                  void (needsDispatch(order)
                    ? onDispatch(order)
                    : needsPickupReady(order)
                      ? onReadyForPickup(order)
                      : onMarkDone(order))
                }
              >
                {needsDispatch(order)
                  ? 'Out for delivery'
                  : needsPickupReady(order)
                    ? 'Ready for pickup'
                    : 'Mark Done'}
              </button>
              {isOutForDelivery(order) ? (
                <p className="board-note">
                  Mark Done only when the courier has returned and settled payment.
                </p>
              ) : (
                <button
                  type="button"
                  className="board-danger-button"
                  disabled={busy}
                  onClick={() => onCancel(order)}
                >
                  Cancel
                </button>
              )}
            </>
          ) : null}
          {isOutForDelivery(order) ||
          (order.status === 'DONE' && order.fulfillment.behavior === 'DELIVERY') ? (
            <button
              type="button"
              className="board-danger-button"
              disabled={busy}
              onClick={() => onReturn(order)}
            >
              Delivery Failed
            </button>
          ) : null}
        </section>

        {receiptPreview ? (
          <iframe
            className="board-receipt-preview"
            title={`Receipt preview for order ${formatOrderReference(order)}`}
            sandbox=""
            srcDoc={renderOrderReceiptHtml(order)}
          />
        ) : null}
      </aside>
    </div>
  );
}

function CancelDialog({
  order,
  busy,
  reasonMode,
  reasons,
  onClose,
  onConfirm,
}: {
  readonly order: OrderSnapshot;
  readonly busy: boolean;
  readonly reasonMode: CancellationReasonMode;
  readonly reasons: readonly CancellationReasonOption[];
  readonly onClose: () => void;
  readonly onConfirm: (submission: CancellationSubmission) => Promise<void>;
}) {
  const [foodPrepared, setFoodPrepared] = useState<boolean | null>(null);
  const [selectedReasonId, setSelectedReasonId] = useState('');
  const [legacyReason, setLegacyReason] = useState('');
  const [note, setNote] = useState('');
  const selectedReason = reasons.find((reason) => reason.id === selectedReasonId);
  const configured = reasonMode === 'CONFIGURED';
  const validReason = configured ? selectedReason !== undefined : legacyReason.trim().length > 0;

  return (
    <div className="modal-backdrop">
      <section
        className="board-confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cancel-order-title"
      >
        <header>
          <div>
            <p className="eyebrow">Cancel order</p>
            <h2 id="cancel-order-title">Order {formatOrderReference(order)}</h2>
          </div>
          <button className="board-quiet-button" type="button" onClick={onClose}>
            Close
          </button>
        </header>
        <fieldset>
          <legend>Was food already prepared?</legend>
          <div className="board-choice-row">
            <button
              className={foodPrepared === false ? 'board-choice active' : 'board-choice'}
              type="button"
              onClick={() => setFoodPrepared(false)}
            >
              No · Restore Stock
            </button>
            <button
              className={foodPrepared === true ? 'board-choice active' : 'board-choice'}
              type="button"
              onClick={() => setFoodPrepared(true)}
            >
              Yes · Don’t Restore Stock
            </button>
          </div>
        </fieldset>
        {configured ? (
          <>
            <label>
              Reason
              <select
                value={selectedReasonId}
                onChange={(event) => setSelectedReasonId(event.target.value)}
              >
                <option value="">Select a published reason</option>
                {reasons.map((reason) => (
                  <option key={reason.id} value={reason.id}>
                    {reason.label}
                  </option>
                ))}
              </select>
            </label>
            {reasons.length === 0 ? (
              <p className="board-inline-error" role="alert">
                No active cancellation reasons are published. Cancellation is locked until Admin
                publishes one.
              </p>
            ) : null}
            <label>
              Note (optional)
              <textarea
                value={note}
                onChange={(event) => setNote(event.target.value)}
                maxLength={240}
              />
            </label>
          </>
        ) : (
          <label>
            Reason
            <textarea
              value={legacyReason}
              onChange={(event) => setLegacyReason(event.target.value)}
              maxLength={240}
            />
          </label>
        )}
        <button
          className="board-danger-button"
          type="button"
          disabled={busy || foodPrepared === null || !validReason}
          onClick={() => {
            if (foodPrepared === null) return;
            if (configured) {
              if (selectedReason === undefined) return;
              void onConfirm({
                foodPrepared,
                reason: selectedReason.label,
                reasonCodeId: selectedReason.id,
                ...(note.trim().length > 0 ? { note: note.trim() } : {}),
              });
              return;
            }
            void onConfirm({ foodPrepared, reason: legacyReason.trim() });
          }}
        >
          Confirm Cancellation
        </button>
      </section>
    </div>
  );
}

function ReturnDialog({
  order,
  busy,
  reasonMode,
  reasons,
  onClose,
  onConfirm,
}: {
  readonly order: OrderSnapshot;
  readonly busy: boolean;
  readonly reasonMode: CancellationReasonMode;
  readonly reasons: readonly CancellationReasonOption[];
  readonly onClose: () => void;
  readonly onConfirm: (submission: ReturnSubmission) => Promise<void>;
}) {
  const [selectedReasonId, setSelectedReasonId] = useState('');
  const [legacyReason, setLegacyReason] = useState('');
  const [note, setNote] = useState('');
  const selectedReason = reasons.find((reason) => reason.id === selectedReasonId);
  const configured = reasonMode === 'CONFIGURED';
  const validReason = configured ? selectedReason !== undefined : legacyReason.trim().length > 0;
  return (
    <div className="modal-backdrop">
      <section
        className="board-confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="return-order-title"
      >
        <header>
          <div>
            <p className="eyebrow">Delivery Failed</p>
            <h2 id="return-order-title">Order {formatOrderReference(order)}</h2>
          </div>
          <button className="board-quiet-button" type="button" onClick={onClose}>
            Close
          </button>
        </header>
        <p>
          This records no collected payment, no recognized revenue, no inventory restoration, and
          creates the locked Delivery Failed expense event.
        </p>
        {configured ? (
          <>
            <label>
              Reason
              <select
                value={selectedReasonId}
                onChange={(event) => setSelectedReasonId(event.target.value)}
              >
                <option value="">Select a published refund/return reason</option>
                {reasons.map((reason) => (
                  <option key={reason.id} value={reason.id}>
                    {reason.label}
                  </option>
                ))}
              </select>
            </label>
            {reasons.length === 0 ? (
              <p className="board-inline-error" role="alert">
                No active refund/return reasons are published. Delivery Failed is locked until Admin
                publishes one.
              </p>
            ) : null}
            <label>
              Note (optional)
              <textarea
                value={note}
                onChange={(event) => setNote(event.target.value)}
                maxLength={240}
              />
            </label>
          </>
        ) : (
          <label>
            Reason
            <textarea
              value={legacyReason}
              onChange={(event) => setLegacyReason(event.target.value)}
              maxLength={240}
            />
          </label>
        )}
        <button
          className="board-danger-button"
          type="button"
          disabled={busy || !validReason}
          onClick={() => {
            if (configured) {
              if (selectedReason === undefined) return;
              void onConfirm({
                reason: selectedReason.label,
                reasonCodeId: selectedReason.id,
                ...(note.trim().length > 0 ? { note: note.trim() } : {}),
              });
              return;
            }
            void onConfirm({ reason: legacyReason.trim() });
          }}
        >
          Confirm Delivery Failed
        </button>
      </section>
    </div>
  );
}

export function OrdersBoardWorkspace({
  client,
  shopId,
  businessDayId,
  cachedSnapshot,
  onSnapshot,
  ordersClient,
  onlineInbox,
  focusOrderId,
  onFocusOrderHandled,
  onWhatsAppCustomer,
}: {
  readonly client: OperationsOrdersBoardClient;
  readonly shopId: string;
  readonly businessDayId: string;
  readonly cachedSnapshot: OrdersBoardSnapshot | null;
  readonly onSnapshot: (snapshot: OrdersBoardSnapshot) => void;
  readonly ordersClient: OperationsOrdersClient;
  readonly onlineInbox?: OnlineOrderInboxControllerState;
  readonly focusOrderId?: OrderId | null;
  readonly onFocusOrderHandled?: () => void;
  readonly onWhatsAppCustomer?: (customer: {
    readonly normalizedPhone: string;
    readonly displayPhone: string;
  }) => void;
}) {
  const initialSnapshot =
    cachedSnapshot?.shopId === shopId && cachedSnapshot.businessDayId === businessDayId
      ? cachedSnapshot
      : null;
  const [orders, setOrders] = useState<readonly OrderSnapshot[]>(initialSnapshot?.orders ?? []);
  const [hasSnapshot, setHasSnapshot] = useState(initialSnapshot !== null);
  const [boardReadState, setBoardReadState] = useState<'loading' | 'ready' | 'stale'>('loading');
  const [boardReadError, setBoardReadError] = useState<string | null>(null);
  const snapshotRef = useRef(initialSnapshot);
  const justAccepted = useRef(new Map<OrderId, OrderSnapshot>());
  function adoptBoardOrders(incoming: readonly OrderSnapshot[]): readonly OrderSnapshot[] {
    for (const order of incoming) justAccepted.current.delete(order.id);
    return [...incoming, ...justAccepted.current.values()];
  }
  const [cancellationReasonMode, setCancellationReasonMode] = useState<CancellationReasonMode>(
    initialSnapshot?.cancellationReasonMode ?? 'LEGACY_FREE_TEXT',
  );
  const [cancellationReasons, setCancellationReasons] = useState<
    readonly CancellationReasonOption[]
  >(initialSnapshot?.cancellationReasons ?? []);
  const [returnReasonMode, setReturnReasonMode] = useState<CancellationReasonMode>(
    initialSnapshot?.returnReasonMode ?? 'LEGACY_FREE_TEXT',
  );
  const [returnReasons, setReturnReasons] = useState<readonly CancellationReasonOption[]>(
    initialSnapshot?.returnReasons ?? [],
  );
  const [tab, setTab] = useState<BoardTab>('ACTIVE');
  const rejected = useRejectedOnlineOrders(shopId);
  useEffect(() => {
    if (tab === 'REJECTED' && rejected.requests.length === 0 && !rejected.unavailable)
      setTab('ACTIVE');
  }, [tab, rejected.requests.length, rejected.unavailable]);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [editedPlans, setEditedPlans] = useState<ReadonlyMap<OrderId, OnlinePaymentPlanView>>(
    new Map(),
  );
  const [collectionTarget, setCollectionTarget] = useState<OrderSnapshot | null>(null);
  const [selected, setSelected] = useState<OrderSnapshot | null>(null);
  const [cancelTarget, setCancelTarget] = useState<OrderSnapshot | null>(null);
  const [returnTarget, setReturnTarget] = useState<OrderSnapshot | null>(null);
  const [undo, setUndo] = useState<{ orderId: OrderId; expiresAt: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [printNotices, setPrintNotices] = useState<ReadonlyMap<OrderId, string>>(new Map());
  const [error, setError] = useState<string | null>(null);

  const boardBusy = busy || boardReadState !== 'ready';
  type BoardResult = Awaited<ReturnType<OperationsOrdersBoardClient['loadBoard']>>;
  async function readBoard(): Promise<BoardResult> {
    try {
      return await client.loadBoard();
    } catch (cause) {
      return {
        ok: false,
        error: {
          code: 'LOCAL_PERSISTENCE_ERROR',
          message: 'Could not refresh current orders.',
          cause,
        },
      };
    }
  }
  function recordSnapshot(snapshot: OrdersBoardSnapshot, nextOrders = snapshot.orders): void {
    const next = { ...snapshot, orders: nextOrders };
    snapshotRef.current = next;
    onSnapshot(next);
  }
  function applyBoardResult(result: BoardResult): void {
    if (
      !result.ok ||
      result.value.shopId !== shopId ||
      result.value.businessDayId !== businessDayId ||
      result.value.orders.some(
        (order) => order.shopId !== shopId || order.businessDayId !== businessDayId,
      )
    ) {
      setBoardReadState('stale');
      setBoardReadError(
        result.ok ? 'Current Business Day changed. Refresh before acting.' : result.error.message,
      );
      return;
    }
    const nextOrders = adoptBoardOrders(result.value.orders);
    recordSnapshot(result.value, nextOrders);
    setHasSnapshot(true);
    setBoardReadState('ready');
    setBoardReadError(null);
    setOrders(nextOrders);
    setCancellationReasonMode(result.value.cancellationReasonMode);
    setCancellationReasons(result.value.cancellationReasons);
    setReturnReasonMode(result.value.returnReasonMode);
    setReturnReasons(result.value.returnReasons);
    setSelected((current) =>
      current === null ? null : (nextOrders.find((order) => order.id === current.id) ?? null),
    );
  }
  useEffect(() => {
    let active = true;
    void readBoard().then((result) => {
      if (active) applyBoardResult(result);
    });
    return () => {
      active = false;
    };
  }, [client, shopId, businessDayId]);
  const canonicalReady =
    boardReadState !== 'loading' &&
    !busy &&
    cancelTarget === null &&
    returnTarget === null &&
    collectionTarget === null &&
    undo === null;
  const readiness = useRef({ ready: canonicalReady, revision: 0 });
  if (readiness.current.ready !== canonicalReady)
    readiness.current = { ready: canonicalReady, revision: readiness.current.revision + 1 };
  const canonicalGate = useRef<ReturnType<typeof createCanonicalRefreshGate> | null>(null);
  useEffect(() => {
    const gate = createCanonicalRefreshGate({
      isReady: () => readiness.current.ready,
      revision: () => readiness.current.revision,
      read: readBoard,
      apply: applyBoardResult,
    });
    canonicalGate.current = gate;
    const unsubscribe = subscribeCanonicalRefresh(shopId, 'ORDERS', gate.request);
    return () => {
      unsubscribe();
      gate.dispose();
      canonicalGate.current = null;
    };
  }, [client, shopId, businessDayId]);
  useEffect(() => {
    canonicalGate.current?.resume();
  }, [canonicalReady]);

  useEffect(() => {
    if (focusOrderId == null) return;
    const target = orders.find((order) => order.id === focusOrderId);
    if (target === undefined) return;
    setSelected(target);
    setTab(target.status);
    onFocusOrderHandled?.();
  }, [focusOrderId, onFocusOrderHandled, orders]);
  useEffect(() => {
    const interval = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(interval);
  }, []);
  useEffect(() => {
    if (undo === null) return;
    const timeout = window.setTimeout(
      () => setUndo(null),
      Math.max(0, undo.expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timeout);
  }, [undo]);

  const counts = useMemo(
    () =>
      Object.fromEntries(
        TABS.map(({ status }) => [
          status,
          orders.filter((order) => order.status === status).length,
        ]),
      ) as Record<BoardTab, number>,
    [orders],
  );
  const searching = deferredQuery.trim().length > 0;
  const visible = useMemo(() => {
    const matching = orders.filter((order) => orderNoMatches(order, deferredQuery));
    if (deferredQuery.trim().length > 0) {
      return [...matching].sort(
        (left, right) =>
          right.createdAt.localeCompare(left.createdAt) ||
          right.displayOrderNo - left.displayOrderNo,
      );
    }
    const filtered = matching.filter((order) => order.status === tab);
    return [...filtered].sort((left, right) =>
      tab === 'ACTIVE'
        ? left.createdAt.localeCompare(right.createdAt) ||
          left.displayOrderNo - right.displayOrderNo
        : right.createdAt.localeCompare(left.createdAt) ||
          right.displayOrderNo - left.displayOrderNo,
    );
  }, [orders, deferredQuery, tab]);

  function acceptedOnlineOrder(order: OrderSnapshot, warnings: readonly string[]): void {
    const notice = onlinePrintNotice(warnings);
    if (notice) setPrintNotices((current) => new Map(current).set(order.id, notice));
    justAccepted.current.set(order.id, order);
    readiness.current = { ...readiness.current, revision: readiness.current.revision + 1 };
    const previous = snapshotRef.current;
    if (previous !== null)
      recordSnapshot(previous, [...previous.orders.filter((row) => row.id !== order.id), order]);
    setOrders((current) => [...current.filter((row) => row.id !== order.id), order]);
    setTab('ACTIVE');
    setQuery('');
    setSelected(null);
    setError(null);
    setMessage(`${formatOrderReference(order)} accepted. Preparing.`);
    canonicalGate.current?.request();
  }
  async function mutate(
    action: () => ReturnType<OperationsOrdersBoardClient['markDone']>,
    success: string,
  ): Promise<boolean> {
    if (boardBusy) return false;
    setBusy(true);
    setError(null);
    setMessage(null);
    const result = await action();
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return false;
    }
    if (justAccepted.current.has(result.value.id))
      justAccepted.current.set(result.value.id, result.value);
    const previous = snapshotRef.current;
    if (previous !== null)
      recordSnapshot(
        previous,
        previous.orders.map((order) => (order.id === result.value.id ? result.value : order)),
      );
    setOrders((current) =>
      current.map((order) => (order.id === result.value.id ? result.value : order)),
    );
    setSelected((current) => (current?.id === result.value.id ? result.value : current));
    setMessage(success);
    return true;
  }

  async function dispatch(order: OrderSnapshot): Promise<void> {
    await mutate(
      () => client.dispatchDelivery(order.id),
      `Order ${formatOrderReference(order)} out for delivery. Awaiting payment settlement.`,
    );
  }

  async function readyForPickup(order: OrderSnapshot): Promise<void> {
    await mutate(
      () => client.readyForPickup(order.id),
      `Order ${formatOrderReference(order)} ready for pickup.`,
    );
  }
  async function markDone(order: OrderSnapshot, finalPayment?: PaymentDraft): Promise<void> {
    if (boardBusy) return;
    if (order.onlinePaymentIntent && !order.onlinePaymentSettlement && finalPayment === undefined) {
      setCollectionTarget(order);
      return;
    }
    const changed = await mutate(
      () =>
        finalPayment === undefined
          ? client.markDone(order.id)
          : client.markDone(order.id, finalPayment),
      `Order ${formatOrderReference(order)} marked Done.`,
    );
    if (changed) {
      setCollectionTarget(null);
      setEditedPlans((current) => {
        const next = new Map(current);
        next.delete(order.id);
        return next;
      });
      setMessage(null);
      setSelected(null);
      setUndo({ orderId: order.id, expiresAt: Date.now() + 7_000 });
    }
  }

  async function undoDone(): Promise<void> {
    if (undo === null) return;
    const target = orders.find((order) => order.id === undo.orderId);
    const changed = await mutate(
      () => client.undoDone(undo.orderId),
      target === undefined
        ? 'Order returned to Active.'
        : `Order ${formatOrderReference(target)} returned to Active.`,
    );
    if (changed) {
      setUndo(null);
      setTab('ACTIVE');
    }
  }

  async function reprint(orderId: OrderId): Promise<void> {
    if (boardBusy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await ordersClient.reprintOrder(orderId);
      if (!result.ok) setError(result.error.message);
      else {
        setPrintNotices((current) => {
          const next = new Map(current);
          next.delete(orderId);
          return next;
        });
        setMessage(`Receipt for order ${formatOrderReference(result.value)} sent to print.`);
      }
    } catch {
      setError(
        'The order is saved. Receipt print status is unknown. Check the printer before retrying.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="orders-board-shell" aria-busy={busy || boardReadState === 'loading'}>
      <header className="orders-board-toolbar">
        <div>
          <p className="eyebrow" role={boardReadState === 'loading' ? 'status' : undefined}>
            {boardReadState === 'loading' ? 'Checking current orders…' : 'Current Business Day'}
          </p>
          <h1>Orders Board</h1>
        </div>
        <label className="board-search">
          <span>Order #</span>
          <input
            type="search"
            inputMode="text"
            placeholder="Search order #"
            value={query}
            onChange={(event) =>
              setQuery(event.target.value.replace(/[^0-9POSN#-]/gi, '').toUpperCase())
            }
          />
        </label>
      </header>

      {onlineInbox ? (
        <OnlineOrderInboxView
          controller={onlineInbox}
          onAccepted={acceptedOnlineOrder}
          onRejected={() => void rejected.refresh()}
        />
      ) : (
        <OnlineOrderInboxPanelController
          shopId={shopId}
          ordersClient={ordersClient}
          onAccepted={acceptedOnlineOrder}
          onRejected={() => void rejected.refresh()}
        />
      )}

      <div className="board-tabs" role="tablist" aria-label="Order status">
        {TABS.map(({ status, label }) => (
          <button
            key={status}
            type="button"
            role="tab"
            aria-selected={tab === status}
            className={tab === status ? 'board-tab active' : 'board-tab'}
            onClick={() => setTab(status)}
          >
            {label} <span>{hasSnapshot ? counts[status] : '—'}</span>
          </button>
        ))}
        {rejected.requests.length > 0 ? (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'REJECTED'}
            className={tab === 'REJECTED' ? 'board-tab active' : 'board-tab'}
            onClick={() => {
              setTab('REJECTED');
              setSelected(null);
            }}
          >
            Rejected{' '}
            <span>{rejected.requests.length === 100 ? '100+' : rejected.requests.length}</span>
          </button>
        ) : null}
      </div>

      {boardReadState === 'stale' ? (
        <p className="board-note" role="status">
          {hasSnapshot ? 'Showing last saved orders. ' : 'Current orders unavailable. '}
          {boardReadError ?? 'Could not refresh orders.'}{' '}
          <button
            type="button"
            className="board-quiet-button"
            onClick={() => canonicalGate.current?.request()}
          >
            Retry
          </button>
        </p>
      ) : null}

      {error === null ? null : (
        <div className="board-inline-error" role="alert">
          {error}
        </div>
      )}
      {message === null ? null : (
        <div className="board-inline-message" role="status">
          {message}
        </div>
      )}

      {tab === 'REJECTED' ? (
        <RejectedOnlineOrderList
          requests={rejected.requests}
          query={deferredQuery}
          unavailable={rejected.unavailable}
          onRetry={() => void rejected.refresh()}
        />
      ) : visible.length === 0 && !hasSnapshot ? null : visible.length === 0 ? (
        <section className="board-empty">
          <h2>
            {boardReadState !== 'ready'
              ? searching
                ? 'No matching saved order'
                : `No saved ${tab.toLowerCase()} orders`
              : searching
                ? 'No matching order'
                : `No ${tab.toLowerCase()} orders`}
          </h2>
          <p>
            {boardReadState !== 'ready'
              ? 'Current Business Day orders have not been verified yet.'
              : searching
                ? 'No current Business Day order matches that order number.'
                : 'This current Business Day view is clear.'}
          </p>
        </section>
      ) : !searching && tab === 'ACTIVE' ? (
        <section className="active-order-grid" aria-label="Active orders">
          {visible.map((order) => (
            <article className="active-order-card" key={order.id}>
              <button className="active-card-main" type="button" onClick={() => setSelected(order)}>
                <header>
                  <div>
                    <strong>{formatOrderReference(order)}</strong>
                    <span>{order.fulfillment.orderTypeLabel}</span>
                  </div>
                  <time>{ageLabel(order.createdAt, nowMs)}</time>
                </header>
                {order.fulfillment.behavior === 'DELIVERY' ? (
                  <div className="delivery-card-meta">
                    <strong>{order.fulfillment.delivery.customerName}</strong>
                    <span>{order.fulfillment.delivery.zoneLabel}</span>
                    {isOutForDelivery(order) ? (
                      <strong className="board-dispatch-status">
                        Out for delivery · awaiting settlement
                      </strong>
                    ) : null}
                  </div>
                ) : null}
                {order.source === 'ONLINE' && order.fulfillment.behavior === 'TAKE_AWAY' ? (
                  <div className="delivery-card-meta pickup-card-meta">
                    <strong
                      className="board-dispatch-status"
                      data-pickup-state={needsPickupReady(order) ? 'preparing' : 'ready'}
                    >
                      {displayStatus(order)}
                    </strong>
                    {order.fulfillment.customerName ? (
                      <span>{order.fulfillment.customerName}</span>
                    ) : null}
                  </div>
                ) : null}
                <ul className="board-items">{productConfiguration(order)}</ul>
                {order.orderNote === null ? null : (
                  <p className="board-note">Order note: {order.orderNote}</p>
                )}
              </button>
              {printNotices.has(order.id) ? (
                <div className="board-inline-error" role="alert">
                  {printNotices.get(order.id)}
                </div>
              ) : null}
              <div className="active-card-actions">
                <button
                  type="button"
                  className="board-primary-button"
                  disabled={boardBusy}
                  onClick={() =>
                    void (needsDispatch(order)
                      ? dispatch(order)
                      : needsPickupReady(order)
                        ? readyForPickup(order)
                        : markDone(order))
                  }
                >
                  {needsDispatch(order)
                    ? 'Out for delivery'
                    : needsPickupReady(order)
                      ? 'Ready for pickup'
                      : 'Mark Done'}
                </button>
                {printNotices.has(order.id) ? (
                  <button
                    type="button"
                    className="board-secondary-button"
                    disabled={boardBusy}
                    onClick={() => void reprint(order.id)}
                  >
                    Reprint receipt
                  </button>
                ) : null}
                <button
                  type="button"
                  className={isOutForDelivery(order) ? 'board-danger-button' : 'board-quiet-button'}
                  disabled={boardBusy}
                  onClick={() =>
                    isOutForDelivery(order) ? setReturnTarget(order) : setCancelTarget(order)
                  }
                >
                  {isOutForDelivery(order) ? 'Delivery Failed' : 'Cancel'}
                </button>
              </div>
            </article>
          ))}
        </section>
      ) : (
        <section className="board-history" aria-label={`${tab} orders`}>
          {visible.map((order) => (
            <button
              className="history-row"
              key={order.id}
              type="button"
              onClick={() => setSelected(order)}
            >
              <strong className="history-order-reference">{formatOrderReference(order)}</strong>
              <span>
                {searching
                  ? `${displayStatus(order)} · ${order.fulfillment.orderTypeLabel}`
                  : order.fulfillment.orderTypeLabel}
              </span>
              <span>{money(order.totalMinor)}</span>
              <time>{timeLabel(order.createdAt)}</time>
              <span>{order.operatorName}</span>
              <span aria-hidden="true">›</span>
            </button>
          ))}
        </section>
      )}

      {undo === null ? null : (
        <div className="board-undo-toast" role="status">
          <span>{`Order ${orders.find((order) => order.id === undo.orderId) ? formatOrderReference(orders.find((order) => order.id === undo.orderId)!) : '—'} marked Done.`}</span>
          <button type="button" disabled={boardBusy} onClick={() => void undoDone()}>
            Undo
          </button>
        </div>
      )}
      {selected === null ? null : (
        <DetailsDrawer
          order={selected}
          busy={boardBusy}
          onClose={() => setSelected(null)}
          onMarkDone={markDone}
          onDispatch={dispatch}
          onReadyForPickup={readyForPickup}
          onCancel={(order) => setCancelTarget(order)}
          onReturn={(order) => setReturnTarget(order)}
          onReprint={reprint}
          onWhatsAppCustomer={boardBusy ? undefined : onWhatsAppCustomer}
          intendedPlan={editedPlans.get(selected.id)}
          onEditPlan={(allocations) =>
            setEditedPlans((current) =>
              new Map(current).set(selected.id, { totalMinor: selected.totalMinor, allocations }),
            )
          }
        />
      )}
      {collectionTarget === null ? null : (
        <OnlinePaymentCollection
          key={collectionTarget.id}
          order={collectionTarget}
          plan={editedPlans.get(collectionTarget.id)}
          ordersClient={ordersClient}
          busy={boardBusy}
          error={error}
          onClose={() => setCollectionTarget(null)}
          onConfirm={(payment) => markDone(collectionTarget, payment)}
        />
      )}
      {cancelTarget === null ? null : (
        <CancelDialog
          order={cancelTarget}
          busy={boardBusy}
          reasonMode={cancellationReasonMode}
          reasons={cancellationReasons}
          onClose={() => setCancelTarget(null)}
          onConfirm={async (submission) => {
            const changed = await mutate(
              () => client.cancelOrder({ orderId: cancelTarget.id, ...submission }),
              `Order ${formatOrderReference(cancelTarget)} cancelled.`,
            );
            if (changed) {
              setCancelTarget(null);
              setSelected(null);
              setTab('CANCELLED');
            }
          }}
        />
      )}
      {returnTarget === null ? null : (
        <ReturnDialog
          order={returnTarget}
          busy={boardBusy}
          reasonMode={returnReasonMode}
          reasons={returnReasons}
          onClose={() => setReturnTarget(null)}
          onConfirm={async (submission) => {
            const changed = await mutate(
              () => client.returnDelivery({ orderId: returnTarget.id, ...submission }),
              `Order ${formatOrderReference(returnTarget)} marked Delivery Failed.`,
            );
            if (changed) {
              setReturnTarget(null);
              setSelected(null);
              setTab('RETURNED');
            }
          }}
        />
      )}
    </main>
  );
}
