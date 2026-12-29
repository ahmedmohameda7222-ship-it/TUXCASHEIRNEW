import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useCustomerAccount } from './CustomerAccount';
import { CustomerReceiptButton } from './CustomerReceiptButton';
import type { HistoryPage, HistoryStatus } from './accountContract';
import './account.css';

const statusLabels: Record<HistoryStatus, string> = {
  SUBMITTED: 'Submitted',
  PREPARING: 'Approved · Preparing',
  READY_FOR_PICKUP: 'Ready for pickup',
  COLLECTED: 'Collected',
  OUT_FOR_DELIVERY: 'In delivery',
  DELIVERED: 'Delivered',
  RETURNED: 'Returned',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
};
const formatDate = (date: string) =>
  new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Cairo',
  }).format(new Date(date));
const money = (minor: number) =>
  new Intl.NumberFormat('en-EG', {
    style: 'currency',
    currency: 'EGP',
    maximumFractionDigits: 2,
  }).format(minor / 100);

export function OrderHistoryPage() {
  const account = useCustomerAccount();
  const subject = account.verified && account.profile && !account.loading ? account.userId : null;
  if (account.loading)
    return (
      <section className="tux-account" aria-label="Customer account">
        <h1>Order history</h1>
        <p role="status">Checking your account…</p>
      </section>
    );
  if (!subject)
    return (
      <section className="tux-account" aria-label="Customer account">
        <h1>Order history</h1>
        <p>Sign in to see orders placed through your account.</p>
        <Link href="/account" className="tux-account-primary">
          Sign in
        </Link>
        <Link href="/menu" className="tux-account-back">
          Back to menu
        </Link>
      </section>
    );
  // Identity change unmounts the old list and receipt instances immediately.
  return <OwnedHistory key={subject} subject={subject} />;
}

function OwnedHistory({ subject }: { subject: string }) {
  const account = useCustomerAccount();
  const [history, setHistory] = useState<HistoryPage | null>(null);
  const [historyError, setHistoryError] = useState('');
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyRevision, setHistoryRevision] = useState(0);
  const generation = useRef(0);
  const busy = useRef(false);
  useEffect(() => {
    const current = ++generation.current;
    busy.current = true;
    // OwnedHistory is keyed by the verified account subject. Retain its own
    // last confirmed history while revalidating; identity changes unmount it.
    setHistoryBusy(true);
    setHistoryError('');
    void account
      .getHistory(subject)
      .then((page) => {
        if (generation.current === current) setHistory(page);
      })
      .catch((cause) => {
        if (generation.current !== current) return;
        if (cause instanceof Error && cause.message === 'history_access_denied') {
          setHistory(null);
          setHistoryError('Order history is no longer available. Please sign in again or retry.');
        } else setHistoryError('Could not load your order history. Please retry.');
      })
      .finally(() => {
        if (generation.current === current) {
          busy.current = false;
          setHistoryBusy(false);
        }
      });
    return () => {
      generation.current++;
    };
  }, [subject, account.getHistory, historyRevision]);

  const loadMore = async () => {
    const cursor = history?.nextCursor;
    if (!cursor || busy.current) return;
    const current = generation.current;
    busy.current = true;
    setHistoryBusy(true);
    setHistoryError('');
    try {
      const page = await account.getHistory(subject, cursor);
      if (generation.current === current)
        setHistory((previous) =>
          previous
            ? {
                orders: [
                  ...previous.orders,
                  ...page.orders.filter(
                    (order) =>
                      !order.requestId ||
                      !previous.orders.some((existing) => existing.requestId === order.requestId),
                  ),
                ],
                nextCursor: page.nextCursor,
              }
            : previous,
        );
    } catch (cause) {
      if (generation.current === current) {
        if (cause instanceof Error && cause.message === 'history_access_denied') {
          setHistory(null);
          setHistoryError('Order history is no longer available. Please sign in again or retry.');
        } else setHistoryError('Could not load more orders. Please retry.');
      }
    } finally {
      if (generation.current === current) {
        busy.current = false;
        setHistoryBusy(false);
      }
    }
  };
  const visibleHistory = history;
  return (
    <section className="tux-account" aria-label="Customer account">
      <div className="tux-account-heading">
        <Link href="/account" className="tux-account-back">
          ← Back to my account
        </Link>
        <h1>Order history</h1>
      </div>
      <div className="tux-account-card">
        <div className="tux-account-card-head">
          <h2>Your orders</h2>
          <button
            type="button"
            disabled={historyBusy}
            onClick={() => setHistoryRevision((value) => value + 1)}
          >
            Refresh
          </button>
        </div>
        <p className="tux-account-caption">Orders placed through your account.</p>
        {historyError && (
          <p role="alert" className="tux-account-alert">
            {historyError}
            {visibleHistory && ' Showing the last confirmed orders.'}
          </p>
        )}
        {historyBusy && visibleHistory && <p role="status">Refreshing orders…</p>}
        {historyBusy && !visibleHistory ? (
          <p role="status">Loading orders…</p>
        ) : visibleHistory?.orders.length === 0 ? (
          <p>No account orders yet.</p>
        ) : (
          visibleHistory?.orders.map((order, index) => (
            <article
              key={order.requestId ?? order.orderNumber + order.createdAt + index}
              className="tux-account-order"
            >
              <div className="tux-account-card-head">
                <h3>{order.orderNumber}</h3>
                <span
                  className={'tux-account-status tux-account-status-' + order.status.toLowerCase()}
                >
                  {order.status === 'PREPARING' && order.fulfillmentPreference === 'DELIVERY'
                    ? 'Approved'
                    : statusLabels[order.status]}
                </span>
              </div>
              <p className="tux-account-caption">{formatDate(order.createdAt)}</p>
              {order.status === 'REJECTED' && order.rejectionReason && (
                <p className="tux-account-caption">{order.rejectionReason}</p>
              )}
              <ul>
                {order.items.map((item, itemIndex) => (
                  <li key={item.productName + itemIndex}>
                    {item.quantity} × {item.productName}
                    {item.removedIngredients?.map((entry) => (
                      <div className="ingredient-without" key={entry.label}>
                        Without {entry.label}
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
              <p>
                Estimated items total: <strong>{money(order.estimatedItemsSubtotalMinor)}</strong>
              </p>
              <div className="tux-account-actions">
                <Link
                  className="tux-account-outline"
                  href={
                    order.requestId
                      ? '/track-order?request=' + encodeURIComponent(order.requestId)
                      : '/track-order?order=' + encodeURIComponent(order.orderNumber)
                  }
                >
                  Track order
                </Link>
                <CustomerReceiptButton
                  orderNumber={order.orderNumber}
                  requestId={order.requestId}
                  status={order.status}
                />
              </div>
            </article>
          ))
        )}
        {visibleHistory?.nextCursor && (
          <button
            className="tux-account-outline"
            type="button"
            disabled={historyBusy}
            onClick={() => void loadMore()}
          >
            {historyBusy ? 'Loading…' : 'Load more orders'}
          </button>
        )}
        {visibleHistory?.orders.length === 0 && (
          <Link href="/menu" className="tux-account-primary">
            Explore our menu
          </Link>
        )}
      </div>
    </section>
  );
}
