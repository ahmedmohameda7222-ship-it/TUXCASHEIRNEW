import type { CustomerProfile } from '@tux/admin-contracts';
import { useState } from 'react';
import { Link } from 'wouter';
import { AdminMetricStrip } from '../components/layout/AdminMetricStrip';
import { detailPath } from '../components/layout/detailRoute';

export function money(minor: number): string {
  if (!Number.isSafeInteger(minor)) return 'Unavailable';
  const value = BigInt(minor),
    abs = value < 0n ? -value : value;
  return `EGP ${value < 0n ? '-' : ''}${new Intl.NumberFormat('en-EG').format(abs / 100n)}.${String(abs % 100n).padStart(2, '0')}`;
}
function date(value: string | null): string {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? '—'
    : new Intl.DateTimeFormat('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'Africa/Cairo',
      }).format(parsed);
}
const statusLabel = {
  ACTIVE: 'Active',
  DONE: 'Completed',
  CANCELLED: 'Cancelled',
  RETURNED: 'Returned',
} as const;
export function CustomerDetailPage({
  customer,
  canMerge,
  canViewOrders,
  onMerge,
}: {
  customer: CustomerProfile;
  canMerge: boolean;
  canViewOrders: boolean;
  onMerge(): void;
}) {
  const [visible, setVisible] = useState(15);
  return (
    <article
      className="admin-customer-detail"
      aria-label={`Customer ${customer.displayName ?? customer.normalizedPhone}`}
    >
      <header className="admin-customer-detail__header">
        <div>
          <h2>{customer.displayName ?? 'Unnamed customer'}</h2>
          <a href={`tel:${customer.normalizedPhone}`}>{customer.normalizedPhone}</a>
          <p className="admin-customer-muted admin-customer-last-order">
            Last order: {date(customer.lastOrderAt)}
          </p>
        </div>
        {canMerge ? (
          <button type="button" className="admin-secondary-button" onClick={onMerge}>
            Merge duplicate
          </button>
        ) : null}
      </header>
      <AdminMetricStrip
        compact
        label="Customer summary"
        metrics={[
          { id: 'orders', label: 'Orders', value: customer.orderCount },
          {
            id: 'value',
            label: 'Completed order value',
            value: money(customer.completedOrderValueMinor),
          },
        ]}
      />
      <section className="admin-customer-detail__section">
        <h3>Addresses</h3>
        {customer.addresses.length ? (
          <ul className="admin-customer-addresses">
            {customer.addresses.map((address) => (
              <li key={address.id}>{address.address}</li>
            ))}
          </ul>
        ) : (
          <p className="admin-customer-muted">No saved addresses.</p>
        )}
      </section>
      <section className="admin-customer-detail__section" aria-label="Order history">
        <h3>Order history</h3>
        {!canViewOrders ? (
          <p className="admin-customer-muted">Order history is not available for your access.</p>
        ) : customer.orders.length === 0 ? (
          <p className="admin-customer-muted">No orders yet.</p>
        ) : (
          <ul className="admin-customer-order-list">
            {customer.orders.slice(0, visible).map((order) => {
              const content = (
                <>
                  <span>
                    <strong>
                      #{order.displayOrderNo} · {order.orderType}
                    </strong>
                    <small>
                      {date(order.createdAt)} · {statusLabel[order.status]}
                    </small>
                  </span>
                  <strong>{money(order.totalMinor)}</strong>
                </>
              );
              return (
                <li key={order.id}>
                  {canViewOrders ? (
                    <Link href={detailPath('/orders', order.id)}>{content}</Link>
                  ) : (
                    <div>{content}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {canViewOrders && visible < customer.orders.length ? (
          <button
            className="admin-secondary-button"
            type="button"
            onClick={() => setVisible((v) => v + 15)}
          >
            Load more orders
          </button>
        ) : null}
      </section>
    </article>
  );
}
