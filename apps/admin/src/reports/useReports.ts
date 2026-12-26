import type { AdminReportArea, ReportDrilldown } from '@tux/admin-contracts';
import { useQuery } from '@tanstack/react-query';

import { useAdminSession } from '../auth/useAdminSession';
import { adminFetch } from '../lib/adminApi';
import { validReportDateRange } from './reportDateRange';

export type ReportFact = {
  readonly id: string;
  readonly shopId: string;
  readonly sourceKind: string;
  readonly occurredAt: string;
  readonly label: string;
  readonly amountMinor: number | null;
  readonly quantity: number;
  readonly orderSource: 'POS' | 'ONLINE' | null;
  readonly costMissing: boolean;
  readonly drilldown: ReportDrilldown | null;
};
export type ReportSummary = {
  readonly eventCount: number;
  readonly orderCount: number;
  readonly totalAmountMinor: number | null;
  readonly totalQuantity: number;
  readonly incompleteCostEvents: number;
  readonly coverageNote: string | null;
};
export type ReportResponse = {
  readonly ok: true;
  readonly area: AdminReportArea;
  readonly summary: ReportSummary;
  readonly rows: readonly ReportFact[];
  readonly nextOffset: number | null;
  readonly comparison?: {
    readonly periodStart: string;
    readonly periodEnd: string;
    readonly summary: ReportSummary;
  };
};
export type SavedReportViewRow = {
  readonly id: string;
  readonly name: string;
  readonly shopId: string | null;
  readonly reportArea: AdminReportArea;
  readonly filters: Readonly<Record<string, unknown>>;
  readonly layout: Readonly<Record<string, unknown>>;
  readonly version: number;
};
export type ReportTargetRow = {
  readonly id: string;
  readonly shopId: string;
  readonly metric: 'NET_SALES' | 'ORDER_COUNT' | 'FOOD_COST_PERCENT' | 'WASTE';
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly targetValue: number;
  readonly version: number;
};
export type ReportConfigResponse = {
  readonly savedViews: readonly SavedReportViewRow[];
  readonly targets: readonly ReportTargetRow[];
};
export type ReportContext = {
  readonly orderTypeId?: string;
  readonly paymentMethodId?: string;
  readonly workerId?: string;
  readonly employeeId?: string;
  readonly customerId?: string;
  readonly productId?: string;
  readonly categoryId?: string;
  readonly promotionId?: string;
  readonly supplierId?: string;
  readonly deliveryZoneId?: string;
  readonly status?: string;
};
export type ReportFilters = {
  readonly area: AdminReportArea;
  readonly fromDate: string;
  readonly toDate: string;
  readonly source: 'POS' | 'ONLINE' | null;
  readonly shopIds: readonly string[];
  readonly comparePrevious: boolean;
  readonly comparisonRange?: 'previous' | 'week' | 'month' | 'year';
  readonly context?: ReportContext;
  readonly offset: number;
};
export const REPORT_CONFIG_STALE_TIME_MS = 5 * 60_000;
export const REPORT_FILTER_OPTIONS_STALE_TIME_MS = 15 * 60_000;

export function useReports(
  shopId: string | undefined,
  filters: ReportFilters,
  filterOptionsEnabled: boolean,
  configEnabled = true,
) {
  const session = useAdminSession();
  const namespace =
    session.state.status === 'authenticated'
      ? `${session.state.session.principal.businessId}:${session.state.session.principal.employeeId}`
      : 'unauthenticated';
  const reportQuery = useQuery({
    queryKey: ['admin', 'reports', namespace, 'report', shopId, filters],
    enabled:
      Boolean(shopId && filters.shopIds.length > 0) &&
      validReportDateRange(filters.fromDate, filters.toDate),
    queryFn: () => {
      const params = new URLSearchParams({
        shopId: shopId!,
        area: filters.area,
        from: filters.fromDate,
        to: filters.toDate,
        pageSize: '50',
        offset: String(filters.offset),
      });
      if (filters.source) params.set('source', filters.source);
      if (filters.comparePrevious) params.set('compare', filters.comparisonRange ?? 'previous');
      for (const [key, value] of Object.entries(filters.context ?? {})) {
        if (value) params.set(key, value);
      }
      for (const selected of filters.shopIds) params.append('reportShopId', selected);
      return adminFetch<ReportResponse>(`/api/admin/reports?${params}`);
    },
  });
  const configQuery = useQuery({
    queryKey: ['admin', 'reports', namespace, 'config', shopId],
    staleTime: REPORT_CONFIG_STALE_TIME_MS,
    enabled: Boolean(shopId && configEnabled),
    queryFn: () =>
      adminFetch<ReportConfigResponse>(
        `/api/admin/reports?view=configuration&shopId=${encodeURIComponent(shopId!)}`,
      ),
  });
  const optionsQuery = useQuery({
    queryKey: ['admin', 'reports', namespace, 'filter-options', shopId],
    staleTime: REPORT_FILTER_OPTIONS_STALE_TIME_MS,
    enabled: Boolean(shopId && filterOptionsEnabled),
    queryFn: () =>
      adminFetch<{
        options: Readonly<Record<string, readonly { id: string; label: string }[]>>;
      }>(`/api/admin/reports?view=filter-options&shopId=${encodeURIComponent(shopId!)}`),
  });
  return { reportQuery, configQuery, optionsQuery };
}
