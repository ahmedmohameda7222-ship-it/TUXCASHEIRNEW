import type { AdminOrderSource, AdminOrderStatus } from '@tux/admin-contracts';
import { cairoCalendarDayRange, cairoDayAt } from '../../shared/cairoCalendarDay';
import { useEffect, useMemo, useRef, useState } from 'react';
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
  // The route is not shop-qualified. Clear a previous shop's selection and open
  // action when the authorized scope changes, but preserve initial deep links.
  const previousShopId = useRef(shopId);
  useEffect(() => {
    if (previousShopId.current === shopId) return;
    previousShopId.current = shopId;
    setAction(null);
    setPeriod('today');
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
  const rows = useMemo(
    () =>
      timeRange.error === null
        ? (ordersApi.searchQuery.data?.pages.flatMap((page) => page.rows) ?? [])
        : [],
    [ordersApi.searchQuery.data, timeRange.error],
  );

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
  const receivedDetail = ordersApi.detailQuery.data;
  const detail = receivedDetail?.shopId === shopId ? receivedDetail : undefined;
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

  return (
    <PageScaffold
      title="Orders"
      description={`Search order history for ${shopName} and complete authorized order actions.`}
    >
      <nav aria-label="Orders workspace views" className="admin-orders-context-bar">
        <button
          type="button"
          className="admin-secondary-button"
          aria-current={!onlineView ? 'page' : undefined}
          onClick={() => navigate('/orders')}
        >
          Orders
        </button>
        <button
          type="button"
          className="admin-secondary-button"
          aria-current={onlineView ? 'page' : undefined}
          onClick={() => navigate('/orders?view=online-requests')}
        >
          Online requests
        </button>
      </nav>
      {onlineView ? (
        <OnlineRequestsPanel
          key={`${shopId}:${initialOnlineStatus}:${onlineDate}`}
          shopId={shopId}
          initialStatus={initialOnlineStatus || 'PENDING'}
          date={/^\d{4}-\d{2}-\d{2}$/.test(onlineDate) ? onlineDate : ''}
        />
      ) : (
        <div
          className={
            selectedId ? 'admin-orders-canonical-view has-detail' : 'admin-orders-canonical-view'
          }
        >
          <AdminMetricStrip
            label="Orders key metrics"
            className="admin-orders-metrics"
            metrics={[
              {
                id: 'total',
                label: 'Total Orders',
                value: verifiedKpis?.orderCount ?? null,
                hint: ordersApi.kpiQuery.isError ? kpiHint : '',
              },
              {
                id: 'revenue',
                label: 'Total Revenue',
                value:
                  principal.permissions.includes('finance.view') &&
                  verifiedKpis?.netSalesMinor != null
                    ? formatEgp(verifiedKpis.netSalesMinor)
                    : null,
                hint: principal.permissions.includes('finance.view')
                  ? ordersApi.kpiQuery.isError
                    ? kpiHint
                    : ''
                  : 'Requires finance access',
              },
              {
                id: 'active',
                label: 'Active Orders',
                value: verifiedKpis?.activeOrderCount ?? null,
                hint: ordersApi.kpiQuery.isError ? kpiHint : '',
              },
            ]}
          />
          <div className="admin-orders-toolbar">
            <label className="admin-field admin-orders-search-persistent">
              <span>Search</span>
              <input
                type="search"
                value={query}
                placeholder="Order number, customer or phone"
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
            </label>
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
            <label className="admin-field">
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
            <label className="admin-field">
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

          <ResponsiveMasterDetail
            className="admin-orders-master-detail"
            listLabel="Orders"
            detailLabel="Order detail"
            detailActive={selectedId !== null}
            backHref="/orders"
            list={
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
                        <button
                          type="button"
                          className="admin-secondary-button"
                          onClick={clearFilters}
                        >
                          Clear order filters
                        </button>
                      ) : undefined
                    }
                  />
                ) : null}
                <div className="admin-orders-list__columns" aria-hidden="true">
                  <span>Order</span>
                  <span>Customer</span>
                  <span>Type</span>
                  <span>Payment</span>
                  <span>Amount</span>
                  <span>Status</span>
                  <span>Date &amp; time</span>
                </div>
                {rows.map((row) => (
                  <button
                    className={
                      row.id === selectedId ? 'admin-order-row is-selected' : 'admin-order-row'
                    }
                    aria-current={row.id === selectedId ? 'true' : undefined}
                    key={row.id}
                    type="button"
                    onClick={() => {
                      navigate(detailPath('/orders', row.id));
                      setAction(null);
                    }}
                  >
                    <span className="admin-order-row__number">
                      <strong>{row.displayOrderLabel ?? `#${row.displayOrderNo}`}</strong>
                    </span>
                    <span className="admin-order-row__customer">
                      <strong>{row.customerName ?? 'Walk-in'}</strong>
                      {row.normalizedPhone ? <small>{row.normalizedPhone}</small> : null}
                    </span>
                    <span className="admin-order-row__type">
                      {row.orderTypeLabel}
                      <small className="admin-order-row__source">
                        {orderSourceLabel(row.source)}
                      </small>
                    </span>
                    <span className="admin-order-row__payment">
                      {row.paymentMethodLabels === undefined
                        ? 'Not available'
                        : row.paymentMethodLabels.length
                          ? row.paymentMethodLabels.join(' + ')
                          : 'Not paid'}
                    </span>
                    <b className="admin-order-row__amount">{formatEgp(row.totalMinor)}</b>
                    <span className="admin-order-row__status">{orderStatusLabel(row.status)}</span>
                    <time className="admin-order-row__time" dateTime={row.createdAt}>
                      {new Intl.DateTimeFormat('en-EG', {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                        timeZone: 'Africa/Cairo',
                      }).format(new Date(row.createdAt))}
                    </time>
                  </button>
                ))}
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
            }
            detail={
              ordersApi.detailQuery.isLoading ? (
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
                    canReviewApprovals={principal.permissions.includes('approvals.review')}
                    canViewDelivery={principal.permissions.includes('delivery.view')}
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
            emptyDetail={
              <EmptyState
                title="Select an order"
                description="Review items, payment and order history."
              />
            }
          />
        </div>
      )}
    </PageScaffold>
  );
}
