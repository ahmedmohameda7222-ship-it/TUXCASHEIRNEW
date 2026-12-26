import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AdminOrderKpisResult } from '@tux/admin-contracts';
import { cairoCalendarDayRange } from '../../shared/cairoCalendarDay';
import { adminFetch } from '../lib/adminApi';
import { formatEgp } from '../finance/money';
import type { ReportFilters } from './useReports';
import { validReportDateRange } from './reportDateRange';

export function OrderReportExtras({
  filters,
  shopId,
  namespace,
  canViewFinance,
}: {
  filters: ReportFilters;
  shopId: string;
  namespace: string;
  canViewFinance: boolean;
}) {
  const [open, setOpen] = useState(false);
  const from = cairoCalendarDayRange(filters.fromDate)?.from;
  const to = cairoCalendarDayRange(filters.toDate)?.to;
  const valid = validReportDateRange(filters.fromDate, filters.toDate) && Boolean(from && to);
  const scoped = filters.shopIds.length === 1 && filters.shopIds[0] === shopId;
  const params = new URLSearchParams({ shopId, view: 'kpis' });
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const kpis = useQuery({
    queryKey: ['admin', 'orders', shopId, 'report-kpis', namespace, from, to],
    enabled: open && valid && scoped && canViewFinance,
    queryFn: () => adminFetch<AdminOrderKpisResult>('/api/admin/orders?' + params.toString()),
  });
  const result = kpis.data?.shopId === shopId ? kpis.data : null;
  const csvParams = new URLSearchParams(params);
  csvParams.set('view', 'export');
  if (filters.source) csvParams.set('source', filters.source);
  return (
    <details
      className="tux-reports-order-extras"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Order figures and CSV export</summary>
      {!valid ? (
        <p>Choose a valid date range.</p>
      ) : !scoped ? (
        <p>Choose one shop to review order figures and export its orders.</p>
      ) : (
        <>
          {canViewFinance ? (
            <dl>
              <dt>Average order value · entire shop</dt>
              <dd>
                {kpis.isLoading
                  ? 'Loading…'
                  : kpis.isError || !result
                    ? 'Unavailable'
                    : result.averageOrderMinor === null
                      ? 'No paid orders'
                      : formatEgp(result.averageOrderMinor)}
              </dd>
              <small>Based on the full selected date range, not the current source filter.</small>
            </dl>
          ) : null}
          <a
            className="admin-secondary-button"
            href={'/api/admin/orders?' + csvParams.toString()}
            download="tux-orders.csv"
          >
            Download orders CSV
          </a>
          <p>Up to 1,000 orders for the chosen shop and selected dates.</p>
        </>
      )}
    </details>
  );
}
