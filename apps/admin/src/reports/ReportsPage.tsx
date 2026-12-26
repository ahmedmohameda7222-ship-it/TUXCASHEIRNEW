import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { ChevronRight } from 'lucide-react';
import type {
  SimpleReportResponse,
  SimpleReportArea,
  SimpleSalesOrders,
} from '@tux/admin-contracts';
import { useAdminSession } from '../auth/useAdminSession';
import { PageScaffold } from '../components/layout/PageScaffold';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import {
  EmptyState,
  ErrorState,
  InlineError,
  LoadingState,
} from '../components/feedback/AdminStates';
import { activeShopIds, useShopScope } from '../shops/ShopScopeProvider';
import { adminFetch } from '../lib/adminApi';
import { formatEgp } from '../finance/money';
import { ReportExportActions } from './ReportExportActions';
import {
  cairoReportToday,
  simpleReportPeriod,
  validReportDateRange,
  type SimpleReportPeriod,
} from './reportDateRange';
import {
  SimpleReportContent,
  ReportItemDetail,
  reportLabels,
  type ReportSelection,
} from './SimpleReportContent';
import './reports.css';

const periods: readonly SimpleReportPeriod[] = ['today', 'week', 'month', 'year', 'custom'];
const areas = Object.keys(reportLabels) as SimpleReportArea[];
export function ReportNavigation({
  area,
  onChange,
  disabledAreas = [],
}: {
  area: SimpleReportArea;
  disabledAreas?: readonly SimpleReportArea[];
  onChange(area: SimpleReportArea): void;
}) {
  return (
    <nav className="tux-report-nav" aria-label="Reports sections">
      {areas.map((value) => (
        <button
          type="button"
          key={value}
          disabled={disabledAreas.includes(value)}
          aria-current={area === value ? 'page' : undefined}
          onClick={() => onChange(value)}
        >
          {reportLabels[value]}
        </button>
      ))}
    </nav>
  );
}
export function ReportPeriodPicker({
  period,
  range,
  onPeriod,
  onRange,
}: {
  period: SimpleReportPeriod;
  range: { fromDate: string; toDate: string };
  onPeriod(period: SimpleReportPeriod): void;
  onRange(range: { fromDate: string; toDate: string }): void;
}) {
  return (
    <section className="tux-report-period" aria-label="Report period">
      <div className="tux-report-presets">
        {periods.map((value) => (
          <button
            type="button"
            aria-pressed={period === value}
            key={value}
            onClick={() => onPeriod(value)}
          >
            {value.charAt(0).toUpperCase() + value.slice(1)}
          </button>
        ))}
      </div>
      {period === 'custom' ? (
        <div className="tux-report-dates">
          <label>
            From
            <input
              type="date"
              value={range.fromDate}
              onChange={(e) => onRange({ ...range, fromDate: e.target.value })}
            />
          </label>
          <label>
            To
            <input
              type="date"
              value={range.toDate}
              onChange={(e) => onRange({ ...range, toDate: e.target.value })}
            />
          </label>
        </div>
      ) : (
        <span className="tux-report-period-label">
          {new Date(range.fromDate + 'T12:00:00Z').toLocaleDateString('en-GB', {
            timeZone: 'Africa/Cairo',
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          })}
          {range.fromDate === range.toDate
            ? ''
            : ' – ' +
              new Date(range.toDate + 'T12:00:00Z').toLocaleDateString('en-GB', {
                timeZone: 'Africa/Cairo',
                day: 'numeric',
                month: 'short',
                year: 'numeric',
              })}
        </span>
      )}
    </section>
  );
}
export function ReportsPage() {
  const session = useAdminSession();
  const { scope, principal } = useShopScope();
  const shopId = scope.kind === 'shop' ? scope.shopId : activeShopIds(principal)[0];
  const disabledAreas = areas.filter((a) =>
    a === 'products'
      ? !principal.permissions.includes('catalog.view')
      : a === 'profit'
        ? !principal.permissions.includes('finance.view')
        : a === 'inventory-consumption'
          ? !(
              principal.permissions.includes('inventory.view') &&
              principal.permissions.includes('purchasing.view')
            )
          : false,
  );
  const canDrillOrders = principal.permissions.includes('orders.view');
  const [area, setArea] = useState<SimpleReportArea>('sales'),
    [period, setPeriod] = useState<SimpleReportPeriod>('today'),
    [range, setRange] = useState(() => simpleReportPeriod('today', cairoReportToday()));
  const [selection, setSelection] = useState<ReportSelection | null>(null),
    [category, setCategory] = useState('__all__'),
    [offset, setOffset] = useState(0);
  const valid = validReportDateRange(range.fromDate, range.toDate);
  const namespace = `${principal.businessId}:${principal.employeeId}`;
  const auth = session.state.status === 'authenticated';
  const query = useQuery({
    queryKey: ['admin', 'reports', namespace, 'simple', shopId, area, range],
    enabled: !!shopId && valid && auth,
    refetchInterval: period === 'today' ? 30000 : false,
    refetchIntervalInBackground: false,
    queryFn: async () => {
      const data = await adminFetch<SimpleReportResponse>(
        '/api/admin/reports?' +
          new URLSearchParams({
            view: 'simple',
            shopId: shopId!,
            area,
            from: range.fromDate,
            to: range.toDate,
          }),
      );
      if (
        data.ok !== true ||
        data.area !== area ||
        data.shopId !== shopId ||
        data.fromDate !== range.fromDate ||
        data.toDate !== range.toDate
      )
        throw new Error('Report scope mismatch.');
      return data;
    },
  });
  const salesSelection = selection?.type === 'sales' ? selection : null;
  const orders = useQuery({
    queryKey: [
      'admin',
      'reports',
      namespace,
      'simple-orders',
      shopId,
      range,
      salesSelection,
      offset,
    ],
    enabled: !!shopId && valid && auth && canDrillOrders && area === 'sales' && !!salesSelection,
    queryFn: () =>
      adminFetch<SimpleSalesOrders>(
        '/api/admin/reports?' +
          new URLSearchParams({
            view: 'simple-orders',
            shopId: shopId!,
            area: 'sales',
            from: range.fromDate,
            to: range.toDate,
            groupType: salesSelection!.groupType,
            ...(salesSelection!.groupKey ? { groupKey: salesSelection!.groupKey } : {}),
            offset: String(offset),
          }),
      ),
  });
  function close() {
    setSelection(null);
    setOffset(0);
  }
  function changeArea(value: SimpleReportArea) {
    close();
    setCategory('__all__');
    setArea(value);
  }
  function changePeriod(value: SimpleReportPeriod) {
    close();
    setCategory('__all__');
    setPeriod(value);
    if (value !== 'custom') setRange(simpleReportPeriod(value));
  }
  function changeRange(value: typeof range) {
    close();
    setCategory('__all__');
    setRange(value);
  }
  function select(value: ReportSelection) {
    setOffset(0);
    setSelection(value);
  }
  return (
    <PageScaffold
      title="Reports"
      className="tux-simple-reports"
      primaryAction={
        shopId ? (
          <ReportExportActions
            filters={{
              area,
              ...range,
              ...(area === 'products' && category !== '__all__'
                ? { category: category === '__none__' ? null : category }
                : {}),
            }}
            shopId={shopId}
            csrfToken={
              session.state.status === 'authenticated' ? session.state.session.csrfToken : null
            }
            disabled={!query.isSuccess || query.isError}
          />
        ) : undefined
      }
    >
      <ReportNavigation area={area} onChange={changeArea} disabledAreas={disabledAreas} />
      <ReportPeriodPicker
        period={period}
        range={range}
        onPeriod={changePeriod}
        onRange={changeRange}
      />
      {!valid ? (
        <InlineError>
          Choose a valid date range in ascending order, no longer than 730 days.
        </InlineError>
      ) : null}
      {!shopId ? (
        <EmptyState title="No authorized shop available" />
      ) : (
        <ResponsiveMasterDetail
          className="admin-reports-master-detail"
          listLabel="Reports"
          detailLabel="Report detail"
          detailActive={!!selection}
          backHref="/reports"
          onClosePanel={close}
          list={
            <div className="tux-report-flow">
              {query.isLoading ? <LoadingState title="Loading report" /> : null}
              {query.isError ? (
                <ErrorState
                  title="Report unavailable"
                  action={
                    <button className="admin-secondary-button" onClick={() => void query.refetch()}>
                      Retry
                    </button>
                  }
                />
              ) : null}
              {query.isSuccess ? (
                <SimpleReportContent
                  data={query.data}
                  category={category}
                  onCategory={setCategory}
                  onSelect={select}
                  canDrillOrders={canDrillOrders}
                />
              ) : null}
            </div>
          }
          detail={
            salesSelection ? (
              <section className="tux-report-detail">
                <h2>{salesSelection.label}</h2>
                <p className="tux-report-muted">
                  {orders.isSuccess
                    ? `${orders.data.totalCount} orders with payment or refund activity`
                    : 'Payment and refund activity'}
                </p>
                {orders.isLoading ? <LoadingState title="Loading orders" /> : null}
                {orders.isError ? (
                  <ErrorState
                    title="Order drill-down unavailable"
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
                  <EmptyState title="No payment or refund activity" />
                ) : null}
                <ul className="tux-report-order-list">
                  {orders.data?.orders.map((row) => (
                    <li key={row.orderId}>
                      <Link href={'/orders/' + encodeURIComponent(row.orderId)}>
                        <span>
                          <strong>Order #{row.orderNo}</strong>
                          <small>
                            {new Date(row.occurredAt).toLocaleString('en-EG', {
                              timeZone: 'Africa/Cairo',
                            })}{' '}
                            · {row.status.replaceAll('_', ' ')}
                          </small>
                        </span>
                        <b>{formatEgp(row.netMinor)}</b>
                        <ChevronRight size={17} aria-hidden="true" />
                      </Link>
                    </li>
                  ))}
                </ul>
                {orders.data && orders.data.totalCount > orders.data.orders.length ? (
                  <div className="tux-report-pagination">
                    <small>
                      {offset + 1}–{offset + orders.data.orders.length} of {orders.data.totalCount}
                    </small>
                    <button
                      className="admin-secondary-button"
                      disabled={offset === 0}
                      onClick={() => setOffset(Math.max(0, offset - 50))}
                    >
                      Previous
                    </button>
                    <button
                      className="admin-secondary-button"
                      disabled={offset + orders.data.orders.length >= orders.data.totalCount}
                      onClick={() => setOffset(offset + orders.data.orders.length)}
                    >
                      Next
                    </button>
                  </div>
                ) : null}
              </section>
            ) : selection && selection.type !== 'sales' ? (
              <ReportItemDetail selection={selection} />
            ) : null
          }
        />
      )}
    </PageScaffold>
  );
}
