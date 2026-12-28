import './finance.css';
import type {
  DailyCloseResponse,
  DailyCloseOrdersResponse,
  DailyCloseDay,
  DailyCloseVariance,
} from '@tux/admin-contracts';
import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { ArrowDownRight, ArrowUpRight, ChevronRight, Minus } from 'lucide-react';
import { PageScaffold } from '../components/layout/PageScaffold';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import { AdminMetricStrip } from '../components/layout/AdminMetricStrip';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { useShopScope } from '../shops/ShopScopeProvider';
import { adminFetch } from '../lib/adminApi';
import { FinanceSectionNav } from './FinanceSectionNav';
import { formatEgp } from './money';
import { cairoToday, rangeForPeriod, type FinanceRange } from './financeDates';

type VarianceMetric = 'signedMinor' | 'shortfallMinor' | 'surplusMinor';

function signedVariance(variance: DailyCloseVariance | undefined, metric: VarianceMetric) {
  if (!variance) return undefined;
  if (variance.count === 0) return null;
  // The SQL contract stores shortfall as an unsigned magnitude.
  return metric === 'shortfallMinor' ? -variance[metric] : variance[metric];
}
function signedMoney(value: number) {
  return value > 0 ? formatEgp(value).replace('EGP ', 'EGP +') : formatEgp(value);
}
export function varianceValue(variance: DailyCloseVariance | undefined, metric: VarianceMetric) {
  const value = signedVariance(variance, metric);
  return value === undefined ? null : value === null ? 'Not counted' : signedMoney(value);
}

function VarianceAmount({ value }: { value: number | null | undefined }) {
  const tone =
    value == null ? 'pending' : value < 0 ? 'negative' : value > 0 ? 'positive' : 'neutral';
  const Icon = tone === 'negative' ? ArrowDownRight : tone === 'positive' ? ArrowUpRight : Minus;
  return (
    <span className="tux-finance-variance" data-variance={tone}>
      {value == null ? null : <Icon size="0.9em" strokeWidth={2} aria-hidden="true" />}
      {value === undefined ? 'Unavailable' : value === null ? 'Not counted' : signedMoney(value)}
    </span>
  );
}
function metricVariance(variance: DailyCloseVariance | undefined, metric: VarianceMetric) {
  return variance === undefined ? null : (
    <VarianceAmount value={signedVariance(variance, metric)} />
  );
}
const money = (value: number | null) => (value === null ? 'Not counted' : formatEgp(value));
const dateLabel = (date: string) =>
  new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(date + 'T00:00:00Z'));

export function DailyCashFacts({ day }: { day: DailyCloseDay }) {
  const closed = day.businessDayStatus === 'CLOSED';
  return (
    <>
      <dl className="tux-finance-cash-detail">
        <div>
          <dt>Expected cash at close</dt>
          <dd>{money(day.cashExpectedMinor)}</dd>
        </div>
        <div>
          <dt>Counted cash</dt>
          <dd>{money(closed ? day.cashActualMinor : null)}</dd>
        </div>
        <div>
          <dt>Cash variance</dt>
          <dd>
            <VarianceAmount value={closed ? day.cashVarianceMinor : null} />
          </dd>
        </div>
      </dl>
      {closed && day.reconciliation ? (
        <section className="tux-finance-flow">
          <h2>Recorded close</h2>
          {day.reconciliation.lines.map((line) => (
            <div key={line.paymentMethodId} className="tux-finance-cash-detail">
              <strong>{line.label}</strong>
              <div>
                <span>Expected</span>
                <strong>{formatEgp(line.expectedMinor)}</strong>
              </div>
              <div>
                <span>Counted</span>
                <strong>{formatEgp(line.actualMinor)}</strong>
              </div>
              <div>
                <span>Variance</span>
                <strong>
                  <VarianceAmount value={line.varianceMinor} />
                </strong>
              </div>
              {line.reason ? <small>{line.reason}</small> : null}
            </div>
          ))}
        </section>
      ) : null}
    </>
  );
}

const adjustmentDate = (value: string) =>
  new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Cairo',
  }).format(new Date(value));

