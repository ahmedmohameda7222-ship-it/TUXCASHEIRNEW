import type { AdminOrderSource, AdminOrderStatus } from '@tux/admin-contracts';
import { cairoCalendarDayRange, cairoDayAt } from '../../shared/cairoCalendarDay';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ListFilter, Search } from 'lucide-react';
import { useLocation, useSearch } from 'wouter';

import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { AdminMetricStrip } from '../components/layout/AdminMetricStrip';
import { PageScaffold } from '../components/layout/PageScaffold';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import { detailIdFromPath, detailPath } from '../components/layout/detailRoute';
import { useShopScope } from '../shops/ShopScopeProvider';
import { formatEgp } from '../finance/money';
import { CancelOrderSheet } from './CancelOrderSheet';
import { OrderDetailPage } from './OrderDetailPage';
import { OnlineRequestsPanel } from './OnlineRequestsPanel';
import { RefundReturnPage } from './RefundReturnPage';
import { useOrders, type OrderSearchFilters } from './useOrders';
import { toOrderTimeRange } from './orderDateRange';
import './orders.css';

type ActionMode = 'cancel' | 'refund' | 'return' | null;
type OrderTab = { id: string; label: string };
const REVENUE_TAB = 'net-revenue';

function orderStatusLabel(value: AdminOrderStatus): string {
  return { ACTIVE: 'Active', DONE: 'Completed', CANCELLED: 'Cancelled', RETURNED: 'Returned' }[
    value
  ];
}

function orderSourceLabel(value: AdminOrderSource): string {
  return value === 'POS' ? 'In-store' : 'Online';
}

function readableError(error: unknown): string | null {
  if (!error) return null;
  const raw = error instanceof Error ? error.message : String(error);
  return raw.trim().replaceAll('_', ' ').replaceAll('-', ' ') || 'Order action failed';
}

