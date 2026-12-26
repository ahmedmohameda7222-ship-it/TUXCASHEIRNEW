import type { AdminStocktakeDraftSession, AdminStocktakeSnapshot } from '@tux/admin-contracts';
import { useEffect, useMemo, useState } from 'react';
import { useLocation, useSearch } from 'wouter';

import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { AdminMetricStrip } from '../components/layout/AdminMetricStrip';
import { PageScaffold } from '../components/layout/PageScaffold';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import { detailIdFromPath, detailPath } from '../components/layout/detailRoute';
import { AdminApiError } from '../lib/adminApi';
import { useShopScope } from '../shops/ShopScopeProvider';
import { AdjustStockSheet } from './AdjustStockSheet';
import { formatInventoryMicros, InventoryItemPage } from './InventoryItemPage';
import { InventoryDefinitionEditor } from './InventoryDefinitionEditor';
import {
  inventoryCounts,
  inventoryDisplayRows,
  inventoryStatus,
  trackingModeLabel,
  type InventoryFilter,
  type InventorySort,
} from './inventoryPresentation';
import { RecordWasteSheet } from './RecordWasteSheet';
import { StocktakePage } from './StocktakePage';
import { useInventory } from './useInventory';
import './inventory.css';

const STOCKTAKE_BATCH_SIZE = 500;

function latestMutationError(
  mutations: readonly { error: unknown; submittedAt: number }[],
): unknown {
  let latest: { error: unknown; submittedAt: number } | null = null;
  for (const mutation of mutations) {
    if (mutation.submittedAt <= 0) continue;
    if (latest === null || mutation.submittedAt >= latest.submittedAt) latest = mutation;
  }
  return latest?.error ?? null;
}

function mutationErrorMessage(error: unknown): string | null {
  if (error === null || error === undefined) return null;
  const code = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  if (code.includes('inventory_name_conflict'))
    return 'An inventory item with this name already exists. Select or restore it.';
  if (code.includes('inventory_master_unit_locked'))
    return 'This ingredient has a business-wide recipe master binding. Its base unit and tracking mode cannot change.';
  if (code.includes('stocktake_snapshot_stale'))
    return 'Stock changed after this count began. Reconcile the late movement, then start a fresh physical count.';
  if (code.includes('stocktake_requires_off_shift') || code.includes('active_worker_session'))
    return 'Stocktake is blocked during live trading. End the shift before counting.';
  if (code.includes('unfinished_orders'))
    return 'Finalize all stock-affecting orders before starting or posting a physical count.';
  if (code.includes('destination_inventory_master_mapping_required'))
    return 'The destination item requires the same authorized recipe master binding, base unit and tracking mode. Configure master bindings before sending.';
  if (code.includes('transfer_not_cancellable'))
    return 'This transfer is already received or otherwise final and cannot be cancelled.';
  if (code.includes('insufficient_stock'))
    return 'There is not enough available stock for this action.';
  if (code.includes('conflict'))
    return 'Inventory changed while you were working. Reload and try again.';
  if (code.includes('forbidden') || code.includes('permission'))
    return 'You do not have permission to complete this inventory action.';
  return 'The inventory action could not be completed. Reload and try again.';
}

type WorkspaceMode = 'detail' | 'stocktake-select' | 'stocktake-history' | 'stocktake';
type ItemAction = 'adjust' | 'waste' | null;

