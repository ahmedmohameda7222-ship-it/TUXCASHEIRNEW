import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { adminFetch } from '../lib/adminApi';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { moneyFromMinor } from './CustomerDirectory';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';

type Account = { id: string; name: string; contactNumber: string };
type Directory = { total: number; matching: number; accounts: Account[] };
type Address = {
  id: string;
  address: string;
  buildingNumber: string;
  apartmentNumber: string | null;
  landmark: string | null;
};
type Order = {
  id: string;
  orderId: string | null;
  createdAt: string;
  orderNumber: string;
  status: string;
  totalMinor: number | null;
};
type Detail = Account & { addresses: Address[]; orderCount: number | null; orders: Order[] };
const PAGE_SIZE = 10;
export function OnlineAccounts({ shopId }: { shopId: string }) {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const [page, setPage] = useState(0);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [orderPage, setOrderPage] = useState(0);
  const selectedAccountButton = useRef<HTMLButtonElement | null>(null);
  function closeAccount() {
    const trigger = selectedAccountButton.current;
    setAccountId(null);
    window.requestAnimationFrame(() => {
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    });
  }
  const endpoint = `/api/admin/customers?shopId=${encodeURIComponent(shopId)}`;
  const directory = useQuery({
    queryKey: ['admin', 'customers', shopId, 'online-accounts', search, page],
    queryFn: () =>
      adminFetch<Directory>(
        `${endpoint}&view=online-accounts&q=${encodeURIComponent(search)}&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`,
      ),
  });
  const detail = useQuery({
    queryKey: ['admin', 'customers', shopId, 'online-account', accountId, orderPage],
    enabled: accountId !== null,
    queryFn: () =>
      adminFetch<Detail>(
        `${endpoint}&view=online-account&accountId=${encodeURIComponent(accountId!)}&limit=${PAGE_SIZE}&offset=${orderPage * PAGE_SIZE}`,
      ),
  });
  return (
    <ResponsiveMasterDetail
      className="admin-online-accounts"
      listLabel="Online accounts"
      detailLabel="Online account details"
      detailActive={accountId !== null}
      activeTabId={accountId}
      backHref="/customers"
      onClosePanel={closeAccount}
      list={
        <div className="admin-online-accounts__list">
          <header className="admin-online-accounts__header">
            <h2>Online Accounts</h2>
            <strong>{directory.data?.total ?? '—'}</strong>
          </header>
          <div className="admin-customers-directory__toolbar">
            <label>
              Search online accounts
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(0);
                  setAccountId(null);
                }}
                placeholder="Name or contact number"
              />
            </label>
          </div>
          {directory.isLoading ? (
            <LoadingState title="Loading online accounts" />
          ) : directory.isError ? (
            <ErrorState
              title="Online accounts unavailable"
              action={
                <button className="admin-secondary-button" onClick={() => void directory.refetch()}>
                  Retry
                </button>
              }
            />
          ) : (
            <>
              {directory.data?.accounts.length ? (
                directory.data.accounts.map((account) => (
                  <button
                    type="button"
                    className={`admin-customer-row${accountId === account.id ? ' is-selected' : ''}`}
                    aria-pressed={accountId === account.id}
                    key={account.id}
                    onClick={(event) => {
                      selectedAccountButton.current = event.currentTarget;
                      setAccountId(account.id);
                      setOrderPage(0);
                    }}
                  >
                    <strong dir="auto">{account.name}</strong>
                    <span>{account.contactNumber}</span>
                  </button>
                ))
              ) : (
                <EmptyState title="No online accounts found" />
              )}
              {page > 0 || (directory.data?.matching ?? 0) > PAGE_SIZE ? (
                <nav
                  className="admin-online-accounts__pagination"
                  aria-label="Online account pages"
                >
                  <button
                    className="admin-secondary-button"
                    disabled={!page}
                    onClick={() => {
                      setPage((p) => p - 1);
                      setAccountId(null);
                    }}
                  >
                    Previous
                  </button>
                  <button
                    className="admin-secondary-button"
                    disabled={(page + 1) * PAGE_SIZE >= (directory.data?.matching ?? 0)}
                    onClick={() => {
                      setPage((p) => p + 1);
                      setAccountId(null);
                    }}
                  >
                    Next
                  </button>
                </nav>
              ) : null}
            </>
          )}
        </div>
      }
      detail={
        accountId !== null ? (
          <div className="admin-online-accounts__detail">
            {detail.isLoading ? (
              <LoadingState title="Loading account" />
            ) : detail.isError ? (
              <ErrorState
                title="Account unavailable"
                action={
                  <button className="admin-secondary-button" onClick={() => void detail.refetch()}>
                    Retry
                  </button>
                }
              />
            ) : detail.data ? (
              <>
                <header>
                  <h2 dir="auto">{detail.data.name}</h2>
                  <a href={`tel:${detail.data.contactNumber}`}>{detail.data.contactNumber}</a>
                </header>
                <h3>Saved addresses</h3>
                {detail.data.addresses.length ? (
                  <ul>
                    {detail.data.addresses.map((a) => (
                      <li key={a.id}>
                        <p dir="auto">{a.address}</p>
                        <p dir="auto">
                          Building {a.buildingNumber}
                          {a.apartmentNumber ? ` · Apartment ${a.apartmentNumber}` : ''}
                        </p>
                        {a.landmark ? <p dir="auto">{a.landmark}</p> : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState title="No saved addresses" />
                )}
                {detail.data.orderCount !== null ? (
                  <>
                    <h3>Order history ({detail.data.orderCount})</h3>
                    {detail.data.orders.length ? (
                      <ul>
                        {detail.data.orders.map((o) => (
                          <li key={o.id}>
                            <strong>
                              {o.orderId ? (
                                <Link href={`/orders/${o.orderId}`}>{o.orderNumber}</Link>
                              ) : (
                                o.orderNumber
                              )}
                            </strong>
                            <p>
                              {o.status.replaceAll('_', ' ').toLowerCase()} ·{' '}
                              {new Date(o.createdAt).toLocaleDateString('en-GB', {
                                timeZone: 'Africa/Cairo',
                              })}
                            </p>
                            {o.totalMinor !== null ? <p>{moneyFromMinor(o.totalMinor)}</p> : null}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <EmptyState title="No online orders" />
                    )}
                    {orderPage > 0 || detail.data.orderCount > PAGE_SIZE ? (
                      <nav
                        className="admin-online-accounts__pagination"
                        aria-label="Account order pages"
                      >
                        <button
                          className="admin-secondary-button"
                          disabled={!orderPage}
                          onClick={() => setOrderPage((p) => p - 1)}
                        >
                          Previous
                        </button>
                        <button
                          className="admin-secondary-button"
                          disabled={(orderPage + 1) * PAGE_SIZE >= detail.data.orderCount}
                          onClick={() => setOrderPage((p) => p + 1)}
                        >
                          Next
                        </button>
                      </nav>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null
      }
    />
  );
}
