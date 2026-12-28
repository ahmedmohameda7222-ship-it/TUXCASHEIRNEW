import { useEffect, useRef, useState } from 'react';
import { ReceiptText, Check } from 'lucide-react';
import { useSearch } from 'wouter';
import { isOwnedTrackingNumber, trackOwnedOrder } from '@/account/customerTracking';
import { NavLink } from '@/components/NavLink';
import { useCustomerAccount } from '@/account/CustomerAccount';
import { CustomerReceiptButton } from '@/account/CustomerReceiptButton';
import {
  trackedOrders,
  trackOnlineOrder,
  type OrderTrackingResult,
  type TrackedOrder,
} from '@/lib/order-tracking';
const pickupStages = [
  { id: 'SUBMITTED', label: 'Submitted', description: 'TUX has received your order.' },
  {
    id: 'PREPARING',
    label: 'Approved · Preparing',
    description: 'The kitchen has accepted your order.',
  },
  {
    id: 'READY_FOR_PICKUP',
    label: 'Ready for pickup',
    description: 'Your order is ready to collect at TUX.',
  },
  { id: 'COLLECTED', label: 'Collected', description: 'Thank you for ordering at TUX.' },
] as const;
const deliveryStages = [
  { id: 'SUBMITTED', label: 'Submitted', description: 'TUX has received your order.' },
  { id: 'PREPARING', label: 'Approved', description: 'The kitchen has accepted your order.' },
  { id: 'OUT_FOR_DELIVERY', label: 'In delivery', description: 'Your order is on its way.' },
  { id: 'DELIVERED', label: 'Delivered', description: 'Thank you for ordering at TUX.' },
] as const;
const terminalStatuses = ['REJECTED', 'CANCELLED', 'RETURNED'];
export default function TrackOrder() {
  const account = useCustomerAccount();
  const verifiedAccountId =
    account.configured && !account.loading && account.verified ? account.userId : null;
  const search = new URLSearchParams(useSearch());
  const requested = search.get('order');
  if (requested !== null) {
    // An explicit account deep link never falls back to local guest data.
    if (!isOwnedTrackingNumber(requested) || search.getAll('order').length !== 1)
      return <TrackingUnavailable message="This order link is invalid." />;
    if (account.loading) return <TrackingUnavailable message="Checking your account…" loading />;
    if (!verifiedAccountId)
      return <TrackingUnavailable message="Sign in to your account to track this order." />;
    return (
      <TrackingPane
        key={verifiedAccountId + ':' + requested}
        customerAuthUserId={verifiedAccountId}
        ownedNumber={requested}
      />
    );
  }
  // Changing identity unmounts the prior selection and aborts its read before
  // any result can be rendered under a different customer account.
  return <TrackingPane key={verifiedAccountId ?? 'guest'} customerAuthUserId={verifiedAccountId} />;
}
function TrackingUnavailable({ message, loading = false }: { message: string; loading?: boolean }) {
  return (
    <main className="shell tracking-page">
      <div className="menu-heading">
        <h1>Track your order</h1>
      </div>
      <section className="tracking-card">
        <p role={loading ? 'status' : 'alert'}>{message}</p>
        {!loading && (
          <NavLink href="/account" className="primary">
            My account
          </NavLink>
        )}
      </section>
    </main>
  );
}
type Selection = TrackedOrder | { orderNumber: string; trackingToken?: never };
function TrackingPane({
  customerAuthUserId,
  ownedNumber,
}: {
  customerAuthUserId: string | null;
  ownedNumber?: string;
}) {
  const account = useCustomerAccount();
  const getAccessToken = useRef(account.getVerifiedAccessToken);
  useEffect(() => {
    getAccessToken.current = account.getVerifiedAccessToken;
  }, [account.getVerifiedAccessToken]);
  const [orders] = useState<Selection[]>(() =>
    ownedNumber ? [{ orderNumber: ownedNumber }] : trackedOrders(customerAuthUserId),
  );
  const [selected, setSelected] = useState<Selection | undefined>(orders[0]);
  const [receivedResult, setResult] = useState<OrderTrackingResult | null>(null);
  const result = receivedResult?.orderNumber === selected?.orderNumber ? receivedResult : null;
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [rateLimited, setRateLimited] = useState(false);
  const refreshNow = useRef<() => void>(() => undefined);
  const cooldownUntil = useRef(0);
  useEffect(() => {
    setResult(null);
    const coolingDown = Date.now() < cooldownUntil.current;
    setError(coolingDown ? 'Too many checks. Try again shortly.' : '');
    setRateLimited(coolingDown);
    setLoading(false);
    if (!selected) return;
    const interval = 10_000;
    const backoff = 30_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    let terminal = false;
    let queuedWake = false;
    let mustCatchUp = false;
    let lastReadStartedAt = Number.NEGATIVE_INFINITY;
    let request: { controller: AbortController; suppressed: boolean } | null = null;
    const available = () => !document.hidden && navigator.onLine !== false;
    const clearTimer = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const schedule = (delay: number) => {
      clearTimer();
      if (active && available() && !terminal) timer = setTimeout(() => wake(), delay);
    };
    function wake(force = false) {
      if (!active || !available()) return;
      if (request) {
        // Visibility/reconnect events can arrive together. Only retry after a
        // cancelled old read; never overlap an already-current request.
        if (request.suppressed) queuedWake = true;
        return;
      }
      if (Date.now() < cooldownUntil.current) {
        schedule(cooldownUntil.current - Date.now());
        return;
      }
      // Visibility, focus and online often fire on successive browser tasks.
      // Coalesce the burst even if a fast request finished between them.
      if (!force && !mustCatchUp && Date.now() - lastReadStartedAt < 500) return;
      mustCatchUp = false;
      void refresh();
    }
    async function refresh() {
      if (!active || !available() || request) return;
      clearTimer();
      lastReadStartedAt = Date.now();
      const currentRequest = { controller: new AbortController(), suppressed: false };
      request = currentRequest;
      const timeout = setTimeout(() => currentRequest.controller.abort(), interval);
      setLoading(true);
      setRateLimited(false);
      terminal = false;
      let delay = interval;
      try {
        const next =
          ownedNumber && customerAuthUserId
            ? await trackOwnedOrder(
                ownedNumber,
                customerAuthUserId,
                getAccessToken.current,
                currentRequest.controller.signal,
              )
            : await trackOnlineOrder(selected as TrackedOrder, currentRequest.controller.signal);
        if (!active || currentRequest.suppressed) return;
        setResult(next);
        setError('');
        // Done can be undone by the cashier (or synced later after an outage),
        // so Collected is still refreshable while this screen is visible.
        terminal = terminalStatuses.includes(next.status);
      } catch (e) {
        if (!active || currentRequest.suppressed) return;
        const limited = e instanceof Error && e.message === 'tracking_rate_limited';
        if (limited) {
          cooldownUntil.current = Date.now() + backoff;
          setRateLimited(true);
        }
        const denied = e instanceof Error && e.message === 'tracking_access_denied';
        if (denied) {
          setResult(null);
          terminal = true;
        }
        setError(
          denied
            ? 'This order is not available in your account.'
            : limited
              ? 'Too many checks. Try again shortly.'
              : 'Could not refresh order status. Try again.',
        );
        delay = backoff;
      } finally {
        clearTimeout(timeout);
        request = null;
        if (active) {
          setLoading(false);
          if (queuedWake) {
            queuedWake = false;
            wake();
          } else schedule(delay);
        }
      }
    }
    function pause() {
      clearTimer();
      queuedWake = false;
      mustCatchUp = true;
      if (request) {
        request.suppressed = true;
        request.controller.abort();
      }
    }
    function visibility() {
      if (available()) wake();
      else pause();
    }
    function offline() {
      pause();
      setError('Could not refresh order status. Reconnect and try again.');
    }
    const wakeFromEvent = () => wake();
    refreshNow.current = () => wake(true);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', wakeFromEvent);
    window.addEventListener('online', wakeFromEvent);
    window.addEventListener('offline', offline);
    if (available()) wake();
    else if (navigator.onLine === false) offline();
    return () => {
      active = false;
      pause();
      refreshNow.current = () => undefined;
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', wakeFromEvent);
      window.removeEventListener('online', wakeFromEvent);
      window.removeEventListener('offline', offline);
    };
  }, [selected, ownedNumber, customerAuthUserId]);
  const stages = result?.fulfillmentPreference === 'DELIVERY' ? deliveryStages : pickupStages;
  const current = result ? stages.findIndex((stage) => stage.id === result.status) : -1;
  const terminal = result && terminalStatuses.includes(result.status);
  return (
    <main className="shell tracking-page">
      <div className="menu-heading">
        <h1>Track your order</h1>
      </div>
      <section className="tracking-card">
        {!selected ? (
          <div className="empty-cart">
            <ReceiptText />
            <strong>No orders tracked on this device</strong>
            <p>
              {customerAuthUserId
                ? 'You can track previous account orders in your order history.'
                : 'Orders placed here appear automatically.'}
            </p>
            <NavLink href={customerAuthUserId ? '/account' : '/menu'} className="primary">
              {customerAuthUserId ? 'View my orders' : 'Explore our menu'}
            </NavLink>
          </div>
        ) : (
          <>
            {orders.length > 1 && (
              <label className="field">
                <span>Choose an order</span>
                <select
                  value={selected.orderNumber}
                  onChange={(event) =>
                    setSelected(orders.find((order) => order.orderNumber === event.target.value))
                  }
                >
                  {orders.map((order) => (
                    <option key={order.orderNumber} value={order.orderNumber}>
                      {order.orderNumber}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(!ownedNumber || result) && (
              <>
                <span className="tracking-order-label">Tracking order</span>
                <div className="tracking-number">{selected.orderNumber}</div>
              </>
            )}
            {loading && !result && <p role="status">Checking order status…</p>}
            {error && (
              <p role="alert" className="error">
                {error}
                {result && ' Showing the last confirmed status.'}
              </p>
            )}
            {result && (
              <>
                <span
                  role="status"
                  aria-live="polite"
                  className={`status-label${terminal ? ' closed' : ''}`}
                >
                  {terminal
                    ? result.status === 'REJECTED'
                      ? 'Order rejected'
                      : result.status === 'RETURNED'
                        ? 'Order returned'
                        : 'Order cancelled'
                    : stages[current]?.label}
                </span>
                {result.status === 'REJECTED' && result.rejectionReason && (
                  <p className="tracking-rejection-reason">{result.rejectionReason}</p>
                )}
                <CustomerReceiptButton orderNumber={result.orderNumber} status={result.status} />
                {!terminal && (
                  <ol className="timeline">
                    {stages.map((stage, index) => (
                      <li
                        className={`stage${index < current ? ' done' : index === current ? ' current' : ''}`}
                        key={stage.id}
                        aria-current={index === current ? 'step' : undefined}
                      >
                        <span className="circle">
                          {index < current ? <Check size={18} /> : index + 1}
                        </span>
                        <div>
                          <h3>{stage.label}</h3>
                          <p>{stage.description}</p>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </>
            )}
            {(error || !result || !terminalStatuses.includes(result.status)) && (
              <button
                type="button"
                className="outline"
                disabled={loading || rateLimited}
                onClick={() => refreshNow.current()}
              >
                {loading ? 'Checking…' : 'Refresh status'}
              </button>
            )}
            <NavLink href={ownedNumber ? '/account' : '/menu'} className="primary">
              {ownedNumber ? 'Back to my account' : 'Back to menu'}
            </NavLink>
          </>
        )}
      </section>
    </main>
  );
}