export function InventoryPage() {
  const { scope, principal } = useShopScope();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const [location, navigate] = useLocation();
  const urlSearch = useSearch();
  const selectedItemId = detailIdFromPath(location, '/inventory');
  const [mode, setMode] = useState<WorkspaceMode>('detail');
  const inventory = useInventory(shopId, selectedItemId, { stocktake: mode !== 'detail' });
  const [openItemIds, setOpenItemIds] = useState<string[]>([]);
  const [itemAction, setItemAction] = useState<ItemAction>(null);
  const [adjustmentApprovalPending, setAdjustmentApprovalPending] = useState(false);
  const [definitionItemId, setDefinitionItemId] = useState<string | null>(null);
  const [definitionOpen, setDefinitionOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<InventoryFilter>('all');
  const [sort, setSort] = useState<InventorySort>('name');
  const [page, setPage] = useState(1);
  const [stocktakeSnapshot, setStocktakeSnapshot] = useState<AdminStocktakeSnapshot | null>(null);
  const [stocktakeRevision, setStocktakeRevision] = useState(0);
  const [stocktakeStale, setStocktakeStale] = useState(false);
  const [stocktakeSavedValues, setStocktakeSavedValues] = useState<Record<string, number | null>>(
    {},
  );

  const workspace = inventory.workspaceQuery.data;
  const mutationError = latestMutationError([
    inventory.adjustStock,
    inventory.recordWaste,
    inventory.beginStocktake,
    inventory.postStocktake,
    inventory.saveStocktakeDraft,
    inventory.cancelStocktakeDraft,
    inventory.manageDefinition,
  ]);
  const mutationErrorText = mutationErrorMessage(mutationError);
  const items = workspace?.items ?? [];
  const counts = useMemo(() => inventoryCounts(items), [items]);
  const display = useMemo(
    () => inventoryDisplayRows(items, search, statusFilter, sort, page),
    [items, search, statusFilter, sort, page],
  );
  useEffect(() => {
    setSearch('');
    setStatusFilter('all');
    setSort('name');
    setPage(1);
    setItemAction(null);
    setAdjustmentApprovalPending(false);
    setDefinitionOpen(false);
    setStocktakeSnapshot(null);
    setStocktakeRevision(0);
    setStocktakeStale(false);
    setStocktakeSavedValues({});
    setMode('detail');
    setOpenItemIds([]);
  }, [shopId]);
  useEffect(() => {
    const stock = new URLSearchParams(urlSearch).get('stock');
    if (stock === 'low' || stock === 'out') {
      setStatusFilter(stock);
      setPage(1);
    }
  }, [urlSearch, shopId]);
  useEffect(() => {
    if (selectedItemId && items.some((item) => item.id === selectedItemId)) {
      setOpenItemIds((current) =>
        current.includes(selectedItemId) ? current : [...current, selectedItemId],
      );
    }
  }, [items, selectedItemId]);

  const stocktakeItems = useMemo(() => items.filter((item) => item.active), [items]);

  const selectedItem = useMemo(() => {
    const item = items.find((candidate) => candidate.id === selectedItemId) ?? null;
    if (item === null) return null;
    const history =
      inventory.itemHistoryQuery.data?.inventoryItemId === item.id
        ? inventory.itemHistoryQuery.data.history
        : [];
    return { ...item, history };
  }, [inventory.itemHistoryQuery.data, items, selectedItemId]);

  const stocktakeBatches = useMemo(() => {
    const batches = [];
    for (let start = 0; start < stocktakeItems.length; start += STOCKTAKE_BATCH_SIZE) {
      batches.push(stocktakeItems.slice(start, start + STOCKTAKE_BATCH_SIZE));
    }
    return batches;
  }, [stocktakeItems]);

  const beginStocktakeBatch = (batch: typeof items) => {
    inventory.beginStocktake.mutate(
      batch.map((item) => item.id),
      {
        onSuccess: (snapshot) => {
          setStocktakeSnapshot(snapshot);
          setStocktakeRevision(0);
          setStocktakeStale(false);
          setStocktakeSavedValues({});
          setMode('stocktake');
          setItemAction(null);
          navigate('/inventory');
        },
      },
    );
  };

  const resumeStocktake = (session: AdminStocktakeDraftSession) => {
    if (!shopId || session.shopId !== shopId || session.status !== 'DRAFT') return;
    setStocktakeSnapshot({
      stocktakeId: session.stocktakeId,
      lines: session.lines.map((line) => ({
        inventoryItemId: line.inventoryItemId,
        snapshotOnHandMicros: line.snapshotOnHandMicros,
        snapshotReservedMicros: line.snapshotReservedMicros,
        unitCostMinor: line.unitCostMinor,
      })),
    });
    setStocktakeRevision(session.draftRevision);
    setStocktakeStale(session.stale);
    setStocktakeSavedValues(
      Object.fromEntries(
        session.lines.map((line) => [line.inventoryItemId, line.actualCountMicros]),
      ),
    );
    setMode('stocktake');
    navigate('/inventory');
  };

  if (!shopId) {
    return (
      <PageScaffold
        eyebrow="Inventory"
        title="Inventory"
        description="Select a shop to review inventory balances and movements."
      />
    );
  }

  const canAdjust = principal.permissions.includes('inventory.adjust');
  const canStocktake = principal.permissions.includes('inventory.stocktake');
  const stocktakeAllowed = inventory.stocktakeEligibilityQuery.data?.allowed === true;
  const eligibilityCode = inventory.stocktakeEligibilityQuery.data?.code;
  const stocktakeReason = inventory.stocktakeEligibilityQuery.isError
    ? 'Safety verification is unavailable. Stock count is blocked until the trusted server can confirm the shift has ended.'
    : eligibilityCode === 'active_worker_session'
      ? 'A worker session is active. Physical stock counting is available only after the last trading shift ends.'
      : eligibilityCode === 'unfinished_orders'
        ? 'Unfinished orders are still present. Finalize active stock-affecting orders before counting.'
        : !stocktakeAllowed
          ? 'Checking shift and order eligibility; stock count is unavailable until confirmed.'
          : null;
  const canManageDefinitions = principal.permissions.includes('purchasing.manage');
  const canOverrideNegative =
    principal.role === 'OWNER' && principal.permissions.includes('inventory.override_negative');

  if (inventory.workspaceQuery.isLoading) {
    return (
      <PageScaffold
        eyebrow="Inventory"
        title="Inventory"
        description="Review stock across this shop."
      >
        <LoadingState
          title="Loading inventory"
          description="Preparing current balances and availability."
        />
      </PageScaffold>
    );
  }

  if (
    !workspace ||
    (inventory.workspaceQuery.error instanceof AdminApiError &&
      [401, 403].includes(inventory.workspaceQuery.error.status))
  ) {
    return (
      <PageScaffold
        eyebrow="Inventory"
        title="Inventory"
        description="Review stock across this shop."
      >
        <ErrorState
          title="Inventory could not be loaded"
          description="Retry when the Admin service is available."
          action={
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => void inventory.workspaceQuery.refetch()}
            >
              Retry
            </button>
          }
        />
      </PageScaffold>
    );
  }

  function openWorkflow(nextMode: WorkspaceMode) {
    navigate('/inventory');
    setMode(nextMode);
    setItemAction(null);
  }

  return (
    <PageScaffold
      eyebrow="Inventory control"
      title="Inventory"
      description="Manage ingredients, stock levels and physical counts."
      primaryAction={
        mode === 'detail' && !definitionOpen ? (
          <div className="admin-inventory-page-actions">
            {canStocktake ? (
              <button
                className="admin-secondary-button"
                type="button"
                onClick={() => openWorkflow('stocktake-history')}
              >
                Stock count
              </button>
            ) : null}
            {canManageDefinitions ? (
              <button
                className="admin-primary-button admin-inventory-add-item"
                type="button"
                onClick={() => {
                  setDefinitionItemId(null);
                  setDefinitionOpen(true);
                  setMode('detail');
                  navigate('/inventory');
                }}
              >
                Add item
              </button>
            ) : null}
          </div>
        ) : null
      }
    >
      {mode !== 'detail' && canStocktake && stocktakeReason ? (
        <p role="status" className="admin-inventory-note">
          {stocktakeReason}
        </p>
      ) : null}
      {inventory.workspaceQuery.isRefetchError ? (
        <p role="status" className="admin-inventory-note">
          Could not refresh stock. Showing the last verified balances.{' '}
          <button
            type="button"
            className="admin-secondary-button"
            onClick={() => void inventory.workspaceQuery.refetch()}
          >
            Retry
          </button>
        </p>
      ) : null}
      {adjustmentApprovalPending ? (
        <p className="admin-inventory-note" role="status">
          Server workflow update required. No stock adjustment was posted.
        </p>
      ) : null}
      {mutationErrorText ? (
        <p className="admin-inventory-note" role="alert">
          {mutationErrorText}
        </p>
      ) : null}
      {mode === 'detail' && !definitionOpen ? (
        <AdminMetricStrip
          label="Inventory summary"
          className="admin-inventory-summary"
          metrics={[
            {
              id: 'total',
              label: 'All items',
              value: workspace ? counts.total : null,
              selected: statusFilter === 'all',
              onSelect: () => {
                setStatusFilter('all');
                setPage(1);
              },
            },
            {
              id: 'low',
              label: 'Low stock',
              value: workspace ? counts.lowStock : null,
              selected: statusFilter === 'low',
              onSelect: () => {
                setStatusFilter('low');
                setPage(1);
              },
              tone: counts.lowStock > 0 ? 'warning' : 'default',
            },
            {
              id: 'out',
              label: 'Out of stock',
              value: workspace ? counts.outOfStock : null,
              selected: statusFilter === 'out',
              onSelect: () => {
                setStatusFilter('out');
                setPage(1);
              },
              tone: counts.outOfStock > 0 ? 'critical' : 'default',
            },
          ]}
        />
      ) : null}
      {definitionOpen && canManageDefinitions ? (
        definitionItemId !== null && !items.some((item) => item.id === definitionItemId) ? (
          <ErrorState
            title="Saved item unavailable"
            description="Retry loading the confirmed item rather than creating it again."
            action={
              <button
                type="button"
                className="admin-secondary-button"
                onClick={() => void inventory.workspaceQuery.refetch()}
              >
                Retry
              </button>
            }
          />
        ) : (
          <InventoryDefinitionEditor
            key={definitionItemId ?? 'new'}
            existingItems={items}
            item={items.find((item) => item.id === definitionItemId) ?? null}
            pending={inventory.manageDefinition.isPending}
            onClose={() => setDefinitionOpen(false)}
            onCreated={(id) => {
              setDefinitionItemId(id);
              navigate(detailPath('/inventory', id));
            }}
            onCommand={(input, onSuccess) =>
              inventory.manageDefinition.mutate(input, {
                onSuccess: (result) => {
                  if (!result.ok) return;
                  onSuccess(result.entityId, result.version);
                },
              })
            }
          />
        )
      ) : mode === 'stocktake-history' && canStocktake ? (
        <section className="admin-inventory-workflow" aria-labelledby="stocktake-history-title">
          <div className="admin-inventory-workflow__header">
            <div>
              <p className="admin-page__eyebrow">After-shift physical counts</p>
              <h2 id="stocktake-history-title">Stock count</h2>
            </div>
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => setMode('detail')}
            >
              Back to inventory
            </button>
          </div>
          <button
            className="admin-primary-button"
            type="button"
            disabled={
              inventory.beginStocktake.isPending ||
              stocktakeItems.length === 0 ||
              !stocktakeAllowed ||
              inventory.stocktakeSessionsQuery.isFetching ||
              !inventory.stocktakeSessionsQuery.data?.sessions ||
              inventory.stocktakeSessionsQuery.isError ||
              !!inventory.stocktakeSessionsQuery.data?.sessions.some(
                (session) => session.status === 'DRAFT',
              )
            }
            onClick={() =>
              stocktakeItems.length > STOCKTAKE_BATCH_SIZE
                ? openWorkflow('stocktake-select')
                : beginStocktakeBatch(stocktakeItems)
            }
          >
            Start count
          </button>
          <h3>Count history</h3>
          {inventory.stocktakeSessionsQuery.isError ? (
            <p role="alert">Could not verify persisted count history. No changes were made.</p>
          ) : inventory.stocktakeSessionsQuery.isLoading ? (
            <p role="status">Loading authoritative count history…</p>
          ) : inventory.stocktakeSessionsQuery.data?.sessions.length ? (
            <div className="admin-stocktake-history-list">
              {inventory.stocktakeSessionsQuery.data.sessions.map((session) => (
                <article className="admin-stocktake-history-row" key={session.stocktakeId}>
                  <div>
                    <strong>
                      {session.status} · {session.lines.length} items
                    </strong>
                    <small>Started {new Date(session.startedAt).toLocaleString('en-GB')}</small>
                    {session.stale ? (
                      <span role="status">Stale snapshot — reconcile before a new count</span>
                    ) : null}
                    {session.postedAt ? (
                      <small>Posted {new Date(session.postedAt).toLocaleString('en-GB')}</small>
                    ) : null}
                    {session.cancelledAt ? (
                      <small>
                        Cancelled {new Date(session.cancelledAt).toLocaleString('en-GB')}
                      </small>
                    ) : null}
                  </div>
                  {session.status === 'DRAFT' ? (
                    <div className="admin-inventory-page-actions">
                      <button
                        className="admin-secondary-button"
                        type="button"
                        onClick={() => resumeStocktake(session)}
                      >
                        Resume draft
                      </button>
                      <button
                        className="admin-secondary-button"
                        type="button"
                        disabled={inventory.cancelStocktakeDraft.isPending}
                        onClick={() => {
                          if (
                            !window.confirm(
                              'Cancel this saved physical count without altering inventory?',
                            )
                          )
                            return;
                          inventory.cancelStocktakeDraft.mutate(session.stocktakeId);
                        }}
                      >
                        Cancel draft
                      </button>
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
          ) : (
            <p className="admin-inventory-muted">No recorded stock counts for this shop.</p>
          )}
        </section>
      ) : mode === 'stocktake-select' ? (
        <section
          className="admin-inventory-workflow"
          aria-labelledby="inventory-stocktake-batch-title"
        >
          <div className="admin-inventory-workflow__header">
            <div>
              <p className="admin-page__eyebrow">Stock count</p>
              <h2 id="inventory-stocktake-batch-title">Choose a batch</h2>
            </div>
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => setMode('detail')}
            >
              Back to inventory
            </button>
          </div>
          <p>
            Count up to {STOCKTAKE_BATCH_SIZE} items per session. Complete one batch, then start the
            next batch from Inventory.
          </p>
          <div className="admin-inventory-list" aria-label="Stock count batches">
            {stocktakeBatches.map((batch, index) => {
              const first = batch[0];
              const last = batch[batch.length - 1];
              return (
                <button
                  className="admin-inventory-row"
                  type="button"
                  key={first?.id ?? index}
                  disabled={inventory.beginStocktake.isPending || !stocktakeAllowed}
                  onClick={() => beginStocktakeBatch(batch)}
                >
                  <span>
                    <strong>Batch {index + 1}</strong>
                    <small>
                      {first && last ? `${first.name} – ${last.name}` : 'Inventory items'}
                    </small>
                  </span>
                  <span>{batch.length} items</span>
                </button>
              );
            })}
          </div>
        </section>
      ) : mode === 'stocktake' && stocktakeSnapshot ? (
        <StocktakePage
          key={stocktakeSnapshot.stocktakeId}
          items={items}
          snapshot={stocktakeSnapshot}
          initialActualByItem={stocktakeSavedValues}
          stale={stocktakeStale}
          saving={inventory.saveStocktakeDraft.isPending}
          posting={inventory.postStocktake.isPending}
          pending={inventory.postStocktake.isPending || !stocktakeAllowed}
          onBack={() => {
            setStocktakeSnapshot(null);
            setMode('detail');
          }}
          onSaveDraft={(lines, onSaved, onFailed) => {
            if (!stocktakeAllowed || stocktakeStale) {
              onFailed();
              return;
            }
            inventory.saveStocktakeDraft.mutate(
              {
                stocktakeId: stocktakeSnapshot.stocktakeId,
                expectedRevision: stocktakeRevision,
                lines,
              },
              {
                onSuccess: (result) => {
                  if (result.ok && result.draftRevision !== undefined)
                    setStocktakeRevision(result.draftRevision);
                  onSaved();
                },
                onError: (error) => {
                  if (
                    String(error).includes('stocktake_snapshot_stale') ||
                    String(error).includes('stocktake_revision_conflict')
                  )
                    setStocktakeStale(true);
                  onFailed();
                },
              },
            );
          }}
          onCancelDraft={() =>
            inventory.cancelStocktakeDraft.mutate(stocktakeSnapshot.stocktakeId, {
              onSuccess: () => {
                setStocktakeSnapshot(null);
                setMode('detail');
              },
            })
          }
          onSubmit={(lines) => {
            if (!stocktakeAllowed || stocktakeStale) return;
            inventory.postStocktake.mutate(
              { stocktakeId: stocktakeSnapshot.stocktakeId, lines },
              {
                onSuccess: () => {
                  setStocktakeSnapshot(null);
                  setMode('detail');
                },
              },
            );
          }}
        />
      ) : (
        <ResponsiveMasterDetail
          className="admin-inventory-master-detail"
          listLabel="Inventory items"
          detailLabel="Inventory item detail"
          detailActive={selectedItemId !== null}
          anchoredPanel
          backHref="/inventory"
          onClosePanel={() => {
            setItemAction(null);
            setOpenItemIds([]);
            navigate('/inventory');
          }}
          tabs={
            openItemIds.length > 1
              ? openItemIds.flatMap((id) => {
                  const item = items.find((entry) => entry.id === id);
                  return item ? [{ id, label: item.name }] : [];
                })
              : []
          }
          activeTabId={selectedItemId}
          onSelectTab={(id) => {
            setItemAction(null);
            navigate(detailPath('/inventory', id));
          }}
          onCloseTab={(id) => {
            const remaining = openItemIds.filter((entry) => entry !== id);
            setOpenItemIds(remaining);
            if (selectedItemId === id) {
              setItemAction(null);
              navigate(
                remaining.length
                  ? detailPath('/inventory', remaining[remaining.length - 1]!)
                  : '/inventory',
              );
            }
          }}
          list={
            <div className="admin-inventory-list">
              <div className="admin-inventory-list-controls">
                <label className="admin-inventory-search">
                  <span className="sr-only">Search inventory items</span>
                  <input
                    type="search"
                    value={search}
                    placeholder="Search inventory items…"
                    onChange={(event) => {
                      setSearch(event.currentTarget.value);
                      setPage(1);
                    }}
                  />
                </label>
                <label>
                  <span className="sr-only">Sort inventory</span>
                  <select
                    value={sort}
                    onChange={(event) => {
                      setSort(event.currentTarget.value as InventorySort);
                      setPage(1);
                    }}
                  >
                    <option value="name">Name (A–Z)</option>
                    <option value="available-desc">Available (high to low)</option>
                    <option value="priority">Stock priority</option>
                  </select>
                </label>
              </div>
              <div className="admin-inventory-table-header" aria-hidden="true">
                <span>Item</span>
                <span>Available</span>
                <span>Unit</span>
                <span>Low-stock limit</span>
                <span>Avg. cost / unit</span>
                <span>Status</span>
              </div>
              {items.length === 0 ? (
                <EmptyState
                  title="No inventory items"
                  description="Inventory configuration for this shop is empty."
                />
              ) : display.total === 0 ? (
                <EmptyState
                  title="No matching items"
                  description="Try changing the search or stock status filter."
                />
              ) : (
                display.rows.map((item) => {
                  const status = inventoryStatus(item);
                  const statusText =
                    status === 'OUT_OF_STOCK'
                      ? 'Out of stock'
                      : status === 'LOW_STOCK'
                        ? 'Low stock'
                        : status === 'ARCHIVED'
                          ? 'Archived'
                          : status === 'UNCONFIGURED'
                            ? 'Threshold not set'
                            : 'In stock';
                  const formatted = formatInventoryMicros;
                  return (
                    <button
                      className={
                        item.id === selectedItemId
                          ? 'admin-inventory-row is-selected'
                          : 'admin-inventory-row'
                      }
                      aria-current={item.id === selectedItemId ? 'true' : undefined}
                      key={item.id}
                      type="button"
                      onClick={() => {
                        navigate(detailPath('/inventory', item.id));
                        setItemAction(null);
                      }}
                    >
                      <span>
                        <strong>{item.name}</strong>
                        <small>{trackingModeLabel(item.trackingMode)}</small>
                      </span>
                      <span className="admin-inventory-available">
                        {formatted(item.availableMicros)}{' '}
                        <span className="admin-inventory-mobile-unit">{item.unitLabel}</span>
                      </span>
                      <span>{item.unitLabel}</span>
                      <span>
                        {item.lowStockThresholdMicros == null
                          ? '—'
                          : formatted(item.lowStockThresholdMicros)}
                      </span>
                      <span>
                        {new Intl.NumberFormat('en-EG', {
                          style: 'currency',
                          currency: 'EGP',
                          maximumFractionDigits: 6,
                        }).format(item.weightedUnitCostMinor / 100)}
                      </span>
                      <span
                        className={`admin-inventory-status admin-inventory-status--${status.toLowerCase()}`}
                      >
                        {statusText}
                      </span>
                    </button>
                  );
                })
              )}
              <div className="admin-inventory-pagination">
                <span>
                  Showing {display.total === 0 ? 0 : (display.page - 1) * 25 + 1}–
                  {Math.min(display.page * 25, display.total)} of {display.total} items
                </span>
                <div>
                  <button
                    type="button"
                    aria-label="Previous inventory page"
                    disabled={display.page <= 1}
                    onClick={() => setPage(display.page - 1)}
                  >
                    ‹
                  </button>
                  <span>
                    Page {display.page} of {display.totalPages}
                  </span>
                  <button
                    type="button"
                    aria-label="Next inventory page"
                    disabled={display.page >= display.totalPages}
                    onClick={() => setPage(display.page + 1)}
                  >
                    ›
                  </button>
                </div>
              </div>
            </div>
          }
          detail={
            inventory.itemHistoryQuery.isLoading ? (
              <LoadingState title="Loading item detail" />
            ) : inventory.itemHistoryQuery.isError ? (
              <ErrorState
                title="Inventory item unavailable"
                description="This item may not exist or may not be available in your current shop scope."
              />
            ) : selectedItem ? (
              <>
                <InventoryItemPage
                  item={selectedItem}
                  actions={
                    canManageDefinitions || (canAdjust && selectedItem.active) ? (
                      <>
                        {canManageDefinitions ? (
                          <button
                            className="admin-secondary-button"
                            type="button"
                            onClick={() => {
                              setDefinitionItemId(selectedItem.id);
                              setDefinitionOpen(true);
                            }}
                          >
                            Edit item
                          </button>
                        ) : null}
                        {canAdjust && selectedItem.active ? (
                          <button
                            className="admin-secondary-button"
                            type="button"
                            onClick={() => setItemAction('adjust')}
                          >
                            Adjust stock
                          </button>
                        ) : null}
                        {canAdjust && selectedItem.active ? (
                          <button
                            className="admin-secondary-button"
                            type="button"
                            onClick={() => setItemAction('waste')}
                          >
                            Record waste
                          </button>
                        ) : null}
                      </>
                    ) : undefined
                  }
                />
                {itemAction === 'adjust' && selectedItem.active ? (
                  <AdjustStockSheet
                    item={selectedItem}
                    reasons={workspace.reasonCodes}
                    canOverrideNegative={canOverrideNegative}
                    pending={inventory.adjustStock.isPending}
                    onCancel={() => setItemAction(null)}
                    onSubmit={(input) =>
                      inventory.adjustStock.mutate(
                        { inventoryItemId: selectedItem.id, ...input },
                        {
                          onSuccess: (result) => {
                            setAdjustmentApprovalPending(
                              result.ok && result.state === 'PENDING_APPROVAL',
                            );
                            setItemAction(null);
                          },
                        },
                      )
                    }
                  />
                ) : null}
                {itemAction === 'waste' && selectedItem.active ? (
                  <RecordWasteSheet
                    item={selectedItem}
                    reasons={workspace.reasonCodes}
                    canOverrideNegative={canOverrideNegative}
                    pending={inventory.recordWaste.isPending}
                    onCancel={() => setItemAction(null)}
                    onSubmit={(input) =>
                      inventory.recordWaste.mutate(
                        { inventoryItemId: selectedItem.id, ...input },
                        { onSuccess: () => setItemAction(null) },
                      )
                    }
                  />
                ) : null}
              </>
            ) : (
              <EmptyState
                title="Inventory item unavailable"
                description="Choose another item from the list."
              />
            )
          }
          emptyDetail={
            <EmptyState
              title="Select an inventory item"
              description="Review balances, history, adjustments and waste from one detail view."
            />
          }
        />
      )}
    </PageScaffold>
  );
}
