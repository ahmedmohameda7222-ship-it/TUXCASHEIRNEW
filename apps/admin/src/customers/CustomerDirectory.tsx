import type {
  CustomerDirectoryEntry,
  CustomerDirectoryResult,
  CustomerSort,
} from '@tux/admin-contracts';
import { AdminMetricStrip } from '../components/layout/AdminMetricStrip';

import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';

const PAGE_SIZE = 10;

function customerName(customer: CustomerDirectoryEntry): string {
  return customer.displayName?.trim() || 'Unnamed customer';
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toLocaleUpperCase())
    .join('');
}

export function moneyFromMinor(minor: number | null): string {
  if (minor === null || !Number.isSafeInteger(minor)) return 'Unavailable';
  const value = BigInt(minor);
  const abs = value < 0n ? -value : value;
  const pounds = new Intl.NumberFormat('en-EG').format(abs / 100n);
  const pennies = String(abs % 100n).padStart(2, '0');
  return `${value < 0n ? '-' : ''}EGP ${pounds}.${pennies}`;
}

function dateText(date: string | null): string {
  if (!date) return '—';
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime())
    ? '—'
    : parsed.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'Africa/Cairo',
      });
}

export function CustomerDirectory({
  result,
  sort,
  page,
  onSortChange,
  onPageChange,
  selectedId,
  query,
  onQueryChange,
  onSelect,
  loading,
  fetching,
  error,
  onRetry,
}: {
  result: CustomerDirectoryResult | undefined;
  sort: CustomerSort;
  page: number;
  onSortChange(value: CustomerSort): void;
  onPageChange(page: number): void;
  selectedId: string | null;
  query: string;
  onQueryChange(value: string): void;
  onSelect(customerId: string): void;
  loading: boolean;
  fetching: boolean;
  error: boolean;
  onRetry(): void;
}) {
  const rows = result?.customers ?? [];
  const matching = result?.matchingCustomers ?? 0;
  const start = page * PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(matching / PAGE_SIZE));
  const top = result?.topCustomer;
  return (
    <section className="admin-customers-workspace" aria-label="Customer directory">
      {result ? (
        <AdminMetricStrip
          compact
          label="Customer insights"
          metrics={[
            {
              id: 'total',
              label: 'Total customers',
              value: result.totalCustomers,
              onSelect: () => {
                onQueryChange('');
                onPageChange(0);
                onSortChange('name');
              },
            },
            ...(result.canViewSpend
              ? [
                  {
                    id: 'top',
                    label: 'Top spender',
                    value: top ? (
                      <span className="admin-customer-top">
                        <strong>{moneyFromMinor(top.lifetimeSpendMinor)}</strong>
                        <small>{customerName(top)}</small>
                      </span>
                    ) : (
                      'No payments yet'
                    ),
                    ...(top ? { onSelect: () => onSelect(top.id) } : {}),
                  },
                ]
              : []),
          ]}
        />
      ) : null}
      <div className="admin-customers-directory">
        <div className="admin-customers-directory__toolbar">
          <label className="admin-customers-directory__search">
            <span className="sr-only">Search customers</span>
            <input
              type="search"
              aria-label="Search customers"
              value={query}
              placeholder="Search by name or phone..."
              onChange={(event) => {
                onPageChange(0);
                onQueryChange(event.currentTarget.value);
              }}
            />
          </label>
          <select
            aria-label="Sort customers"
            value={sort}
            onChange={(event) => {
              onPageChange(0);
              onSortChange(event.currentTarget.value as CustomerSort);
            }}
          >
            <option value="name">Name (A – Z)</option>
            {result?.canViewSpend ? <option value="spend">Highest lifetime spend</option> : null}
            <option value="orders">Most orders</option>
            <option value="recent">Last order</option>
          </select>
        </div>
        {fetching && !loading ? (
          <p className="admin-customers-directory__scope" role="status">
            Updating…
          </p>
        ) : null}
        <div className="admin-customers-directory__columns" aria-hidden="true">
          <span>Customer</span>
          <span>Orders</span>
          <span>Lifetime spend</span>
          <span>Last order</span>
        </div>
        {loading ? <LoadingState title="Loading customers" /> : null}
        {error ? (
          <ErrorState
            title="Customers could not be loaded"
            action={
              <button className="admin-secondary-button" type="button" onClick={onRetry}>
                Retry
              </button>
            }
          />
        ) : null}
        {!loading && !error && rows.length === 0 ? (
          <EmptyState
            title="No matching customers"
            description="Try another name or phone number."
          />
        ) : null}
        {!loading && !error
          ? rows.map((customer) => (
              <button
                key={customer.id}
                type="button"
                className={
                  customer.id === selectedId
                    ? 'admin-customer-row is-selected'
                    : 'admin-customer-row'
                }
                aria-current={customer.id === selectedId ? 'true' : undefined}
                onClick={() => onSelect(customer.id)}
              >
                <span className="admin-customer-row__identity">
                  <span className="admin-customer-row__initials" aria-hidden="true">
                    {initials(customerName(customer))}
                  </span>
                  <span className="admin-customer-row__name">
                    <strong>{customerName(customer)}</strong>
                    <small>{customer.normalizedPhone}</small>
                  </span>
                </span>
                <span className="admin-customer-row__orders">
                  <strong>{customer.orderCount}</strong>
                  <small> orders</small>
                </span>
                <span className="admin-customer-row__spend">
                  <small className="admin-customer-row__spend-label">Lifetime: </small>
                  {moneyFromMinor(customer.lifetimeSpendMinor)}
                </span>
                <span className="admin-customer-row__last">
                  <strong>
                    <small className="admin-customer-row__last-label">Last: </small>
                    {customer.lastOrderValueMinor === null
                      ? '—'
                      : moneyFromMinor(customer.lastOrderValueMinor)}
                  </strong>
                  {customer.lastOrderAt ? <small>{dateText(customer.lastOrderAt)}</small> : null}
                </span>
              </button>
            ))
          : null}
        {!loading && !error ? (
          <footer className="admin-customers-directory__footer">
            <span>
              {matching === 0 ? 'Showing 0' : `Showing ${start + 1}–${start + rows.length}`}
              {' of '}
              {matching} customers
            </span>
            {totalPages > 1 ? (
              <div className="admin-customers-directory__pager">
                <button
                  type="button"
                  aria-label="Previous customer page"
                  disabled={page === 0}
                  onClick={() => onPageChange(Math.max(0, page - 1))}
                >
                  ‹
                </button>
                <span aria-label="Customer page">{page + 1}</span>
                <button
                  type="button"
                  aria-label="Next customer page"
                  disabled={page >= totalPages - 1}
                  onClick={() => onPageChange(Math.min(totalPages - 1, page + 1))}
                >
                  ›
                </button>
              </div>
            ) : null}
          </footer>
        ) : null}
      </div>
    </section>
  );
}
