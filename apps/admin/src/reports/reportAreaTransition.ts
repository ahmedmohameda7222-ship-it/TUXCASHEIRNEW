import type { AdminReportArea } from '@tux/admin-contracts';
import type { ReportFilters } from './useReports';

export function supportsOrderSource(area: AdminReportArea): boolean {
  return [
    'sales',
    'payments',
    'products',
    'customers',
    'delivery',
    'tax',
    'refunds',
    'shop-comparison',
    'loyalty',
    'promotions',
  ].includes(area);
}

/** A report-area change invalidates area-specific filters and the old page offset. */
export function chooseReportArea(filters: ReportFilters, area: AdminReportArea): ReportFilters {
  if (area === filters.area) return filters;
  return {
    ...filters,
    area,
    source: null,
    context: {},
    offset: 0,
  };
}
