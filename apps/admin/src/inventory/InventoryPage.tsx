import type { AdminStocktakeDraftSession, AdminStocktakeSnapshot } from '@tux/admin-contracts';
import { useEffect, useMemo, useState } from 'react';
import { useLocation, useSearch } from 'wouter';

import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { ChevronRight } from 'lucide-react';
import { PageScaffold } from '../components/layout/PageScaffold';
import { ConfirmationDialog } from '../components/overlay/AdminDialog';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import { detailIdFromPath, detailPath } from '../components/layout/detailRoute';
import { AdminApiError } from '../lib/adminApi';
import { useShopScope, useUnsavedShopDraft } from '../shops/ShopScopeProvider';
import { AdjustStockSheet } from './AdjustStockSheet';
import { formatInventoryCost, formatInventoryMicros, InventoryItemPage } from './InventoryItemPage';
import { InventoryDefinitionEditor } from './InventoryDefinitionEditor';
import { OpeningStockSheet } from './OpeningStockSheet';
import {
  inventoryCounts,
  inventoryDisplayRows,
  inventoryStatus,
  inventoryStatusLabel,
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
  if (code.includes('inventory_delete_stock_conflict'))
    return 'This item still has stock or reserved stock. Bring both balances to zero before deleting.';
  if (code.includes('inventory_delete_recipe_conflict'))
    return 'Remove this item from live recipes before deleting it.';
  if (code.includes('inventory_delete_count_conflict'))
    return 'Finish or cancel the open stock count before deleting this item.';
  if (code.includes('inventory_delete_pending_conflict'))
    return 'Finish or cancel incoming orders or stock transfers before deleting this item.';
  if (code.includes('inventory_delete_owner_required'))
    return 'Only a business owner may delete inventory items.';
  if (
    code.includes('opening_stock') &&
    (code.includes('conflict') || code.includes('eligible') || code.includes('recorded'))
  )
    return 'Opening stock has already been recorded or this item is no longer eligible. Reload the current item before another action.';
  if (code.includes('inventory_item_deleted')) return 'This item has already been deleted.';
  if (code.includes('inventory_name_conflict'))
    return 'An inventory item with this name already exists. Use a different name.';
  if (code.includes('inventory_master_unit_locked'))
    return 'This ingredient has a business-wide recipe master binding. Its base unit and tracking mode cannot change.';
  if (code.includes('stocktake_snapshot_stale'))
    return 'Stock changed after this count began. Reconcile the late movement, then start a fresh physical count.';
  if (code.includes('stocktake_requires_off_shift') || code.includes('active_worker_session'))
    return 'Stocktake is blocked during live trading. End the shift before counting.';
  if (code.includes('unfinished_orders'))
    return 'Finalize all stock-affecting orders before starting or posting a physical count.';
  if (code.includes('insufficient_stock'))
    return 'There is not enough available stock for this action.';
  if (code.includes('conflict'))
    return 'Inventory changed while you were working. Reload and try again.';
  if (code.includes('forbidden') || code.includes('permission'))
    return 'You do not have permission to complete this inventory action.';
  return 'The inventory action could not be completed. Reload and try again.';
}

type WorkspaceMode = 'detail' | 'stocktake-select' | 'stocktake-history' | 'stocktake';
type ItemAction = 'adjust' | 'waste' | 'delete' | 'opening-stock' | null;

