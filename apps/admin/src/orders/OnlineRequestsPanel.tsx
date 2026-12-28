import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { AdminOnlineOrderRequestsResult, AdminOnlineOrderRequest } from '@tux/admin-contracts';
import { useState } from 'react';
import { Link } from 'wouter';

import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { adminFetch } from '../lib/adminApi';
import { formatEgp } from '../finance/money';

type OnlineStatus = AdminOnlineOrderRequest['status'] | '';

const requestStatusLabels: Record<AdminOnlineOrderRequest['status'], string> = {
  PENDING: 'Pending',
  PROCESSING: 'Being processed',
  ACCEPTED: 'Accepted',
  REJECTED: 'Rejected',
};
function submittedItems(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    return typeof row['productName'] === 'string' &&
      typeof row['quantity'] === 'number' &&
      Number.isSafeInteger(row['quantity']) &&
      row['quantity'] > 0
      ? [{ name: row['productName'], quantity: row['quantity'] }]
      : [];
  });
}
function preferenceLabel(value: string): string {
  const known: Record<string, string> = {
    PICKUP: 'Take away',
    DELIVERY: 'Delivery',
    DINE_IN: 'Dine in',
    CASH: 'Cash',
    CARD: 'Card',
    INSTAPAY: 'Instapay',
    SPLIT: 'Split payment',
  };
  return known[value] ?? value;
}
function cairoTime(value: string): string {
  return new Intl.DateTimeFormat('en-EG', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Cairo',
  }).format(new Date(value));
}

export function OnlineRequestsPanel({
  shopId,
  initialStatus = '',
  date = '',
}: {
  shopId: string;
  initialStatus?: OnlineStatus;
  date?: string;
}) {
  const [status, setStatus] = useState<OnlineStatus>(initialStatus);
  const requests = useInfiniteQuery({
    queryKey: ['admin', 'orders', shopId, 'online-requests', status, date],
    initialPageParam: null as string | null,
    refetchInterval: 20_000,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ shopId, view: 'online-requests', limit: '50' });
      if (status) params.set('status', status);
      if (date) params.set('date', date);
      if (pageParam) params.set('cursor', pageParam);
      return adminFetch<AdminOnlineOrderRequestsResult>(`/api/admin/orders?${params}`);
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  // The pending list is not proof that no rejected request exists. Ask for a
  // single real rejected row in the same scope/date; no count or financial
  // projection is synthesized from the request history.
  const rejectedExists = useQuery({
    queryKey: ['admin', 'orders', shopId, 'rejected-requests-exist', date],
    enabled: status !== 'REJECTED',
    refetchInterval: 20_000,
    queryFn: () => {
      const params = new URLSearchParams({
        shopId,
        view: 'online-requests',
        status: 'REJECTED',
        limit: '1',
      });
      if (date) params.set('date', date);
      return adminFetch<AdminOnlineOrderRequestsResult>(`/api/admin/orders?${params}`);
    },
  });
  const hasRejected =
    rejectedExists.data?.shopId === shopId &&
    rejectedExists.data.rows.some((row) => row.shopId === shopId && row.status === 'REJECTED');
  const pages = requests.data?.pages ?? [];
  const mismatchedShop = pages.some((page) => page.shopId !== shopId);
  const rows = mismatchedShop
    ? []
    : pages.flatMap((page) => page.rows).filter((request) => request.shopId === shopId);

  return (
    <section className="admin-online-orders" aria-label="Online order history">
      <header className="admin-online-orders__header">
        <div>
          <p>The cashier accepts or rejects online orders in Operations.</p>
          {date ? (
            <p>
              Calendar day (Africa/Cairo): {date}
              {status !== 'REJECTED' ? ' · request submission date' : ' · rejection date'}
            </p>
          ) : null}
        </div>
        <label className="admin-field">
          <span>Request status</span>
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value as OnlineStatus)}
          >
            <option value="">All requests</option>
            <option value="PENDING">Incoming / Pending</option>
            <option value="PROCESSING">Claimed in Operations</option>
            <option value="ACCEPTED">Accepted</option>
            {hasRejected || status === 'REJECTED' ? (
              <option value="REJECTED">Rejected</option>
            ) : null}
          </select>
        </label>
      </header>
      {requests.isLoading ? <LoadingState title="Loading online orders" /> : null}
      {requests.isError ? (
        <ErrorState
          title="Online orders could not be loaded"
          action={
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => void requests.refetch()}
            >
              Retry
            </button>
          }
        />
      ) : null}
      {mismatchedShop ? <p role="alert">Request shop mismatch. Results withheld.</p> : null}
      {!requests.isLoading && !requests.isError && pages.length > 0 && rows.length === 0 ? (
        <EmptyState
          title="No matching online orders"
          description="No online request history matches the selected shop, status and date."
        />
      ) : null}
      {!mismatchedShop ? (
        <ol className="admin-orders-list admin-online-order-list">
          {rows.map((request) => (
            <li className="admin-order-detail__card admin-online-order-row" key={request.id}>
              <div className="admin-online-card-heading">
                <div>
                  <strong>{request.onlineOrderNumber ?? 'Online request'}</strong>
                  <small>{request.customerName}</small>
                  {request.normalizedPhone ? <small>{request.normalizedPhone}</small> : null}
                </div>
              </div>
              <div className="admin-online-order-meta">
                <strong>{preferenceLabel(request.fulfillmentPreference)}</strong>
                <span>{preferenceLabel(request.paymentPreference)} requested</span>
              </div>
              <span
                className="admin-order-row__status admin-online-order-status"
                data-status={request.status}
              >
                {requestStatusLabels[request.status]}
              </span>
              <time className="admin-online-order-time" dateTime={request.createdAt}>
                {cairoTime(request.createdAt)}
              </time>
              {request.resolvedAt ? <p>Resolved: {cairoTime(request.resolvedAt)}</p> : null}
              {request.status === 'REJECTED' ? (
                <p>
                  Rejection reason:{' '}
                  {request.customerRejectionReason ?? request.rejectionReason ?? 'Not recorded'}
                </p>
              ) : null}
              <div className="admin-online-order-amount">
                <small>Requested subtotal</small>
                <strong>{formatEgp(request.itemsSubtotalMinor)}</strong>
              </div>
              {submittedItems(request.trustedItems).length ? (
                <details>
                  <summary>Submitted items</summary>
                  <ul>
                    {submittedItems(request.trustedItems).map((item, i) => (
                      <li key={i}>
                        {item.quantity} × {item.name}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {request.status === 'ACCEPTED' && request.acceptedOrderId ? (
                <Link
                  className="admin-secondary-button"
                  href={`/orders/${request.acceptedOrderId}`}
                >
                  Open order
                </Link>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
      {!mismatchedShop && requests.hasNextPage ? (
        <button
          className="admin-secondary-button"
          type="button"
          disabled={requests.isFetchingNextPage}
          onClick={() => void requests.fetchNextPage()}
        >
          {requests.isFetchingNextPage ? 'Loading older requests…' : 'Load older requests'}
        </button>
      ) : null}
    </section>
  );
}
