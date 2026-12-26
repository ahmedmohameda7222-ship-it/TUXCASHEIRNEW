import type { AdminReportArea } from '@tux/admin-contracts';
import { useEffect, useRef, useState } from 'react';

import { ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { VarianceReport } from '../inventory/VarianceReport';
import { useInventory } from '../inventory/useInventory';
import '../inventory/inventory.css';
import { useAdminSession } from '../auth/useAdminSession';
import { PageScaffold } from '../components/layout/PageScaffold';
import { TargetsPanel } from '../dashboard/TargetsPanel';
import { OwnerSummaryCard } from '../dashboard/OwnerSummaryCard';
import { activeShopIds, useShopScope } from '../shops/ShopScopeProvider';

import { REPORT_LABELS, ReportFilters } from './ReportFilters';
import { ReportExportActions } from './ReportExportActions';
import { OrderReportExtras } from './OrderReportExtras';
import { cairoReportToday, reportDatePreset, validReportDateRange } from './reportDateRange';
import { supportsOrderSource } from './reportAreaTransition';
import { scopeReportFilters } from './reportScope';
import { ReportView } from './ReportView';
import { SavedViews } from './SavedViews';
import {
  useReports,
  type ReportFilters as ReportFilterState,
  type SavedReportViewRow,
} from './useReports';
import './reports.css';

export function ReportsPage() {
  const session = useAdminSession();
  const { scope, principal } = useShopScope();
  const activeIds = activeShopIds(principal);
  const shopId = scope.kind === 'shop' ? scope.shopId : activeIds[0];
  const [filters, setFilters] = useState<ReportFilterState>(() => ({
    area: 'sales',
    ...reportDatePreset(cairoReportToday(), 7),
    source: null,
    shopIds: scope.kind === 'all-shops' ? activeIds : shopId ? [shopId] : [],
    comparePrevious: false,
    comparisonRange: 'previous',
    context: {},
    offset: 0,
  }));
  const [filterOptionsExpanded, setFilterOptionsExpanded] = useState(false);
  const [showVariance, setShowVariance] = useState(false);
  const [saveOpenRequest, setSaveOpenRequest] = useState(0);
  const [targetOpenRequest, setTargetOpenRequest] = useState(0);
  const scopeKey = scope.kind === 'shop' ? `shop:${scope.shopId}` : 'all-shops';
  const previousScopeKey = useRef(scopeKey);
  const scopeChanged = previousScopeKey.current !== scopeKey;
  const scopedFilters = scopeReportFilters(
    filters,
    scope.kind === 'shop' ? { kind: 'shop', shopId: scope.shopId } : { kind: 'all-shops' },
    activeIds,
    scopeChanged,
    principal.role === 'OWNER',
  );
  useEffect(() => {
    if (!scopeChanged) return;
    previousScopeKey.current = scopeKey;
    setFilters(scopedFilters);
  }, [scopeChanged, scopeKey, scopedFilters]);
  const hasContextFilters = Object.values(scopedFilters.context ?? {}).some(Boolean);
  const reports = useReports(shopId, scopedFilters, filterOptionsExpanded || hasContextFilters);
  const canViewVariance =
    scope.kind === 'shop' &&
    principal.permissions.includes('inventory.view') &&
    principal.permissions.includes('finance.view');
  const variance = useInventory(shopId, null, {
    directory: false,
    stocktake: false,
    intelligence:
      canViewVariance && showVariance && scopedFilters.area === 'inventory-consumption'
        ? 'variance'
        : false,
  });
  const config = reports.configQuery.data;

  if (!shopId)
    return (
      <PageScaffold
        eyebrow="Business intelligence"
        title="Reports"
        description="No authorized shop is available to view reports."
      />
    );

  function applySavedView(view: SavedReportViewRow) {
    const source = view.filters['source'];
    const rawShopIds = view.filters['shopIds'];
    const savedShops = Array.isArray(rawShopIds)
      ? rawShopIds.filter((id): id is string => typeof id === 'string' && activeIds.includes(id))
      : [shopId!];
    const area = view.reportArea;
    if (!(area in REPORT_LABELS)) return;
    const fromDate = view.filters['fromDate'];
    const toDate = view.filters['toDate'];
    const iso = /^\d{4}-\d{2}-\d{2}$/;
    setFilters({
      area: area as AdminReportArea,
      fromDate: typeof fromDate === 'string' && iso.test(fromDate) ? fromDate : cairoReportToday(),
      toDate: typeof toDate === 'string' && iso.test(toDate) ? toDate : cairoReportToday(),
      source:
        supportsOrderSource(area) && (source === 'POS' || source === 'ONLINE') ? source : null,
      shopIds: savedShops.length > 0 ? savedShops : [shopId!],
      comparePrevious: view.filters['comparePrevious'] === true,
      comparisonRange:
        view.filters['comparisonRange'] === 'week' ||
        view.filters['comparisonRange'] === 'month' ||
        view.filters['comparisonRange'] === 'year'
          ? view.filters['comparisonRange']
          : 'previous',
      context: Object.fromEntries(
        Object.entries(
          view.filters['context'] &&
            typeof view.filters['context'] === 'object' &&
            !Array.isArray(view.filters['context'])
            ? (view.filters['context'] as Record<string, unknown>)
            : {},
        ).filter(
          (entry): entry is [string, string] =>
            typeof entry[1] === 'string' && /^(?:[0-9a-f-]{36}|[A-Z_]{2,40})$/i.test(entry[1]),
        ),
      ),
      offset: 0,
    });
  }

  return (
    <PageScaffold
      eyebrow="Business intelligence"
      title="Reports"
      description="See what's changing, understand why, and open the original source records."
      primaryAction={
        <div className="tux-reports-header-actions">
          <button
            className="admin-secondary-button"
            type="button"
            disabled={!config}
            onClick={() => document.getElementById('tux-reports-saved-views')?.scrollIntoView()}
          >
            Saved views
          </button>
          <button
            className="admin-primary-button"
            type="button"
            aria-label="Save this report view"
            disabled={!config}
            onClick={() => setSaveOpenRequest((value) => value + 1)}
          >
            Save report
          </button>
        </div>
      }
    >
      <ReportFilters
        value={scopedFilters}
        onChange={setFilters}
        canCompareShops={principal.role === 'OWNER' && activeIds.length > 1}
        allShopIds={activeIds}
        shopNames={Object.fromEntries(
          (principal.shopSummaries ?? []).map((shop) => [shop.id, shop.name]),
        )}
        options={reports.optionsQuery.data?.options ?? {}}
        onExpand={() => setFilterOptionsExpanded(true)}
      />
      {!validReportDateRange(scopedFilters.fromDate, scopedFilters.toDate) ? (
        <p className="admin-inline-error" role="alert">
          Select a valid From/To date range in ascending order, no longer than 730 days.
        </p>
      ) : null}
      <ReportView
        shopNames={Object.fromEntries(
          (principal.shopSummaries ?? []).map((shop) => [shop.id, shop.name]),
        )}
        exportActions={
          <div className="tux-reports-report-actions">
            {principal.permissions.includes('finance.view') ? (
              <button
                type="button"
                className="admin-secondary-button"
                onClick={() =>
                  document.getElementById('tux-reports-owner-summary')?.scrollIntoView()
                }
              >
                Owner summary
              </button>
            ) : null}
            {config && principal.permissions.includes('settings.manage') ? (
              <button
                type="button"
                className="admin-secondary-button"
                onClick={() => setTargetOpenRequest((value) => value + 1)}
              >
                Set target
              </button>
            ) : null}
            <ReportExportActions
              filters={scopedFilters}
              shopId={shopId}
              csrfToken={
                session.state.status === 'authenticated' ? session.state.session.csrfToken : null
              }
            />
          </div>
        }
        data={reports.reportQuery.data}
        filters={scopedFilters}
        loading={reports.reportQuery.isLoading}
        error={reports.reportQuery.isError}
        retry={() => void reports.reportQuery.refetch()}
        onOffset={(offset) => setFilters((previous) => ({ ...previous, offset }))}
      />
      {scopedFilters.area === 'inventory-consumption' && canViewVariance ? (
        showVariance ? (
          variance.intelligenceQuery.isLoading ? (
            <LoadingState title="Loading inventory variance" />
          ) : variance.intelligenceQuery.isError || !variance.intelligenceQuery.data ? (
            <ErrorState
              title="Inventory variance unavailable"
              action={
                <button
                  type="button"
                  className="admin-secondary-button"
                  onClick={() => void variance.intelligenceQuery.refetch()}
                >
                  Retry
                </button>
              }
            />
          ) : (
            <VarianceReport
              periodLabel={variance.intelligenceQuery.data.periodLabel}
              variances={variance.intelligenceQuery.data.variances}
              marginAlerts={variance.intelligenceQuery.data.marginAlerts}
              onBack={() => setShowVariance(false)}
            />
          )
        ) : (
          <button
            type="button"
            className="admin-secondary-button"
            onClick={() => setShowVariance(true)}
          >
            Inventory variance &amp; margins
          </button>
        )
      ) : null}
      {scopedFilters.area === 'sales' && principal.permissions.includes('orders.view') ? (
        <OrderReportExtras
          filters={scopedFilters}
          shopId={shopId}
          namespace={`${principal.businessId}:${principal.employeeId}`}
          canViewFinance={principal.permissions.includes('finance.view')}
        />
      ) : null}
      {reports.configQuery.isLoading ? (
        <LoadingState title="Loading saved report settings" />
      ) : null}
      {reports.configQuery.isError ? (
        <ErrorState
          title="Saved report settings unavailable"
          action={
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => void reports.configQuery.refetch()}
            >
              Retry
            </button>
          }
        />
      ) : null}
      {config ? (
        <TargetsPanel
          targets={config.targets}
          filters={scopedFilters}
          summary={reports.reportQuery.data?.summary}
        />
      ) : null}
      {principal.permissions.includes('finance.view') ? (
        <div id="tux-reports-owner-summary">
          <OwnerSummaryCard shopId={shopId} />
        </div>
      ) : null}
      {config ? (
        <SavedViews
          shopId={shopId}
          saveOpenRequest={saveOpenRequest}
          targetOpenRequest={targetOpenRequest}
          views={config.savedViews}
          targets={config.targets}
          filters={scopedFilters}
          canSetTargets={principal.permissions.includes('settings.manage')}
          pending={reports.command.isPending}
          error={reports.command.error}
          onCommand={async (draft) => {
            await reports.command.mutateAsync(draft);
          }}
          onApply={applySavedView}
        />
      ) : null}
    </PageScaffold>
  );
}