export function OrdersPage() {
  const { scope, principal } = useShopScope();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const [location, navigate] = useLocation();
  const selectedId = detailIdFromPath(location, '/orders');
  const deepLink = new URLSearchParams(useSearch());
  const onlineView = !selectedId && deepLink.get('view') === 'online-requests';
  const onlineDate = deepLink.get('date') ?? '';
  const initialOnlineStatus =
    deepLink.get('status') === 'PENDING' ||
    deepLink.get('status') === 'PROCESSING' ||
    deepLink.get('status') === 'ACCEPTED' ||
    deepLink.get('status') === 'REJECTED'
      ? (deepLink.get('status') as 'PENDING' | 'PROCESSING' | 'ACCEPTED' | 'REJECTED')
      : '';
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<AdminOrderStatus | ''>('');
  const [source, setSource] = useState<AdminOrderSource | ''>('');
  const [period, setPeriod] = useState<'today' | 'yesterday' | 'custom' | 'all'>('today');
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');
  const today = cairoDayAt(Date.now());
  const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86_400_000)
    .toISOString()
    .slice(0, 10);
  const timeRange = useMemo(() => {
    if (period === 'custom') return toOrderTimeRange(fromInput, toInput);
    if (period === 'all') return { from: null, to: null, error: null };
    const range = cairoCalendarDayRange(period === 'today' ? today : yesterday);
    return range
      ? { ...range, error: null }
      : { from: null, to: null, error: 'Date range unavailable' };
  }, [period, today, yesterday, fromInput, toInput]);
  const [action, setAction] = useState<ActionMode>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [revenueOpen, setRevenueOpen] = useState(false);
  const [openTabs, setOpenTabs] = useState<OrderTab[]>([]);
  const [lastTabId, setLastTabId] = useState<string | null>(null);
  const activeTabId = revenueOpen ? REVENUE_TAB : selectedId;
  function rememberTab(tab: OrderTab) {
    setOpenTabs((tabs) => (tabs.some((item) => item.id === tab.id) ? tabs : [...tabs, tab]));
    setLastTabId(tab.id);
  }
  function selectTab(id: string) {
    setAction(null);
    setLastTabId(id);
    setRevenueOpen(id === REVENUE_TAB);
    navigate(id === REVENUE_TAB ? '/orders' : detailPath('/orders', id));
  }
  function closeTab(id: string) {
    const index = openTabs.findIndex((tab) => tab.id === id);
    const remaining = openTabs.filter((tab) => tab.id !== id);
    setOpenTabs(remaining);
    if (activeTabId === id) {
      const next = remaining[Math.min(index, remaining.length - 1)];
      if (next) selectTab(next.id);
      else {
        setLastTabId(null);
        closePanel();
      }
    } else if (lastTabId === id) {
      setLastTabId(remaining.at(-1)?.id ?? null);
    }
  }
  const lastOrderButton = useRef<HTMLButtonElement | null>(null);
  const searchInput = useRef<HTMLInputElement | null>(null);
  const returnScroll = useRef<number | null>(null);
  const detailActive = Boolean(selectedId || revenueOpen);
  const previousDetailActive = useRef(detailActive);
  useEffect(() => {
    if (!detailActive && previousDetailActive.current) {
      if (returnScroll.current !== null)
        window.scrollTo({ top: returnScroll.current, behavior: 'instant' });
      if (lastOrderButton.current?.isConnected)
        lastOrderButton.current.focus({ preventScroll: true });
      else searchInput.current?.focus({ preventScroll: true });
      lastOrderButton.current = null;
      returnScroll.current = null;
    }
    previousDetailActive.current = detailActive;
  }, [detailActive]);
  function closePanel() {
    setRevenueOpen(false);
    setAction(null);
    if (selectedId) navigate('/orders');
  }
  // The route is not shop-qualified. Clear a previous shop's selection and open
  // action when the authorized scope changes, but preserve initial deep links.
  const previousShopId = useRef(shopId);
  useEffect(() => {
    if (previousShopId.current === shopId) return;
    previousShopId.current = shopId;
    setAction(null);
    setRevenueOpen(false);
    setPeriod('today');
    setOpenTabs([]);
    setLastTabId(null);
    if (selectedId) navigate('/orders');
  }, [shopId, selectedId, navigate]);

  const authorizedShop =
    shopId && principal.shopIds.includes(shopId)
      ? principal.shopSummaries?.find((shop) => shop.id === shopId)
      : undefined;
  const shopName = authorizedShop?.name?.trim() || (shopId ? `Shop ${shopId}` : '');
  const hasActiveFilters = Boolean(query.trim() || status || source || period !== 'today');
  const clearFilters = () => {
    setQuery('');
    setStatus('');
    setSource('');
    setPeriod('today');
    setFromInput('');
    setToInput('');
  };

  const filters = useMemo<OrderSearchFilters>(
    () => ({
      query,
      statuses: status ? [status] : [],
      source: source || null,
      businessDayId: null,
      from: timeRange.from,
      to: timeRange.to,
      limit: 50,
    }),
    [query, source, status, timeRange.from, timeRange.to],
  );
  const ordersApi = useOrders(
    shopId,
    onlineView ? null : selectedId,
    filters,
    !onlineView && timeRange.error === null,
  );
  const verifiedKpis = ordersApi.kpiQuery.data?.shopId === shopId ? ordersApi.kpiQuery.data : null;
  const kpiHint = ordersApi.kpiQuery.isLoading
    ? 'Loading verified shop total'
    : ordersApi.kpiQuery.isError
      ? 'Verified shop totals unavailable; retry using refresh'
      : 'Full shop, selected date/time range';
  const periodLabel =
    period === 'today'
      ? 'Today'
      : period === 'yesterday'
        ? 'Yesterday'
        : period === 'all'
          ? 'All dates'
          : 'Custom range';
  const metricScope =
    ordersApi.kpiQuery.isError || ordersApi.kpiQuery.isLoading
      ? kpiHint
      : 'Full shop · ' + periodLabel;
  const canViewFinance = principal.permissions.includes('finance.view');
  const rows = useMemo(
    () =>
      timeRange.error === null
        ? (ordersApi.searchQuery.data?.pages.flatMap((page) => page.rows) ?? [])
        : [],
    [ordersApi.searchQuery.data, timeRange.error],
  );

  const receivedDetail = ordersApi.detailQuery.data;
  const detail =
    receivedDetail?.shopId === shopId && receivedDetail?.id === selectedId
      ? receivedDetail
      : undefined;
  useEffect(() => {
    if (!detail || previousShopId.current !== shopId) return;
    const label = `Order ${detail.displayOrderLabel ?? `#${detail.displayOrderNo}`}`;
    setOpenTabs((tabs) =>
      tabs.some((tab) => tab.id === detail.id) ? tabs : [...tabs, { id: detail.id, label }],
    );
    setLastTabId(detail.id);
  }, [detail, shopId]);

  if (!shopId) {
    return (
      <PageScaffold
        eyebrow="Orders"
        title="Orders"
        description="Orders require a single authorized shop."
      >
        <EmptyState
          title="Select a shop to view orders"
          description="Use the Shop selector above to choose an authorized shop. All Shops is not an order-history scope."
        />
      </PageScaffold>
    );
  }

  // Defense in depth: never render or mutate detail returned for another shop.
  const reasons = ordersApi.actionReasonsQuery.data?.reasons ?? [];
  const cancellationReasons = reasons.filter(
    (reason) => reason.active && reason.family === 'CANCELLATION',
  );
  const refundReasons = reasons.filter(
    (reason) => reason.active && reason.family === 'REFUND_RETURN',
  );
  const canCancel = principal.permissions.includes('orders.cancel');
  const canRefund = principal.permissions.includes('orders.refund');
  const actionError =
    readableError(ordersApi.cancelOrder.error) ??
    readableError(ordersApi.refundOrder.error) ??
    readableError(ordersApi.returnOrderItems.error);

  const listContent = (
    <PageScaffold
      title="Orders"
      className="admin-orders-page"
      primaryAction={
        !onlineView ? (
          <label className="admin-field">
            <span>Date range</span>
            <select
              value={period}
              onChange={(event) => setPeriod(event.currentTarget.value as typeof period)}
            >
              <option value="today">Today</option>
              <option value="yesterday">Yesterday</option>
              <option value="custom">Custom date</option>
              <option value="all">All dates</option>
            </select>
          </label>
        ) : undefined
      }
      description={`Search order history for ${shopName}.`}
    >
      <nav aria-label="Orders workspace views" className="admin-orders-context-bar">
        <button
          type="button"
          className="admin-secondary-button"
          aria-current={!onlineView ? 'page' : undefined}
          onClick={() => {
            setRevenueOpen(false);
            navigate('/orders');
          }}
        >
          Order history
        </button>
        <button
          type="button"
          className="admin-secondary-button"
          aria-current={onlineView ? 'page' : undefined}
          onClick={() => {
            setRevenueOpen(false);
            navigate('/orders?view=online-requests');
          }}
        >
          Online orders
        </button>
        {!onlineView &&
        !detailActive &&
        openTabs.length > 0 &&
        lastTabId &&
        previousShopId.current === shopId ? (
          <button
            type="button"
            className="admin-secondary-button admin-orders-reopen"
            aria-label={`Open tabs (${openTabs.length})`}
            onClick={() => selectTab(lastTabId)}
          >
            Tabs ({openTabs.length})
          </button>
        ) : null}
      </nav>
      {onlineView ? (
        <OnlineRequestsPanel
          key={`${shopId}:${initialOnlineStatus}:${onlineDate}`}
          shopId={shopId}
          initialStatus={initialOnlineStatus || 'PENDING'}
          date={/^\d{4}-\d{2}-\d{2}$/.test(onlineDate) ? onlineDate : ''}
        />
      ) : (
        <div className="admin-orders-canonical-view">
          <p className="admin-orders-metric-scope" role="status">
            {metricScope}
          </p>
          <AdminMetricStrip
            label="Orders key metrics"
            className="admin-orders-metrics"
            metrics={[
              {
                id: 'revenue',
                label: 'Net Revenue',
                value:
                  principal.permissions.includes('finance.view') &&
                  verifiedKpis?.netSalesMinor != null
                    ? formatEgp(verifiedKpis.netSalesMinor)
                    : null,
                ...(canViewFinance ? {} : { hint: 'Requires finance access' }),
                onSelect: canViewFinance
                  ? () => {
                      lastOrderButton.current =
                        document.activeElement instanceof HTMLButtonElement
                          ? document.activeElement
                          : null;
                      returnScroll.current = window.scrollY;
                      if (selectedId) navigate('/orders');
                      setAction(null);
                      rememberTab({ id: REVENUE_TAB, label: 'Net revenue' });
                      setRevenueOpen(true);
                    }
                  : undefined,
                selected: revenueOpen,
                disabled: !verifiedKpis || verifiedKpis.netSalesMinor == null,
              },
              {
                id: 'total',
                label: 'Total Orders',
                value: verifiedKpis?.orderCount ?? null,
                onSelect: () => {
                  closePanel();
                  setQuery('');
                  setSource('');
                  setStatus('');
                },
                selected: !query.trim() && !source && !status && !revenueOpen,
              },
              {
                id: 'active',
                label: 'Active Orders',
                value: verifiedKpis?.activeOrderCount ?? null,
                onSelect: () => {
                  closePanel();
                  setQuery('');
                  setSource('');
                  setStatus('ACTIVE');
                  setFiltersOpen(true);
                },
                selected: !query.trim() && !source && status === 'ACTIVE' && !revenueOpen,
              },
            ]}
          />
          <div className="admin-orders-toolbar" data-filters-open={filtersOpen ? 'true' : 'false'}>
            <label className="admin-field admin-orders-search-persistent">
              <span className="admin-visually-hidden">Search</span>
              <Search size={18} aria-hidden="true" />
              <input
                ref={searchInput}
                type="search"
                value={query}
                placeholder="Search orders"
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
            </label>
            <button
              type="button"
              className="admin-secondary-button admin-orders-filter-toggle"
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen(!filtersOpen)}
            >
              <ListFilter size={18} aria-hidden="true" /> Filters
              {status || source ? ` (${Number(Boolean(status)) + Number(Boolean(source))})` : ''}
            </button>
            <label className="admin-field admin-orders-extra-filter">
              <span>Status</span>
              <select
                value={status}
                onChange={(event) => setStatus(event.currentTarget.value as AdminOrderStatus | '')}
              >
                <option value="">All statuses</option>
                <option value="ACTIVE">Active</option>
                <option value="DONE">Completed</option>
                <option value="CANCELLED">Cancelled</option>
                <option value="RETURNED">Returned</option>
              </select>
            </label>
            <label className="admin-field admin-orders-extra-filter">
              <span>Source</span>
              <select
                value={source}
                onChange={(event) => setSource(event.currentTarget.value as AdminOrderSource | '')}
              >
                <option value="">All sources</option>
                <option value="POS">In-store</option>
                <option value="ONLINE">Online</option>
              </select>
            </label>
            {period === 'custom' ? (
              <div className="admin-orders-custom-date">
                <label className="admin-field">
                  <span>From date/time (Cairo)</span>
                  <input
                    type="datetime-local"
                    value={fromInput}
                    onChange={(event) => setFromInput(event.currentTarget.value)}
                  />
                </label>
                <label className="admin-field">
                  <span>To date/time (Cairo)</span>
                  <input
                    type="datetime-local"
                    value={toInput}
                    min={fromInput || undefined}
                    onChange={(event) => setToInput(event.currentTarget.value)}
                  />
                </label>
              </div>
            ) : null}
            {hasActiveFilters ? (
              <button className="admin-secondary-button" type="button" onClick={clearFilters}>
                Clear filters
              </button>
            ) : null}
          </div>
          {timeRange.error ? <p role="alert">{timeRange.error}</p> : null}
          {actionError ? <p role="alert">{actionError}</p> : null}

          <div className="admin-orders-list">
            {ordersApi.searchQuery.isLoading ? <LoadingState title="Loading orders" /> : null}
            {ordersApi.searchQuery.isError ? (
              <ErrorState
                title="Orders could not be loaded"
                action={
                  <button
                    className="admin-secondary-button"
                    type="button"
                    onClick={() => void ordersApi.searchQuery.refetch()}
                  >
                    Retry
                  </button>
                }
              />
            ) : null}
            {rows.length === 0 &&
            !ordersApi.searchQuery.isLoading &&
            !ordersApi.searchQuery.isError &&
            !timeRange.error ? (
              <EmptyState
                title={hasActiveFilters ? 'No orders match these filters' : 'No orders today'}
                description={
                  hasActiveFilters
                    ? `No results in ${shopName}. Clear the filters to return to its complete order history.`
                    : `New orders will appear here. Choose another date to review order history.`
                }
                action={
                  hasActiveFilters ? (
                    <button type="button" className="admin-secondary-button" onClick={clearFilters}>
                      Clear order filters
                    </button>
                  ) : undefined
                }
              />
            ) : null}
            <table className="admin-orders-table" role="table" aria-label="Order history">
              <thead role="rowgroup">
                <tr role="row" className="admin-orders-list__columns">
                  <th scope="col">Order</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Type</th>
                  <th scope="col">Payment</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Status</th>
                  <th scope="col" aria-sort="descending">
                    Date &amp; time
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {rows.map((row) => (
                  <tr
                    className={
                      row.id === selectedId ? 'admin-order-row is-selected' : 'admin-order-row'
                    }
                    key={row.id}
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest('button')) return;
                      event.currentTarget.querySelector<HTMLButtonElement>('button')?.click();
                    }}
                  >
                    <td className="admin-order-row__number">
                      <button
                        type="button"
                        aria-label={`Open order ${row.displayOrderLabel ?? `#${row.displayOrderNo}`}, ${row.customerName ?? 'Walk-in'}`}
                        aria-current={row.id === selectedId ? 'true' : undefined}
                        onClick={(event) => {
                          lastOrderButton.current = event.currentTarget;
                          returnScroll.current = window.scrollY;
                          rememberTab({
                            id: row.id,
                            label: `Order ${row.displayOrderLabel ?? `#${row.displayOrderNo}`}`,
                          });
                          selectTab(row.id);
                          if (window.innerWidth <= 1100)
                            window.scrollTo({ top: 0, behavior: 'instant' });
                        }}
                      >
                        <strong>{row.displayOrderLabel ?? `#${row.displayOrderNo}`}</strong>
                      </button>
                    </td>
                    <td className="admin-order-row__customer">
                      <strong>{row.customerName ?? 'Walk-in'}</strong>
                      {row.normalizedPhone ? <small>{row.normalizedPhone}</small> : null}
                    </td>
                    <td className="admin-order-row__type">
                      {row.orderTypeLabel}
                      <small className="admin-order-row__source">
                        {orderSourceLabel(row.source)}
                      </small>
                    </td>
                    <td className="admin-order-row__payment">
                      {row.deliverySettlementDeferred && row.status === 'ACTIVE'
                        ? 'Awaiting payment'
                        : row.paymentMethodLabels === undefined
                          ? 'Not available'
                          : row.paymentMethodLabels.length
                            ? row.paymentMethodLabels.join(' + ')
                            : 'Not paid'}
                    </td>
                    <td className="admin-order-row__amount">{formatEgp(row.totalMinor)}</td>
                    <td>
                      <span className="admin-order-row__status" data-status={row.status}>
                        {row.status === 'ACTIVE' && row.deliveryState === 'OUT_FOR_DELIVERY'
                          ? 'Out for delivery'
                          : orderStatusLabel(row.status)}
                      </span>
                    </td>
                    <td className="admin-order-row__time">
                      <time dateTime={row.createdAt}>
                        {new Intl.DateTimeFormat('en-EG', {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                          timeZone: 'Africa/Cairo',
                        }).format(new Date(row.createdAt))}
                      </time>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {ordersApi.searchQuery.hasNextPage ? (
              <button
                className="admin-secondary-button"
                type="button"
                disabled={ordersApi.searchQuery.isFetchingNextPage}
                onClick={() => void ordersApi.searchQuery.fetchNextPage()}
              >
                {ordersApi.searchQuery.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </button>
            ) : null}
          </div>
        </div>
      )}
    </PageScaffold>
  );
  if (onlineView) return listContent;
  return (
    <ResponsiveMasterDetail
      className="admin-orders-master-detail"
      listLabel="Orders"
      detailLabel="Order detail"
      detailActive={detailActive}
      anchoredPanel
      onClosePanel={closePanel}
      backHref="/orders"
      tabs={
        previousShopId.current === shopId
          ? openTabs.filter((tab) => tab.id !== REVENUE_TAB || canViewFinance)
          : []
      }
      activeTabId={activeTabId}
      onSelectTab={selectTab}
      onCloseTab={closeTab}
      list={listContent}
      detail={
        revenueOpen && canViewFinance ? (
          <section className="admin-order-detail admin-orders-revenue">
            <header className="admin-order-detail__summary">
              <div>
                <h2>Net revenue details</h2>
                <p>
                  {shopName} · {periodLabel}
                </p>
              </div>
              <strong className="admin-order-detail__total">
                {verifiedKpis?.netSalesMinor == null
                  ? 'Unavailable'
                  : formatEgp(verifiedKpis.netSalesMinor)}
              </strong>
            </header>
            <section className="admin-order-detail__card">
              <h3>Selected period</h3>
              <dl className="admin-order-detail__facts">
                <div>
                  <dt>Paid orders</dt>
                  <dd>{verifiedKpis?.denominatorPaidOrderCount ?? 'Unavailable'}</dd>
                </div>
                <div>
                  <dt>Net revenue</dt>
                  <dd>
                    {verifiedKpis?.netSalesMinor == null
                      ? 'Unavailable'
                      : formatEgp(verifiedKpis.netSalesMinor)}
                  </dd>
                </div>
              </dl>
              <p>
                Full authorized shop total for the selected date and time range, not the filtered
                list.
              </p>
            </section>
          </section>
        ) : ordersApi.detailQuery.isLoading ? (
          <LoadingState title="Loading order detail" />
        ) : ordersApi.detailQuery.isError ? (
          <ErrorState
            title="Order unavailable"
            description={`This order may not exist or may not be accessible in ${shopName}. Return to the current shop's orders.`}
            action={
              <button
                className="admin-secondary-button"
                type="button"
                onClick={() => navigate('/orders')}
              >
                Back to shop orders
              </button>
            }
          />
        ) : detail ? (
          <>
            <OrderDetailPage
              key={detail.id}
              order={detail}
              canCancel={canCancel}
              canRefund={canRefund}
              cancelling={ordersApi.cancelOrder.isPending}
              refunding={ordersApi.refundOrder.isPending}
              returning={ordersApi.returnOrderItems.isPending}
              onCancel={() => setAction('cancel')}
              onRefund={() => setAction('refund')}
              onReturn={() => setAction('return')}
            />
            {action === 'cancel' ? (
              <CancelOrderSheet
                order={detail}
                reasons={cancellationReasons}
                pending={ordersApi.cancelOrder.isPending}
                onCancel={() => setAction(null)}
                onSubmit={(input) =>
                  ordersApi.cancelOrder.mutate(
                    {
                      orderId: detail.id,
                      expectedOperationalRevision: detail.operationalRevision,
                      ...input,
                    },
                    { onSuccess: () => setAction(null) },
                  )
                }
              />
            ) : null}
            {action === 'refund' || action === 'return' ? (
              <RefundReturnPage
                mode={action}
                order={detail}
                reasons={refundReasons}
                refunding={ordersApi.refundOrder.isPending}
                returning={ordersApi.returnOrderItems.isPending}
                onCancel={() => setAction(null)}
                onRefund={(input) =>
                  ordersApi.refundOrder.mutate(
                    { orderId: detail.id, ...input },
                    { onSuccess: () => setAction(null) },
                  )
                }
                onReturn={(input) =>
                  ordersApi.returnOrderItems.mutate(
                    { orderId: detail.id, ...input },
                    { onSuccess: () => setAction(null) },
                  )
                }
              />
            ) : null}
          </>
        ) : (
          <EmptyState
            title="Order unavailable in this shop"
            description={`This order is not available in ${shopName}. Open an order from the current shop's history instead.`}
            action={
              <button
                className="admin-secondary-button"
                type="button"
                onClick={() => navigate('/orders')}
              >
                Back to shop orders
              </button>
            }
          />
        )
      }
    />
  );
}
