import './directPurchasing.css';
import { useEffect, useId, useMemo, useState } from 'react';
import { useLocation } from 'wouter';
import { Plus, SlidersHorizontal } from 'lucide-react';
import type { DirectPurchase } from '@tux/admin-contracts';
import { PageScaffold } from '../components/layout/PageScaffold';
import { AdminMetricStrip } from '../components/layout/AdminMetricStrip';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import { AdminTabs } from '../components/navigation/AdminTabs';
import { useRecordPanelTabs } from '../components/layout/recordPanelTabs';
import { detailIdFromPath, detailPath } from '../components/layout/detailRoute';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { useShopScope } from '../shops/ShopScopeProvider';
import { DirectPurchaseForm } from './DirectPurchaseForm';
import { DirectPurchaseDetail } from './DirectPurchaseDetail';
import { DirectItemPurchaseHistory } from './DirectItemPurchaseHistory';
import { PurchaseContacts } from './PurchaseContacts';
import {
  appliedPurchaseFilterCount,
  paymentLabel,
  purchaseDate,
  purchaseMoney,
  purchaseReference,
} from './directPurchasePresentation';
import {
  directPurchaseError,
  useDirectPurchasing,
  useDirectPurchaseWorkspace,
} from './useDirectPurchasing';

const BASE = '/purchasing';
const NEW = 'new';
const VALUE = 'purchase-value';
const ITEM_PREFIX = 'item:';
function cairoDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  return ['year', 'month', 'day']
    .map((k) => parts.find((p) => p.type === k)?.value ?? '')
    .join('-');
}
function sumKnown(
  purchases: readonly DirectPurchase[],
  field: 'totalMinor' | 'paidMinor' | 'outstandingMinor',
) {
  return purchases.reduce((sum, p) => {
    if (p.status !== 'RECORDED' || p[field] === null) return sum;
    const next = sum + p[field]! - (field === 'totalMinor' ? (p.returnedMinor ?? 0) : 0);
    return Number.isSafeInteger(next) ? next : NaN;
  }, 0);
}

