import { useEffect, useState } from 'react';
import { ReceiptText, Check } from 'lucide-react';
import { NavLink } from '@/components/NavLink';
import {
  trackedOrders,
  trackOnlineOrder,
  type OrderTrackingResult,
  type TrackedOrder,
  type TrackingStatus,
} from '@/lib/order-tracking';
const stages = [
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
export default function TrackOrder() {
  const [orders] = useState(() => trackedOrders());
  const [selected, setSelected] = useState<TrackedOrder | undefined>(orders[0]);
  const [result, setResult] = useState<OrderTrackingResult | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setResult(null);
    setError('');
    if (!selected) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const refresh = async () => {
      if (!active) return;
      if (document.hidden) {
        timer = setTimeout(refresh, 10000);
        return;
      }
      setLoading(true);
      try {
        const next = await trackOnlineOrder(selected, controller.signal);
        if (!active) return;
        setResult(next);
        setError('');
        if (!['COLLECTED', 'REJECTED', 'CANCELLED'].includes(next.status))
          timer = setTimeout(refresh, 10000);
      } catch (e) {
        if (!active) return;
        setError(
          e instanceof Error && e.message === 'tracking_rate_limited'
            ? 'Too many checks. Try again shortly.'
            : 'Could not refresh order status. Try again.',
        );
        timer = setTimeout(refresh, 30000);
      } finally {
        if (active) setLoading(false);
      }
    };
    void refresh();
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [selected, attempt]);
  const current = result ? stages.findIndex((stage) => stage.id === result.status) : -1;
  const terminal = result && ['REJECTED', 'CANCELLED'].includes(result.status);
  return (
    <main className="shell tracking-page">
      <div className="menu-heading">
        <NavLink href="/" className="crumb">
          Home /
        </NavLink>
        <h1>Track your order</h1>
      </div>
      <section className="tracking-card">
        {!selected ? (
          <div className="empty-cart">
            <ReceiptText />
            <strong>No orders tracked on this device</strong>
            <p>Orders placed here appear automatically.</p>
            <NavLink href="/menu" className="primary">
              Explore our menu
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
            <div className="tracking-number">{selected.orderNumber}</div>
            {loading && !result && <p role="status">Checking order status…</p>}
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            {result && (
              <>
                <span className={`status-label${terminal ? ' closed' : ''}`}>
                  {terminal
                    ? result.status === 'REJECTED'
                      ? 'Order rejected'
                      : 'Order cancelled'
                    : stages[current]?.label}
                </span>
                {!terminal && (
                  <ol className="timeline">
                    {stages.map((stage, index) => (
                      <li
                        className={`stage${index < current ? ' done' : index === current ? ' current' : ''}`}
                        key={stage.id}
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
            {(error ||
              !result ||
              !['COLLECTED', 'REJECTED', 'CANCELLED'].includes(
                result.status as TrackingStatus,
              )) && (
              <button
                type="button"
                className="outline"
                disabled={loading}
                onClick={() => setAttempt((a) => a + 1)}
              >
                {loading ? 'Checking…' : 'Refresh status'}
              </button>
            )}
            <NavLink href="/menu" className="primary">
              Back to menu
            </NavLink>
          </>
        )}
      </section>
    </main>
  );
}