export function InventoryPage() {
  const { scope, principal } = useShopScope();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const [location, navigate] = useLocation();
  const urlSearch = useSearch();
  const selectedItemId = detailIdFromPath(location, '/inventory');
  const [mode, setMode] = useState<WorkspaceMode>('detail');
  const inventory = useInventory(shopId, { stocktake: mode !== 'detail' });
  const [openItemIds, setOpenItemIds] = useState<string[]>([]);
  const [itemAction, setItemAction] = useState<ItemAction>(null);
  const [adjustmentApprovalPending, setAdjustmentApprovalPending] = useState(false);
  const [definitionItemId, setDefinitionItemId] = useState<string | null>(null);
  const [definitionOpen, setDefinitionOpen] = useState(false);
  const [definitionDirty, setDefinitionDirty] = useState(false);
  useUnsavedShopDraft(
    definitionDirty ||
      definitionOpen ||
      itemAction !== null ||
      mode === 'stocktake' ||
      inventory.manageDefinition.isPending,
  );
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

  const workspace =
    inventory.workspaceQuery.data?.shopId === shopId ? inventory.workspaceQuery.data : undefined;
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

  // The detail panel keeps its form mounted while collapsed. Navigation away
  // is different: never silently discard a dirty edit or a pending write.
  useEffect(() => {
    if (!definitionOpen) return;
    const pending = inventory.manageDefinition.isPending;
    const currentPath = window.location.pathname + window.location.search + window.location.hash;
    const mayLeave = () =>
      !pending && (!definitionDirty || window.confirm('Discard unsaved inventory changes?'));
    const close = () => {
      setDefinitionOpen(false);
      setDefinitionDirty(false);
    };
    const onUnload = (event: BeforeUnloadEvent) => {
      if (!definitionDirty && !pending) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const onNavigate = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element)
      )
        return;
      const link = event.target.closest('a[href]');
      if (
        !link ||
        link.closest('.admin-master-detail__detail') ||
        link.hasAttribute('download') ||
        link.getAttribute('target')
      )
        return;
      const url = new URL(link.getAttribute('href') ?? '', window.location.href);
      if (url.origin !== window.location.origin) return;
      if (!mayLeave()) {
        event.preventDefault();
        event.stopPropagation();
      } else {
        close();
      }
    };
    const onPopstate = (event: PopStateEvent) => {
      if (window.location.pathname + window.location.search + window.location.hash === currentPath)
        return;
      if (!mayLeave()) {
        event.stopImmediatePropagation();
        window.history.pushState(window.history.state, '', currentPath);
      } else {
        close();
      }
    };
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onNavigate, true);
    window.addEventListener('popstate', onPopstate, true);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onNavigate, true);
      window.removeEventListener('popstate', onPopstate, true);
    };
  }, [definitionOpen, definitionDirty, inventory.manageDefinition.isPending]);

  const stocktakeItems = useMemo(() => items.filter((item) => item.active), [items]);

  const selectedItem = items.find((candidate) => candidate.id === selectedItemId) ?? null;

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
      <PageScaffold eyebrow="Inventory" title="Inventory" description="Restaurant unavailable." />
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
  const canDeleteItem = canManageDefinitions && principal.role === 'OWNER';
  const canRecordOpeningStock = canManageDefinitions && principal.role === 'OWNER';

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

  function mayLeaveDefinition() {
    return (
      !definitionOpen ||
      (!inventory.manageDefinition.isPending &&
        (!definitionDirty || window.confirm('Discard unsaved inventory changes?')))
    );
  }
  function closeDefinition() {
    if (!mayLeaveDefinition()) return;
    setDefinitionDirty(false);
    setDefinitionOpen(false);
    if (definitionItemId === null && openItemIds.length > 0) {
      navigate(detailPath('/inventory', openItemIds[openItemIds.length - 1]!));
    }
  }
  function openWorkflow(nextMode: WorkspaceMode) {
    if (!mayLeaveDefinition()) return;
    setDefinitionOpen(false);
    setDefinitionDirty(false);
    navigate('/inventory');
    setMode(nextMode);
    setItemAction(null);
  }

  return (
    <PageScaffold
      title="Inventory"
      primaryAction={
        mode === 'detail' ? (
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
                  if (!mayLeaveDefinition()) return;
                  setDefinitionDirty(false);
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
      {mode === 'detail' ? (
        <div
          className="admin-inventory-summary inventory-filter-chips"
          role="group"
          aria-label="Inventory summary"
        >
          {(
            [
              { key: 'all', label: 'All', name: 'All items', count: counts.total },
              { key: 'low', label: 'Low stock', name: 'Low stock', count: counts.lowStock },
              { key: 'out', label: 'Out of stock', name: 'Out of stock', count: counts.outOfStock },
            ] as const
          ).map((filter) => (
            <button
              key={filter.key}
              type="button"
              aria-label={filter.name}
              aria-pressed={statusFilter === filter.key}
              aria-describedby={`inventory-filter-count-${filter.key}`}
              onClick={() => {
                setStatusFilter(filter.key);
                setPage(1);
              }}
            >
              {filter.label}
              <span
                id={`inventory-filter-count-${filter.key}`}
                data-tone={filter.key !== 'all' && filter.count > 0 ? filter.key : undefined}
              >
                {workspace ? (
                  filter.count
                ) : (
                  <>
                    <span aria-hidden="true">—</span>
                    <span className="sr-only">Count unavailable</span>
                  </>
                )}
              </span>
            </button>
          ))}
        </div>
      ) : null}
      {mode === 'stocktake-history' && canStocktake ? (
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
          detailActive={selectedItemId !== null || definitionOpen}
          anchoredPanel
          backHref="/inventory"
          onClosePanel={() => {
            if (!mayLeaveDefinition()) return;
            setDefinitionOpen(false);
            setDefinitionDirty(false);
            setItemAction(null);
            setOpenItemIds([]);
            navigate('/inventory');
          }}
          tabs={[
            ...openItemIds.flatMap((id) => {
              const item = items.find((entry) => entry.id === id);
              return item ? [{ id, label: item.name }] : [];
            }),
            ...(definitionOpen && definitionItemId === null
              ? [{ id: '__new_inventory_item', label: 'New item' }]
              : []),
          ]}
          activeTabId={
            definitionOpen && definitionItemId === null ? '__new_inventory_item' : selectedItemId
          }
          onSelectTab={(id) => {
            if (id === '__new_inventory_item') return;
            if (!mayLeaveDefinition()) return;
            setDefinitionOpen(false);
            setDefinitionDirty(false);
            setItemAction(null);
            navigate(detailPath('/inventory', id));
          }}
          onCloseTab={(id) => {
            if (id === '__new_inventory_item') {
              closeDefinition();
              return;
            }
            if (id === selectedItemId && !mayLeaveDefinition()) return;
            const remaining = openItemIds.filter((entry) => entry !== id);
            setOpenItemIds(remaining);
            if (selectedItemId === id) {
              setDefinitionOpen(false);
              setDefinitionDirty(false);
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
                    placeholder="Search items"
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
                    <option value="available-desc">Available ↓</option>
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
                <span aria-hidden="true" />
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
                  const statusText = inventoryStatusLabel(status);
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
                        if (!mayLeaveDefinition()) return;
                        setDefinitionOpen(false);
                        setDefinitionDirty(false);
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
                      <span>{formatInventoryCost(item.weightedUnitCostMinor)}</span>
                      <span
                        className={`admin-inventory-status admin-inventory-status--${status.toLowerCase()}`}
                      >
                        {statusText}
                      </span>
                      <ChevronRight
                        className="admin-inventory-row-chevron"
                        size={18}
                        aria-hidden="true"
                      />
                    </button>
                  );
                })
              )}
              {display.totalPages > 1 ? (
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
              ) : null}
            </div>
          }
          detail={
            definitionOpen && canManageDefinitions ? (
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
                  allowOpeningStock={canRecordOpeningStock}
                  item={items.find((item) => item.id === definitionItemId) ?? null}
                  pending={inventory.manageDefinition.isPending}
                  onClose={closeDefinition}
                  onDirtyChange={setDefinitionDirty}
                  onCreated={(id) => {
                    setDefinitionDirty(false);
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
            ) : selectedItem ? (
              <>
                <InventoryItemPage
                  item={selectedItem}
                  purchaseHistoryShopId={
                    principal.permissions.includes('purchasing.view') ? shopId : undefined
                  }
                  movementHistoryShopId={shopId}
                  actions={
                    (canAdjust ||
                      (canRecordOpeningStock && selectedItem.openingStockEligible === true)) &&
                    selectedItem.active ? (
                      <>
                        {canAdjust && selectedItem.active ? (
                          <button
                            className="admin-primary-button"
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
                        {canRecordOpeningStock &&
                        selectedItem.active &&
                        selectedItem.openingStockEligible === true ? (
                          <button
                            className="admin-secondary-button"
                            type="button"
                            disabled={inventory.manageDefinition.isPending}
                            onClick={() => {
                              inventory.manageDefinition.reset();
                              setItemAction('opening-stock');
                            }}
                          >
                            Opening stock
                          </button>
                        ) : null}
                      </>
                    ) : undefined
                  }
                  managementActions={
                    canManageDefinitions || (canDeleteItem && selectedItem.active) ? (
                      <>
                        {canManageDefinitions ? (
                          <button
                            className="admin-secondary-button"
                            type="button"
                            onClick={() => {
                              setDefinitionDirty(false);
                              setDefinitionItemId(selectedItem.id);
                              setDefinitionOpen(true);
                            }}
                          >
                            Edit item
                          </button>
                        ) : null}
                        {canDeleteItem && selectedItem.active ? (
                          <button
                            className="admin-secondary-button inventory-delete-action"
                            type="button"
                            disabled={inventory.manageDefinition.isPending}
                            onClick={() => setItemAction('delete')}
                          >
                            Delete item
                          </button>
                        ) : null}
                      </>
                    ) : undefined
                  }
                />
                {itemAction === 'delete' && canDeleteItem && selectedItem.active ? (
                  <ConfirmationDialog
                    open
                    title={`Delete ${selectedItem.name}?`}
                    description="Remove this item from current stock and purchasing. Both stock and reservations must be zero, and no active recipe or pending order may use it. Previous movements and purchases are preserved."
                    confirmLabel="Delete item"
                    destructive
                    pending={inventory.manageDefinition.isPending}
                    onOpenChange={(open) => {
                      if (!open && !inventory.manageDefinition.isPending) setItemAction(null);
                    }}
                    onConfirm={() => {
                      if (inventory.manageDefinition.isPending) return;
                      const id = selectedItem.id;
                      inventory.manageDefinition.mutate(
                        {
                          type: 'item.delete',
                          entityId: id,
                          expectedVersion: selectedItem.definitionVersion,
                          payload: {},
                        },
                        {
                          onSuccess: () => {
                            setItemAction(null);
                            setOpenItemIds((current) => current.filter((value) => value !== id));
                            navigate('/inventory');
                          },
                          onError: () => setItemAction(null),
                        },
                      );
                    }}
                  />
                ) : null}
                {itemAction === 'opening-stock' && canRecordOpeningStock ? (
                  <OpeningStockSheet
                    key={selectedItem.id}
                    item={selectedItem}
                    pending={inventory.manageDefinition.isPending}
                    error={mutationErrorMessage(inventory.manageDefinition.error)}
                    onCancel={() => setItemAction(null)}
                    onSubmit={(payload, expectedVersion) =>
                      inventory.manageDefinition.mutate(
                        {
                          type: 'item.opening-stock',
                          entityId: selectedItem.id,
                          expectedVersion,
                          payload,
                        },
                        { onSuccess: () => setItemAction(null) },
                      )
                    }
                  />
                ) : null}
                {itemAction === 'adjust' && selectedItem.active ? (
                  <AdjustStockSheet
                    item={selectedItem}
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
              description="Review balances, purchase history, adjustments and waste from one detail view."
            />
          }
        />
      )}
    </PageScaffold>
  );
}