export function PurchasingPage() {
  const { scope, principal } = useShopScope();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const [route, navigate] = useLocation();
  const selectedId = detailIdFromPath(route, BASE);
  const [section, setSection] = useState<'purchases' | 'contacts'>('purchases');
  const [search, setSearch] = useState(''),
    [status, setStatus] = useState('all'),
    [supplier, setSupplier] = useState('all'),
    [item, setItem] = useState('all'),
    [from, setFrom] = useState(''),
    [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterId = useId();
  const filterCount = appliedPurchaseFilterCount({ status, supplier, item, from, to });
  const [dirty, setDirty] = useState(false);
  const { workspace, mutation } = useDirectPurchasing(shopId);
  const data = workspace.data;
  const listedSelection = data?.purchases.find((p) => p.id === selectedId) ?? null;
  const needsExact =
    !!selectedId &&
    selectedId !== NEW &&
    selectedId !== VALUE &&
    !selectedId.startsWith(ITEM_PREFIX) &&
    !listedSelection &&
    !!data;
  const exact = useDirectPurchaseWorkspace(
    shopId,
    null,
    needsExact,
    needsExact ? selectedId : null,
  );
  const selected =
    listedSelection ?? exact.data?.purchases.find((p) => p.id === selectedId) ?? null;
  const selectedItem = selectedId?.startsWith(ITEM_PREFIX)
    ? data?.inventoryItems.find((i) => i.id === selectedId.slice(ITEM_PREFIX.length))
    : null;
  const selectedLabel =
    selectedId === NEW
      ? 'New purchase'
      : selectedId === VALUE
        ? 'Purchase value'
        : (selectedItem?.name ?? (selected ? purchaseReference(selected) : null));
  const owner = principal.role === 'OWNER';
  const canCreate =
    principal.permissions.includes('purchasing.manage') ||
    principal.permissions.includes('purchasing.receive');
  const canSeeInventory = principal.permissions.includes('inventory.view');
  const error = directPurchaseError(mutation.error);
  function mayLeave() {
    return !mutation.isPending && (!dirty || window.confirm('Discard unsaved changes?'));
  }
  function navigateTo(id: string | null) {
    setDirty(false);
    mutation.reset();
    navigate(id ? detailPath(BASE, id) : BASE);
  }
  function chooseRecord(id: string | null) {
    if (id === selectedId) return;
    if (mayLeave()) navigateTo(id);
  }
  const panel = useRecordPanelTabs(
    section === 'purchases' ? shopId : undefined,
    selectedId,
    selectedLabel,
    navigateTo,
  );
  useEffect(() => {
    setDirty(false);
    setSection('purchases');
    setSupplier('all');
    setItem('all');
    setSearch('');
    setFrom('');
    setTo('');
    setStatus('all');
    setPage(1);
    setFiltersOpen(false);
  }, [shopId]);
  // A direct link or a retained inspector tab opens the same contributing records
  // as clicking Purchase value, including after a page reload.
  useEffect(() => {
    if (selectedId !== VALUE) return;
    setSearch('');
    setStatus('recorded');
    setSupplier('all');
    setItem('all');
    setFrom('');
    setTo('');
    setFiltersOpen(false);
  }, [selectedId, shopId]);
  useEffect(() => {
    setPage(1);
  }, [search, status, supplier, item, from, to]);
  useEffect(() => {
    if (!dirty && !mutation.isPending) return;
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    const path = window.location.pathname + window.location.search + window.location.hash;
    const onClick = (event: MouseEvent) => {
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
        link.hasAttribute('download') ||
        link.getAttribute('target') ||
        link.closest('.admin-master-detail__back')
      )
        return;
      const url = new URL(link.getAttribute('href') ?? '', window.location.href);
      if (url.origin !== window.location.origin || url.pathname + url.search + url.hash === path)
        return;
      if (mutation.isPending || !window.confirm('Discard unsaved changes?')) {
        event.preventDefault();
        event.stopPropagation();
      } else setDirty(false);
    };
    const onPop = (event: PopStateEvent) => {
      if (window.location.pathname + window.location.search + window.location.hash === path) return;
      if (mutation.isPending || !window.confirm('Discard unsaved changes?')) {
        event.stopImmediatePropagation();
        window.history.pushState(window.history.state, '', path);
      } else setDirty(false);
    };
    window.addEventListener('beforeunload', guard);
    document.addEventListener('click', onClick, true);
    window.addEventListener('popstate', onPop, true);
    return () => {
      window.removeEventListener('beforeunload', guard);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', onPop, true);
    };
  }, [dirty, mutation.isPending]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...(data?.purchases ?? [])]
      .filter((p) => {
        if (status === 'recorded' && p.status !== 'RECORDED') return false;
        if (status === 'due' && (p.status === 'CANCELLED' || (p.outstandingMinor ?? 0) <= 0))
          return false;
        if (status === 'paid' && (p.status === 'CANCELLED' || p.outstandingMinor !== 0))
          return false;
        if (status === 'cancelled' && p.status !== 'CANCELLED') return false;
        if (supplier !== 'all' && p.supplierId !== supplier) return false;
        if (item !== 'all' && !p.lines.some((l) => l.inventoryItemId === item)) return false;
        const day = cairoDate(p.createdAt);
        if ((from && day < from) || (to && day > to)) return false;
        if (!q) return true;
        return [
          purchaseReference(p),
          p.supplierName,
          p.actorName,
          ...p.lines.map((l) => l.itemName),
        ].some((x) => x?.toLowerCase().includes(q));
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  }, [data?.purchases, search, status, supplier, item, from, to]);
  if (!shopId)
    return (
      <PageScaffold title="Purchasing" description="Select the shop to review actual purchases." />
    );
  if (workspace.isLoading)
    return (
      <PageScaffold title="Purchasing">
        <LoadingState title="Loading purchases" />
      </PageScaffold>
    );
  if (!data)
    return (
      <PageScaffold title="Purchasing">
        <ErrorState
          title="Purchases unavailable"
          action={
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => void workspace.refetch()}
            >
              Retry
            </button>
          }
        />
      </PageScaffold>
    );
  const pageSize = 20;
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages);
  const display = filtered.slice((current - 1) * pageSize, current * pageSize);
  const toggleSection = (next: 'purchases' | 'contacts') => {
    if (next === section || !mayLeave()) return;
    setSection(next);
    navigateTo(null);
  };
  // Cards describe all loaded authorized records, not just the current list filter.
  // Partial history stays explicitly scoped; never label a page sum as a full-shop total.
  const recorded = data.purchases.filter((p) => p.status === 'RECORDED');
  const purchaseValue = sumKnown(recorded, 'totalMinor');
  const outstanding = sumKnown(recorded, 'outstandingMinor');
  const returnedValue = recorded.reduce((total, p) => {
    const next = total + (p.returnedMinor ?? 0);
    return Number.isSafeInteger(next) ? next : NaN;
  }, 0);
  const grossPurchaseValue = purchaseValue + returnedValue;
  const unknownPayments = recorded.filter((p) => p.outstandingMinor === null).length;
  const loaded = data.truncated ? ' (loaded)' : '';
  const metricMoney = (value: number) =>
    Number.isSafeInteger(value) ? purchaseMoney(value) : null;
  function selectMetric(target: 'recorded' | 'due' | 'value') {
    if (!mayLeave()) return;
    setSearch('');
    setSupplier('all');
    setItem('all');
    setFrom('');
    setTo('');
    setPage(1);
    // The value inspector shows the same contributing records as its summary.
    setStatus(target === 'due' ? 'due' : 'recorded');
    setFiltersOpen(false);
    navigateTo(target === 'value' ? VALUE : null);
  }
  const list = (
    <section className="direct-purchasing-list" aria-label="Purchases">
      <AdminMetricStrip
        label="Purchasing summary"
        compact
        className="direct-purchase-metrics"
        metrics={[
          {
            id: 'recorded',
            label: `Recorded purchases${loaded}`,
            value: recorded.length,
            onSelect: () => selectMetric('recorded'),
            selected:
              status === 'recorded' &&
              selectedId !== VALUE &&
              !search.trim() &&
              supplier === 'all' &&
              item === 'all' &&
              !from &&
              !to,
          },
          {
            id: 'value',
            label: `Purchase value${loaded}`,
            value: metricMoney(purchaseValue),
            onSelect: () => selectMetric('value'),
            selected: selectedId === VALUE,
          },
          {
            id: 'due',
            label: `Outstanding${unknownPayments > 0 ? ' (known)' : ''}${loaded}`,
            value:
              unknownPayments > 0 && unknownPayments === recorded.length
                ? null
                : metricMoney(outstanding),
            onSelect: () => selectMetric('due'),
            selected:
              status === 'due' &&
              !search.trim() &&
              supplier === 'all' &&
              item === 'all' &&
              !from &&
              !to,
          },
        ]}
      />
      <div className="direct-purchase-directory">
        <div className="direct-purchase-search">
          <label className="admin-field">
            <input
              type="search"
              aria-label="Search purchases"
              value={search}
              onChange={(e) => setSearch(e.currentTarget.value)}
              placeholder="Search purchases"
            />
          </label>
          <button
            type="button"
            className={`admin-secondary-button direct-filter-button${filterCount ? ' is-selected' : ''}`}
            aria-expanded={filtersOpen}
            aria-controls={filterId}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <SlidersHorizontal size={16} aria-hidden="true" /> Filters
            {filterCount ? ` (${filterCount})` : ''}
          </button>
        </div>
        <div id={filterId} className="direct-purchase-filters" hidden={!filtersOpen}>
          <label className="admin-field">
            <span>Payment status</span>
            <select value={status} onChange={(e) => setStatus(e.currentTarget.value)}>
              <option value="all">All records</option>
              <option value="recorded">Recorded</option>
              <option value="paid">Paid</option>
              <option value="due">Outstanding</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </label>
          <label className="admin-field">
            <span>Supplier</span>
            <select value={supplier} onChange={(e) => setSupplier(e.currentTarget.value)}>
              <option value="all">All suppliers</option>
              {data.suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="admin-field">
            <span>Inventory item</span>
            <select value={item} onChange={(e) => setItem(e.currentTarget.value)}>
              <option value="all">All items</option>
              {data.inventoryItems.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
          </label>
          <label className="admin-field">
            <span>From</span>
            <input type="date" value={from} onChange={(e) => setFrom(e.currentTarget.value)} />
          </label>
          <label className="admin-field">
            <span>To</span>
            <input
              type="date"
              value={to}
              min={from || undefined}
              onChange={(e) => setTo(e.currentTarget.value)}
            />
          </label>
        </div>
        <div className="direct-list-toolbar">
          <span>
            {filtered.length} matching records{data.truncated ? ' (recent records)' : ''}
          </span>
          {item !== 'all' && (
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => chooseRecord(ITEM_PREFIX + item)}
            >
              Item price history
            </button>
          )}
          {(filterCount > 0 || search.trim()) && (
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => {
                setSearch('');
                setStatus('all');
                setSupplier('all');
                setItem('all');
                setFrom('');
                setTo('');
              }}
            >
              Clear filters
            </button>
          )}
        </div>
        <div className="direct-list-header" aria-hidden="true">
          <span>Purchase</span>
          <span>Supplier</span>
          <span>Recorded by</span>
          <span>Total</span>
          <span>Status</span>
        </div>
        {display.map((p) => (
          <button
            type="button"
            key={p.id}
            className={`direct-purchase-row ${selectedId === p.id ? 'is-selected' : ''}`}
            aria-current={selectedId === p.id ? 'true' : undefined}
            onClick={() => chooseRecord(p.id)}
          >
            <span className="direct-purchase-row__record">
              <strong>{purchaseReference(p)}</strong>
              <small>{purchaseDate(p.createdAt)}</small>
            </span>
            <span className="direct-purchase-row__parties">
              <span className="direct-purchase-row__supplier">
                {p.supplierName ?? 'No supplier'}
              </span>
              <span className="direct-purchase-row__actor">
                {p.actorName}
                <small>{p.actorKind === 'OPERATIONS' ? 'Operations' : 'Admin'}</small>
              </span>
            </span>
            <strong className="direct-purchase-row__amount">{purchaseMoney(p.totalMinor)}</strong>
            <span
              className={`direct-status ${p.status === 'CANCELLED' ? 'is-cancelled' : (p.outstandingMinor ?? 0) > 0 ? 'is-due' : p.paymentKnown === false ? '' : 'is-paid'}`}
            >
              {paymentLabel(p)}
            </span>
          </button>
        ))}
        {!display.length && (
          <EmptyState
            title="No matching purchases"
            description="Record an actual purchase or adjust the filters."
          />
        )}
        {pages > 1 && (
          <div className="direct-pager">
            <button
              type="button"
              className="admin-secondary-button"
              disabled={current === 1}
              onClick={() => setPage(current - 1)}
            >
              Previous
            </button>
            <span>
              Page {current} of {pages}
            </span>
            <button
              type="button"
              className="admin-secondary-button"
              disabled={current === pages}
              onClick={() => setPage(current + 1)}
            >
              Next
            </button>
          </div>
        )}
        {workspace.isFetchNextPageError && (
          <p role="alert" className="admin-inline-error">
            Earlier purchases could not load. Retry below.
          </p>
        )}
        {workspace.hasNextPage && (
          <div className="direct-pager">
            <button
              type="button"
              className="admin-secondary-button"
              disabled={workspace.isFetchingNextPage}
              onClick={() => void workspace.fetchNextPage()}
            >
              {workspace.isFetchingNextPage ? 'Loading…' : 'Load earlier purchases'}
            </button>
          </div>
        )}
        {data.truncated && !workspace.hasNextPage && (
          <p className="direct-muted direct-list-footer">
            Showing recent records. Earlier records remain stored.
          </p>
        )}
      </div>
    </section>
  );
  const detail =
    selectedId === VALUE ? (
      <section className="direct-purchase-detail" aria-label="Purchase value summary">
        <header className="direct-detail-header">
          <h2>Purchase value</h2>
          <p>
            {recorded.length} {data.truncated ? 'loaded ' : ''}recorded{' '}
            {recorded.length === 1 ? 'purchase' : 'purchases'}
          </p>
        </header>
        <dl className="direct-detail-facts">
          <div>
            <dt>Original purchase value</dt>
            <dd>{metricMoney(grossPurchaseValue) ?? 'Unavailable'}</dd>
          </div>
          <div>
            <dt>Supplier returns</dt>
            <dd>{metricMoney(returnedValue) ?? 'Unavailable'}</dd>
          </div>
          <div>
            <dt>Net purchase value</dt>
            <dd>{metricMoney(purchaseValue) ?? 'Unavailable'}</dd>
          </div>
        </dl>
        <button
          type="button"
          className="admin-secondary-button"
          onClick={() => selectMetric('recorded')}
        >
          View recorded purchases
        </button>
      </section>
    ) : selectedId === NEW && canCreate ? (
      <DirectPurchaseForm
        shopId={shopId}
        items={data.inventoryItems}
        suppliers={data.suppliers}
        owner={owner}
        canAddItem={canSeeInventory && principal.permissions.includes('purchasing.manage')}
        pending={mutation.isPending}
        error={error}
        onDirty={setDirty}
        onCancel={() => chooseRecord(null)}
        onRefreshItems={() => void workspace.refetch()}
        onSave={(input) =>
          mutation.mutate(
            { type: 'purchase.create', input },
            {
              onSuccess: (r) => {
                setDirty(false);
                navigateTo('purchaseId' in r && r.purchaseId ? r.purchaseId : null);
              },
            },
          )
        }
      />
    ) : selectedItem ? (
      <section className="direct-purchase-detail">
        <h2>{selectedItem.name}</h2>
        <DirectItemPurchaseHistory shopId={shopId} itemId={selectedItem.id} />
      </section>
    ) : selected ? (
      <DirectPurchaseDetail
        key={selected.id}
        purchase={selected}
        owner={owner}
        pending={mutation.isPending}
        error={error}
        onResetError={mutation.reset}
        onPay={(amount, source, done) =>
          mutation.mutate(
            {
              type: 'purchase.pay',
              input: { purchaseId: selected.id, amountMinor: amount, paidFrom: source },
            },
            { onSuccess: done },
          )
        }
        onReturn={(input, done) =>
          mutation.mutate({ type: 'purchase.return', input }, { onSuccess: done })
        }
        onCancel={(reason, done) =>
          mutation.mutate(
            { type: 'purchase.cancel', input: { purchaseId: selected.id, reason } },
            { onSuccess: done },
          )
        }
      />
    ) : needsExact && exact.isLoading ? (
      <LoadingState title="Loading purchase" />
    ) : (
      <EmptyState title="Purchase unavailable" description="Select a record from the list." />
    );
  return (
    <PageScaffold
      title="Purchasing"
      className="direct-purchasing-page"
      primaryAction={
        section === 'purchases' && canCreate && selectedId !== NEW ? (
          <button
            className="admin-primary-button direct-record-button"
            type="button"
            onClick={() => chooseRecord(NEW)}
          >
            <Plus size={18} /> Record purchase
          </button>
        ) : null
      }
    >
      <AdminTabs
        label="Purchasing sections"
        value={section}
        onChange={toggleSection}
        tabs={[
          {
            id: 'purchases',
            label: 'Purchases',
            content: (
              <ResponsiveMasterDetail
                {...panel}
                className="direct-purchasing-master"
                listLabel="Purchases"
                detailLabel="Purchase details"
                list={list}
                detail={detail}
                detailActive={selectedId !== null}
                backHref={BASE}
                onClosePanel={() => {
                  if (mayLeave()) panel.onClosePanel();
                }}
                onSelectTab={(id) => {
                  if (id === selectedId || mayLeave()) panel.onSelectTab(id);
                }}
                onCloseTab={(id) => {
                  if (id !== selectedId || mayLeave()) panel.onCloseTab(id);
                }}
              />
            ),
          },
          {
            id: 'contacts',
            label: 'Contacts',
            content: (
              <PurchaseContacts
                suppliers={data.suppliers}
                purchases={data.purchases}
                {...(data.supplierBalances ? { supplierBalances: data.supplierBalances } : {})}
                owner={owner}
                {...(data.truncated === undefined ? {} : { truncated: data.truncated })}
                pending={mutation.isPending}
                error={error}
                onResetError={mutation.reset}
                onDirty={setDirty}
                onViewPurchases={(id) => {
                  setSupplier(id);
                  toggleSection('purchases');
                }}
                onSave={(existing, input, done) => {
                  if (existing) {
                    mutation.mutate(
                      {
                        type: 'supplier.update',
                        input: {
                          supplierId: existing.id,
                          expectedVersion: existing.version ?? 1,
                          payload: input,
                        },
                      },
                      { onSuccess: done },
                    );
                  } else mutation.mutate({ type: 'supplier.create', input }, { onSuccess: done });
                }}
                onDelete={(existing, done) =>
                  mutation.mutate(
                    {
                      type: 'supplier.archive',
                      input: {
                        supplierId: existing.id,
                        expectedVersion: existing.version ?? 1,
                        payload: {},
                      },
                    },
                    { onSuccess: done },
                  )
                }
              />
            ),
          },
        ]}
      />
    </PageScaffold>
  );
}