function LateOfflineAdjustments({ day, onRetry }: { day: DailyCloseDay; onRetry(): void }) {
  if (day.businessDayStatus !== 'CLOSED') return null;
  const state = day.lateOfflineAdjustments;
  return (
    <section
      className="tux-finance-flow tux-finance-late-adjustments"
      aria-labelledby="late-offline-adjustments-heading"
    >
      <h2 id="late-offline-adjustments-heading">Late offline adjustments</h2>
      {!state || state.status === 'unavailable' ? (
        <>
          <p className="tux-finance-empty-row" role="status">
            Adjustment details unavailable. This does not mean no adjustments were recorded.
          </p>
          <button type="button" className="admin-secondary-button" onClick={onRetry}>
            Retry adjustment details
          </button>
        </>
      ) : state.status === 'restricted' ? (
        <p className="tux-finance-empty-row">
          Adjustment details are available to business owners only.
        </p>
      ) : state.adjustments.length === 0 ? (
        <p className="tux-finance-empty-row">No late offline adjustments recorded.</p>
      ) : (
        <>
          <dl className="tux-finance-cash-detail">
            <div>
              <dt>Recognized late payments (all methods)</dt>
              <dd>{formatEgp(state.totalMinor)}</dd>
            </div>
          </dl>
          <p className="tux-finance-adjustment-note">
            These payments were recorded after the original close and are already reflected in
            current sales totals. The recorded expected, counted and variance amounts remain
            unchanged.
          </p>
          <ul className="tux-finance-order-list tux-finance-adjustment-list">
            {state.adjustments.map((adjustment) => (
              <li key={adjustment.conflictId}>
                <Link href={'/orders/' + encodeURIComponent(adjustment.orderId)}>
                  <span>
                    <strong>
                      {adjustment.orderNo != null
                        ? `Original order #${adjustment.orderNo}`
                        : 'Original order'}
                    </strong>
                    <small>Recorded {adjustmentDate(adjustment.recordedAt)} · Cairo</small>
                    <small>
                      Recorded by{' '}
                      {adjustment.ownerDisplayName || `Owner ${adjustment.ownerEmployeeId}`}
                    </small>
                  </span>
                  <strong>{formatEgp(adjustment.totalMinor)}</strong>
                  <ChevronRight size={16} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export function FinanceReconciliationPage() {
  const { scope, principal } = useShopScope(),
    shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const [, navigate] = useLocation();
  const search = new URLSearchParams(useSearch());
  const dayId = search.get('businessDayId'),
    methodId = search.get('paymentMethodId');
  const linkedDate = search.get('date');
  const validLinkedDate =
    linkedDate &&
    /^\d{4}-\d{2}-\d{2}$/.test(linkedDate) &&
    !Number.isNaN(Date.parse(linkedDate + 'T00:00:00Z')) &&
    new Date(linkedDate + 'T00:00:00Z').toISOString().slice(0, 10) === linkedDate
      ? linkedDate
      : null;
  const [period, setPeriod] = useState<FinanceRange>(validLinkedDate ? 'day' : 'month'),
    [date, setDate] = useState(validLinkedDate ?? cairoToday()),
    [offset, setOffset] = useState(0);
  const listScroll = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!window.matchMedia('(max-width: 1100px)').matches) return;
    if (dayId) window.scrollTo({ top: 0, behavior: 'instant' });
    else if (listScroll.current !== null) {
      const top = listScroll.current;
      listScroll.current = null;
      window.scrollTo({ top, behavior: 'instant' });
    }
  }, [dayId]);
  const range = rangeForPeriod(period, period === 'lifetime' ? cairoToday() : date);
  const base = '/finance/reconciliation';
  const query = useQuery({
    queryKey: ['admin', 'finance', shopId, 'daily-close', principal.employeeId, range],
    enabled: !!shopId,
    refetchInterval: 30000,
    refetchIntervalInBackground: false,
    queryFn: () =>
      adminFetch<DailyCloseResponse>(
        '/api/admin/finance?' +
          new URLSearchParams({ shopId: shopId!, view: 'daily-close', ...range }),
      ),
  });
  const day = query.data?.days.find((day) => day.businessDayId === dayId);
  const method = day?.paymentMethods.find((m) => m.id === methodId);
  const orders = useQuery({
    queryKey: [
      'admin',
      'finance',
      shopId,
      'daily-close-orders',
      principal.employeeId,
      dayId,
      methodId,
      offset,
    ],
    enabled: !!shopId && !!dayId,
    refetchInterval: 30000,
    refetchIntervalInBackground: false,
    queryFn: () =>
      adminFetch<DailyCloseOrdersResponse>(
        '/api/admin/finance?' +
          new URLSearchParams({
            shopId: shopId!,
            view: 'daily-close-orders',
            businessDayId: dayId!,
            ...(methodId ? { paymentMethodId: methodId } : {}),
            offset: String(offset),
          }),
      ),
  });
  function open(id: string, method?: string) {
    if (!dayId && window.matchMedia('(max-width: 1100px)').matches)
      listScroll.current = window.scrollY;
    setOffset(0);
    navigate(
      base +
        '?' +
        new URLSearchParams({ businessDayId: id, ...(method ? { paymentMethodId: method } : {}) }),
    );
  }
  function dayCard(day: DailyCloseDay) {
    const adjustmentState = day.lateOfflineAdjustments;
    const showAdjustment =
      day.businessDayStatus === 'CLOSED' &&
      (adjustmentState?.status !== 'available' || adjustmentState.adjustments.length > 0);
    return (
      <article key={day.businessDayId} className="tux-finance-day">
        <button className="tux-finance-day-heading" onClick={() => open(day.businessDayId)}>
          <span>
            <strong>{dateLabel(day.localDate)}</strong>
            <small>
              {day.orderCount} orders
              {day.orderCount !== day.paidOrderCount ? ' · ' + day.paidOrderCount + ' paid' : ''}
            </small>
          </span>
          <span className="tux-finance-status" data-status={day.businessDayStatus}>
            {day.businessDayStatus === 'OPEN' ? 'Open' : 'Closed'}
          </span>
          <span className="tux-finance-day-total">
            <small>{day.businessDayStatus === 'CLOSED' ? 'Current net sales' : 'Net sales'}</small>
            <b>{formatEgp(day.netSalesMinor)}</b>
          </span>
          <ChevronRight size={18} />
        </button>
        <div className="tux-finance-methods">
          {day.paymentMethods.map((m) => (
            <button
              key={m.id}
              onClick={() => open(day.businessDayId, m.id)}
              className="tux-finance-method"
            >
              <span>
                <strong>{m.label}</strong>
                <small>{m.orderCount} orders</small>
              </span>
              <b>{formatEgp(m.netMinor)}</b>
              <ChevronRight size={16} />
            </button>
          ))}
        </div>
        {showAdjustment ? (
          <button
            className="tux-finance-method tux-finance-adjustment-card"
            type="button"
            onClick={() => open(day.businessDayId)}
          >
            <span>
              <strong>Late offline adjustments</strong>
              {adjustmentState?.status === 'available' ? (
                <small>
                  {adjustmentState.adjustments.length}{' '}
                  {adjustmentState.adjustments.length === 1 ? 'adjustment' : 'adjustments'} ·
                  already included
                </small>
              ) : null}
            </span>
            <b>
              {adjustmentState?.status === 'available'
                ? formatEgp(adjustmentState.totalMinor)
                : adjustmentState?.status === 'restricted'
                  ? 'Owner only'
                  : 'Unavailable'}
            </b>
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        ) : null}
        <div className="tux-finance-cash">
          <span>Cash variance</span>
          <strong>
            <VarianceAmount
              value={day.businessDayStatus === 'CLOSED' ? day.cashVarianceMinor : null}
            />
          </strong>
        </div>
      </article>
    );
  }
  const variance =
    period === 'lifetime' ? query.data?.variance.lifetime : query.data?.variance.selectedRange;
  const cashVariance =
    period === 'lifetime'
      ? query.data?.cashVariance?.lifetime
      : query.data?.cashVariance?.selectedRange;
  return (
    <PageScaffold title="Finance" className="tux-finance-page">
      <FinanceSectionNav active="reconciliation" />
      {!shopId ? (
        <EmptyState title="Restaurant unavailable" />
      ) : (
        <ResponsiveMasterDetail
          className="admin-finance-master-detail"
          listLabel="Daily Close"
          detailLabel="Payment orders"
          detailActive={!!dayId}
          backHref={base}
          list={
            <section className="tux-finance-flow tux-finance-daily-list">
              <div className="tux-finance-list-heading">
                <div className="tux-finance-date-controls">
                  <label>
                    Period
                    <select
                      value={period}
                      onChange={(e) => setPeriod(e.target.value as FinanceRange)}
                    >
                      {(['day', 'week', 'month', 'year', 'lifetime'] as const).map((p) => (
                        <option key={p} value={p}>
                          {p[0]!.toUpperCase() + p.slice(1)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {period !== 'lifetime' ? (
                    <label>
                      Date
                      <input
                        type="date"
                        value={date}
                        onChange={(e) => {
                          if (e.target.value) setDate(e.target.value);
                        }}
                      />
                    </label>
                  ) : null}
                </div>
              </div>
              <section
                className="tux-finance-variance-summary"
                aria-label={
                  period === 'lifetime' ? 'Lifetime variance' : 'Selected period variance'
                }
              >
                <h2>{period === 'lifetime' ? 'Lifetime variance' : 'Selected period variance'}</h2>
                <AdminMetricStrip
                  label="All payment method variances"
                  compact
                  metrics={[
                    {
                      id: 'short',
                      label: 'Shortfall',
                      value: metricVariance(variance, 'shortfallMinor'),
                    },
                    {
                      id: 'surplus',
                      label: 'Surplus',
                      value: metricVariance(variance, 'surplusMinor'),
                    },
                    {
                      id: 'net',
                      label: 'Net variance',
                      value: metricVariance(variance, 'signedMinor'),
                    },
                  ]}
                />
                <div className="tux-finance-cash tux-finance-period-cash">
                  <span>Cash variance only</span>
                  <strong>
                    <VarianceAmount value={signedVariance(cashVariance, 'signedMinor')} />
                  </strong>
                </div>
              </section>
              {period !== 'lifetime' ? (
                <button
                  type="button"
                  className="tux-finance-lifetime"
                  onClick={() => setPeriod('lifetime')}
                >
                  <span>Lifetime variance</span>
                  <strong>
                    {metricVariance(query.data?.variance.lifetime, 'signedMinor') ?? 'Unavailable'}
                  </strong>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              ) : null}
              {query.isLoading ? <LoadingState title="Loading business days" /> : null}
              {query.isError ? (
                <ErrorState
                  title="Daily Close unavailable"
                  action={
                    <button className="admin-secondary-button" onClick={() => void query.refetch()}>
                      Retry
                    </button>
                  }
                />
              ) : null}
              {query.isSuccess && query.data.days.length === 0 ? (
                <EmptyState title="No business days in this period" />
              ) : null}
              {period === 'lifetime' ? <h2>Recent business days · last 31 days</h2> : null}
              {[...(query.data?.days ?? [])]
                .sort(
                  (a, b) =>
                    Number(b.businessDayStatus === 'OPEN') -
                      Number(a.businessDayStatus === 'OPEN') ||
                    b.startedAt.localeCompare(a.startedAt),
                )
                .map(dayCard)}
            </section>
          }
          detail={
            <section className="tux-finance-flow tux-finance-daily-detail">
              <div className="tux-finance-balance">
                <span>{day ? dateLabel(day.localDate) : 'Business day'}</span>
                {day?.businessDayStatus === 'CLOSED' ? (
                  <small>{method ? 'Current payment total' : 'Current net sales'}</small>
                ) : null}
                <strong>
                  {method
                    ? formatEgp(method.netMinor)
                    : day
                      ? formatEgp(day.netSalesMinor)
                      : 'Orders'}
                </strong>
                <small>
                  {method?.label ?? 'All payments'} · {orders.data?.totalCount ?? '—'} orders
                </small>
              </div>
              {day ? (
                <>
                  <DailyCashFacts day={day} />
                  <LateOfflineAdjustments day={day} onRetry={() => void query.refetch()} />
                  <div className="tux-finance-filter">
                    <button
                      className="admin-secondary-button"
                      aria-pressed={!methodId}
                      onClick={() => open(day.businessDayId)}
                    >
                      All payments
                    </button>
                    {day.paymentMethods.map((m) => (
                      <button
                        key={m.id}
                        className="admin-secondary-button"
                        aria-pressed={methodId === m.id}
                        onClick={() => open(day.businessDayId, m.id)}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </>
              ) : null}
              <h2>Orders</h2>
              {orders.isLoading ? <LoadingState title="Loading orders" /> : null}
              {orders.isError ? (
                <ErrorState
                  title="Payment orders unavailable"
                  action={
                    <button
                      className="admin-secondary-button"
                      onClick={() => void orders.refetch()}
                    >
                      Retry
                    </button>
                  }
                />
              ) : null}
              {orders.isSuccess && orders.data.orders.length === 0 ? (
                <EmptyState title="No matching paid orders" />
              ) : null}
              <ul className="tux-finance-order-list">
                {orders.data?.orders.map((order) => (
                  <li key={order.orderId}>
                    <Link href={'/orders/' + encodeURIComponent(order.orderId)}>
                      <span>
                        <strong>Order {order.displayOrderLabel ?? `#${order.orderNo}`}</strong>
                        <small>
                          {new Date(order.createdAt).toLocaleTimeString('en-EG', {
                            timeZone: 'Africa/Cairo',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}{' '}
                          · {order.status.replaceAll('_', ' ')}
                        </small>
                      </span>
                      <span>
                        <strong>{formatEgp(order.netMinor)}</strong>
                        {order.refundMinor !== 0 ? (
                          <small>Refund {formatEgp(order.refundMinor)}</small>
                        ) : null}
                      </span>
                      <ChevronRight size={16} />
                    </Link>
                  </li>
                ))}
              </ul>
              {orders.data && orders.data.totalCount > 100 ? (
                <div className="tux-finance-toolbar">
                  <button
                    className="admin-secondary-button"
                    disabled={offset === 0}
                    onClick={() => setOffset(Math.max(0, offset - 100))}
                  >
                    Previous
                  </button>
                  <button
                    className="admin-secondary-button"
                    disabled={offset + 100 >= orders.data.totalCount}
                    onClick={() => setOffset(offset + 100)}
                  >
                    Next
                  </button>
                </div>
              ) : null}
            </section>
          }
        />
      )}
    </PageScaffold>
  );
}
