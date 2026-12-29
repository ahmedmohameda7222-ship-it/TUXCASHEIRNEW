import type {
  CatalogCategorySummary,
  CatalogDirectPatch,
  CatalogJsonObject,
  CatalogProductDetail,
} from '@tux/admin-contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, LayoutGrid, Plus } from 'lucide-react';
import { useLocation } from 'wouter';
import { AdminApiError } from '../lib/adminApi';
import { useAdminSession } from '../auth/useAdminSession';
import { PageScaffold } from '../components/layout/PageScaffold';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import { detailIdFromPath, detailPath } from '../components/layout/detailRoute';
import { useShopScope } from '../shops/ShopScopeProvider';
import {
  CatalogDefinitionsEditor,
  type CatalogModifierDefinition,
} from './CatalogDefinitionsEditor';
import { ProductEditor, formatEgpMinor } from './ProductEditor';
import { ProductList } from './ProductList';
import { CatalogUiError, useCatalog } from './useCatalog';
import { createCatalogProductSlug } from './catalogProductSlug';
import './catalog.css';

const BASE = '/catalog/products';
type Group = {
  id: string;
  category: CatalogCategorySummary;
  label: string;
  family?: string | null;
};
type EditorTab = { resetGeneration?: number } & (
  | {
      id: string;
      kind: 'product';
      value: CatalogProductDetail;
      bundle: CatalogJsonObject;
      version: number;
      isNew: boolean;
    }
  | { id: string; kind: 'category'; value: CatalogCategorySummary; version: number; isNew: boolean }
  | {
      id: string;
      kind: 'modifier';
      value: CatalogModifierDefinition;
      version: number;
      isNew: boolean;
    }
);
const sortRows = <T extends { sortOrder: number; name: string }>(rows: readonly T[]) =>
  [...rows].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
export function catalogGroups(
  categories: readonly CatalogCategorySummary[],
  products: readonly CatalogProductDetail[],
): Group[] {
  return sortRows(categories.filter((category) => category.active)).flatMap((category) => {
    if (category.slug !== 'burgers') return [{ id: category.id, category, label: category.name }];
    const group: Group[] = [
      { id: `${category.id}:TUX`, category, label: 'TUX Burger', family: 'TUX' },
      { id: `${category.id}:TUXIFY`, category, label: 'TUXIFY', family: 'TUXIFY' },
    ];
    if (
      products.some(
        (p) =>
          p.active && p.categoryId === category.id && p.family !== 'TUX' && p.family !== 'TUXIFY',
      )
    )
      group.push({ id: `${category.id}:other`, category, label: 'Other Burgers', family: null });
    return group;
  });
}
function belongs(product: CatalogProductDetail, group: Group) {
  if (product.categoryId !== group.category.id) return false;
  if (group.family === undefined) return true;
  if (group.family === null) return !['TUX', 'TUXIFY'].includes(product.family ?? '');
  return product.family === group.family;
}
function message(error: unknown): string {
  if (error instanceof CatalogUiError) {
    if (error.code === 'stale_version')
      return 'The catalog changed in another session. Your edits are still here. Review the latest product before publishing again.';
    if (error.code === 'command_id_conflict')
      return 'The same publish request had different content. Refresh and retry.';
    if (error.code === 'catalog_category_has_products')
      return 'Move or delete its products before deleting this category.';
    if (error.code === 'catalog_product_in_use')
      return 'Remove this product from active combo options or linked extras before deleting it.';
    if (error.code === 'catalog_extra_in_use')
      return 'Remove this extra from active products before deleting it.';
    if (error.code === 'catalog_identity_changed')
      return 'This record is no longer available. Refresh the catalog.';
    if (error.code === 'image_reservation_required')
      return 'The photo reservation expired. Choose the photo again.';
  }
  return 'Publish could not be confirmed. Your edits are preserved; retry the same changes to verify the result.';
}
export function CatalogPage() {
  const { scope, principal } = useShopScope();
  if (scope.kind !== 'shop')
    return (
      <PageScaffold title="Catalog">
        <div className="admin-callout">
          <strong>Restaurant unavailable</strong>
          <span>Open a shop to edit its catalog.</span>
        </div>
      </PageScaffold>
    );
  return (
    <CatalogWorkspace
      key={JSON.stringify([
        scope.shopId,
        principal.businessId,
        principal.employeeId,
        principal.role,
        [...principal.permissions].sort(),
      ])}
      shopId={scope.shopId}
    />
  );
}
function CatalogWorkspace({ shopId }: { shopId: string }) {
  const { principal, hasUnsavedDrafts } = useShopScope();
  const session = useAdminSession();
  const catalog = useCatalog(shopId);
  const [location, navigate] = useLocation();
  const [section, setSection] = useState<'categories' | 'extras'>('categories');
  const [groupId, setGroupId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [reordering, setReordering] = useState(false);
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [navigationPending, setNavigationPending] = useState<string | null>(null);
  const approvedRoute = useRef<string | null>(null);
  const currentPath = useRef(location);
  const dirtyIds = useRef(new Set<string>());
  const pendingRef = useRef(false);
  const workspace = catalog.workspaceQuery.data;
  const groups = catalogGroups(workspace?.categories ?? [], workspace?.products ?? []);
  const group = groups.find((g) => g.id === groupId);
  const activeTab = tabs.find((t) => t.id === activeId);
  const canEdit =
    principal.permissions.includes('catalog.edit') &&
    principal.permissions.includes('catalog.publish');
  const canPrice = principal.permissions.includes('catalog.pricing');
  const fresh = workspace !== undefined && !catalog.workspaceQuery.isError;
  const canEditProduct =
    canEdit && fresh && !catalog.advancedQuery.isError && catalog.advancedBundle !== null;
  const dataReady = Boolean(workspace && catalog.advancedBundle);
  const routeProductId = detailIdFromPath(location, BASE);
  const matchingEditor = activeTab?.kind === 'product' && activeTab.value.id === routeProductId;
  const pendingRouteProduct =
    !dataReady && !matchingEditor
      ? workspace?.products.find((p) => p.active && p.id === routeProductId)
      : undefined;
  const query = search.trim().toLocaleLowerCase();
  const allProducts = sortRows((workspace?.products ?? []).filter((p) => p.active));
  const visibleGroups = groups.filter(
    (g) =>
      g.label.toLocaleLowerCase().includes(query) ||
      allProducts.some((p) => belongs(p, g) && p.name.toLocaleLowerCase().includes(query)),
  );
  const activeCategories = (workspace?.categories ?? []).filter((c) => c.active);
  const activeModifiers = catalog.modifiers.filter((m) => m.active);
  const visibleProducts = group
    ? allProducts.filter((p) => belongs(p, group) && p.name.toLocaleLowerCase().includes(query))
    : [];

  const go = useCallback(
    (path: string, replace = false) => {
      approvedRoute.current = path;
      currentPath.current = path;
      navigate(path, { replace });
    },
    [navigate],
  );
  useEffect(() => {
    function beforeUnload(event: BeforeUnloadEvent) {
      if (hasUnsavedDrafts() || pendingRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    }
    function intercept(event: MouseEvent) {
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
      const a = event.target.closest('a[href]');
      if (!a || a.hasAttribute('download') || a.getAttribute('target')) return;
      const url = new URL(a.getAttribute('href') ?? '', window.location.href);
      if (url.origin !== window.location.origin || url.pathname === currentPath.current) return;
      if (pendingRef.current) {
        event.preventDefault();
        event.stopPropagation();
        setActionError('Wait for the current publication to finish.');
        return;
      }
      if (!hasUnsavedDrafts()) return;
      event.preventDefault();
      event.stopPropagation();
      setNavigationPending(url.pathname + url.search + url.hash);
    }
    function onPopstate(event: PopStateEvent) {
      const path = window.location.pathname;
      if (path === currentPath.current) return;
      if (approvedRoute.current === path) return;
      if (
        pendingRef.current ||
        (hasUnsavedDrafts() && !window.confirm('Discard unpublished edits and leave this view?'))
      ) {
        event.stopImmediatePropagation();
        window.history.pushState(window.history.state, '', currentPath.current);
        return;
      }
      dirtyIds.current.clear();
      setTabs([]);
      setActiveId(null);
      currentPath.current = path;
    }
    document.addEventListener('click', intercept, true);
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('popstate', onPopstate, true);
    return () => {
      document.removeEventListener('click', intercept, true);
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('popstate', onPopstate, true);
    };
  }, [hasUnsavedDrafts]);

  function selectTab(id: string) {
    if (pendingRef.current) return;
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return;
    setActiveId(id);
    go(tab.kind === 'product' ? detailPath(BASE, tab.value.id) : BASE);
  }
  function openProduct(product: CatalogProductDetail, isNew = false, fromRoute = false) {
    if (pendingRef.current || !workspace || (!isNew && !product.active)) return;
    if (!catalog.advancedBundle) {
      // The list may arrive before the relationships. Keep the requested route
      // and render a loading editor rather than dropping the user's click.
      if (!fromRoute) go(detailPath(BASE, product.id));
      return;
    }
    const id = `product:${product.id}`;
    const existing = tabs.find((tab) => tab.id === id);
    if (!existing)
      setTabs((current) => [
        ...current,
        {
          id,
          kind: 'product',
          value: product,
          bundle: catalog.advancedBundle!,
          version: workspace.currentPublishVersion,
          isNew,
        },
      ]);
    setActiveId(id);
    const target = groups.find((g) => belongs(product, g));
    if (target) {
      setGroupId(target.id);
      setSection('categories');
    }
    if (!fromRoute) go(detailPath(BASE, product.id));
  }
  useEffect(() => {
    currentPath.current = location;
    if (approvedRoute.current === location) approvedRoute.current = null;
    const pid = detailIdFromPath(location, BASE);
    if (!pid || pid === 'publishing' || !dataReady) return;
    if (activeId === `product:${pid}`) return;
    if (tabs.some((t) => t.id === `product:${pid}`)) {
      setActiveId(`product:${pid}`);
      return;
    }
    const product = workspace?.products.find((p) => p.active && p.id === pid);
    if (product) openProduct(product, false, true);
    else {
      setActionError('This product is not available in the selected shop.');
      go(BASE, true);
    }
    // The route, loading state and active ID are the external inputs. openProduct captures the current authoritative snapshot.
  }, [location, dataReady, activeId]);

  function openDefinition(
    kind: 'category' | 'modifier',
    record?: CatalogCategorySummary | CatalogModifierDefinition,
  ) {
    if (pendingRef.current || !workspace) return;
    const id = record?.id ?? crypto.randomUUID();
    const row =
      record ??
      (kind === 'category'
        ? {
            id,
            shopId,
            name: '',
            description: null,
            slug: `category-${id}`,
            sortOrder: Math.max(-10, ...workspace.categories.map((c) => c.sortOrder)) + 10,
            active: true,
          }
        : {
            id,
            shopId,
            name: '',
            priceMinor: 0,
            sortOrder: Math.max(-10, ...catalog.modifiers.map((m) => m.sortOrder)) + 10,
            active: true,
          });
    const key = `${kind}:${id}`;
    if (!tabs.some((t) => t.id === key)) {
      const tab: EditorTab =
        kind === 'category'
          ? {
              id: key,
              kind,
              value: row as CatalogCategorySummary,
              version: workspace.currentPublishVersion,
              isNew: !record,
            }
          : {
              id: key,
              kind,
              value: row as CatalogModifierDefinition,
              version: workspace.currentPublishVersion,
              isNew: !record,
            };
      setTabs((current) => [...current, tab]);
    }
    setActiveId(key);
    go(BASE);
  }
  function newProduct() {
    if (!workspace || !group || !canEditProduct || !canPrice) return;
    const id = crypto.randomUUID();
    const value: CatalogProductDetail = {
      id,
      shopId,
      categoryId: group.category.id,
      slug: createCatalogProductSlug(id),
      name: '',
      description: null,
      priceMinor: 0,
      imageKey: null,
      family: group.family ?? (group.category.slug === 'burgers' ? 'TUX' : null),
      bestSeller: false,
      active: true,
      soldOut: false,
      isCombo: false,
      sortOrder:
        Math.max(
          -10,
          ...allProducts.filter((p) => p.categoryId === group.category.id).map((p) => p.sortOrder),
        ) + 10,
    };
    openProduct(value, true);
  }
  function exitTab(id: string, confirmed = false) {
    if (pendingRef.current && !confirmed) {
      setActionError('Wait for publication to finish.');
      return;
    }
    if (
      !confirmed &&
      dirtyIds.current.has(id) &&
      !window.confirm('Discard unpublished edits in this tab?')
    )
      return;
    dirtyIds.current.delete(id);
    const remaining = tabs.filter((t) => t.id !== id);
    setTabs(remaining);
    if (activeId === id) {
      const next = remaining.at(-1);
      setActiveId(next?.id ?? null);
      go(next?.kind === 'product' ? detailPath(BASE, next.value.id) : BASE, true);
    }
  }
  function closePanel() {
    if (pendingRef.current) {
      setActionError('Wait for publication to finish.');
      return;
    }
    if (dirtyIds.current.size && !window.confirm('Discard unpublished edits in open tabs?')) return;
    dirtyIds.current.clear();
    setTabs([]);
    setActiveId(null);
    go(BASE, true);
  }
  const dirty = useCallback((id: string, value: boolean) => {
    if (value) dirtyIds.current.add(id);
    else dirtyIds.current.delete(id);
  }, []);
  function reloadExistingTab(tab: EditorTab) {
    if (
      !workspace ||
      !catalog.advancedBundle ||
      pendingRef.current ||
      tab.isNew ||
      !fresh ||
      catalog.advancedQuery.isError
    )
      return;
    if (
      dirtyIds.current.has(tab.id) &&
      !window.confirm(
        'Replace this tab with the latest published values? Your unpublished edits in this tab will be discarded.',
      )
    )
      return;
    const common = {
      version: workspace.currentPublishVersion,
      resetGeneration: (tab.resetGeneration ?? 0) + 1,
    };
    let replacement: EditorTab | undefined;
    if (tab.kind === 'product') {
      const current = workspace.products.find((p) => p.active && p.id === tab.value.id);
      if (current)
        replacement = { ...tab, ...common, value: current, bundle: catalog.advancedBundle };
    } else if (tab.kind === 'category') {
      const current = workspace.categories.find((p) => p.active && p.id === tab.value.id);
      if (current) replacement = { ...tab, ...common, value: current };
    } else {
      const current = activeModifiers.find((p) => p.id === tab.value.id);
      if (current) replacement = { ...tab, ...common, value: current };
    }
    if (!replacement) {
      setActionError('This record no longer exists in the current catalog.');
      return;
    }
    dirtyIds.current.delete(tab.id);
    setTabs((current) =>
      current.map((existing) => (existing.id === tab.id ? replacement! : existing)),
    );
  }
  async function publish(tab: EditorTab, patch: CatalogDirectPatch) {
    if (pendingRef.current) throw new Error('Another catalog publication is in progress.');
    if (
      !canEdit ||
      !fresh ||
      !dataReady ||
      catalog.advancedQuery.isError ||
      tab.version !== workspace?.currentPublishVersion
    )
      throw new Error('Review the current catalog before publishing. Your edits are preserved.');
    pendingRef.current = true;
    setPendingId(tab.id);
    setNotice(null);
    setActionError(null);
    try {
      const result = await catalog.publish.mutateAsync({ patch, expectedVersion: tab.version });
      // This response proves this individual patch committed. Any unrelated
      // tab based on exactly the previous version can advance only if its
      // record/relationships were not edited by this same product publication.
      const remaining = tabs
        .filter((t) => t.id !== tab.id)
        .map((t) =>
          patch.kind === 'product' &&
          t.kind === 'product' &&
          t.value.id !== patch.product.id &&
          t.version === tab.version &&
          result.publishVersion === tab.version + 1
            ? { ...t, version: result.publishVersion }
            : t,
        );
      dirtyIds.current.delete(tab.id);
      setTabs(remaining);
      const next = remaining.find((t) => t.id === activeId && t.id !== tab.id) ?? remaining.at(-1);
      setActiveId(next?.id ?? null);
      go(next?.kind === 'product' ? detailPath(BASE, next.value.id) : BASE, true);
      if (patch.kind === 'category' && tab.isNew) {
        setGroupId(patch.definition.id);
        setSection('categories');
      }
      if (
        patch.kind === 'delete' &&
        patch.entity === 'category' &&
        group?.category.id === patch.id
      ) {
        setGroupId(null);
        setSection('categories');
      }
      setNotice(
        patch.kind === 'delete'
          ? 'Deleted from the live catalog.'
          : 'Published. The catalog is updating across Menu and Operations.',
      );
    } catch (error) {
      if (error instanceof CatalogUiError && error.code === 'stale_version')
        void catalog.workspaceQuery.refetch();
      throw new Error(message(error), { cause: error });
    } finally {
      pendingRef.current = false;
      setPendingId(null);
    }
  }
  async function reorder(
    scope: 'products' | 'categories' | 'modifiers',
    id: string,
    direction: -1 | 1,
  ) {
    if (!workspace || pendingRef.current) return;
    let ids: string[];
    let categoryId: string | undefined;
    if (scope === 'products') {
      if (!group) return;
      categoryId = group.category.id;
      const groupProducts = allProducts.filter((p) => belongs(p, group));
      const ordered = groupProducts.map((p) => p.id);
      const index = ordered.indexOf(id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= ordered.length) return;
      [ordered[index], ordered[target]] = [ordered[target]!, ordered[index]!];
      let offset = 0;
      ids = sortRows(workspace.products)
        .filter((p) => p.categoryId === categoryId)
        .map((p) => (p.active && belongs(p, group) ? ordered[offset++]! : p.id));
    } else {
      const rows = sortRows<{ id: string; name: string; sortOrder: number; active: boolean }>(
        scope === 'categories' ? workspace.categories : catalog.modifiers,
      );
      const ordered = rows.filter((row) => row.active).map((row) => row.id);
      const index = ordered.indexOf(id),
        target = index + direction;
      if (index < 0 || target < 0 || target >= ordered.length) return;
      [ordered[index], ordered[target]] = [ordered[target]!, ordered[index]!];
      let offset = 0;
      ids = rows.map((row) => (row.active ? ordered[offset++]! : row.id));
    }
    pendingRef.current = true;
    setPendingId('reorder');
    setActionError(null);
    try {
      await catalog.publish.mutateAsync({
        expectedVersion: workspace.currentPublishVersion,
        patch: {
          kind: 'reorder',
          collection: scope,
          orderedIds: ids,
          ...(categoryId ? { categoryId } : {}),
        },
      });
      setNotice('Order published.');
    } catch (error) {
      setActionError(message(error));
    } finally {
      pendingRef.current = false;
      setPendingId(null);
    }
  }
  async function uploadPhoto(tab: Extract<EditorTab, { kind: 'product' }>, file: File) {
    if (session.state.status !== 'authenticated') throw new Error('Session required');
    const response = await fetch('/api/admin/catalog-image', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': file.type,
        'x-tux-admin-csrf': session.state.session.csrfToken,
        'x-tux-catalog-shop-id': shopId,
        'x-tux-catalog-product-id': tab.value.id,
        ...(tab.isNew ? { 'x-tux-catalog-new-product': 'true' } : {}),
      },
      body: file,
    });
    if (!response.ok) throw new Error('Image upload failed');
    const result = (await response.json()) as { imageKey?: unknown; publicUrl?: unknown };
    if (typeof result.imageKey !== 'string' || typeof result.publicUrl !== 'string')
      throw new Error('Invalid image upload');
    return { imageKey: result.imageKey, publicUrl: result.publicUrl };
  }
  const denied = [catalog.workspaceQuery.error, catalog.advancedQuery.error].some(
    (error) => error instanceof AdminApiError && [401, 403, 404].includes(error.status),
  );
  if (denied)
    return (
      <PageScaffold title="Catalog">
        <div role="alert" className="admin-callout">
          Catalog access unavailable.{' '}
          <button
            className="admin-secondary-button"
            onClick={() => {
              void catalog.workspaceQuery.refetch();
              void catalog.advancedQuery.refetch();
            }}
          >
            Retry
          </button>
        </div>
      </PageScaffold>
    );
  if (!workspace)
    return (
      <PageScaffold title="Catalog">
        {catalog.workspaceQuery.isError ? (
          <div className="admin-callout" role="alert">
            <strong>Catalog could not load</strong>
            <button
              className="admin-secondary-button"
              onClick={() => void catalog.workspaceQuery.refetch()}
            >
              Retry
            </button>
          </div>
        ) : (
          <div
            className="admin-catalog-category-grid"
            aria-busy="true"
            aria-label="Loading catalog"
          >
            {Array.from({ length: 6 }, (_, i) => (
              <span className="admin-catalog-category-skeleton" key={i} />
            ))}
          </div>
        )}
      </PageScaffold>
    );

  const selectSection = (value: 'categories' | 'extras') => {
    setSection(value);
    setGroupId(null);
    setSearch('');
    setReordering(false);
  };
  const list = (
    <PageScaffold
      title="Catalog"

      primaryAction={
        canEdit && fresh ? (
          <button
            className={activeTab ? 'admin-secondary-button' : 'admin-primary-button'}
            type="button"
            disabled={
              pendingId !== null ||
              (section === 'extras'
                ? !canPrice || !catalog.advancedBundle
                : group
                  ? !canEditProduct || !canPrice
                  : !dataReady)
            }
            onClick={() =>
              section === 'extras'
                ? openDefinition('modifier')
                : group
                  ? newProduct()
                  : openDefinition('category')
            }
          >
            <Plus size={18} aria-hidden="true" />
            {section === 'extras' ? 'Add extra' : group ? 'Add product' : 'Add category'}
          </button>
        ) : null
      }
    >
      <div className="admin-catalog-segments" aria-label="Catalog sections">
        <button
          type="button"
          aria-pressed={section === 'categories'}
          onClick={() => selectSection('categories')}
        >
          Categories
        </button>
        <button
          type="button"
          aria-pressed={section === 'extras'}
          onClick={() => selectSection('extras')}
        >
          Extras
        </button>
      </div>
      {catalog.workspaceQuery.isError ? (
        <div className="admin-catalog-notice" role="alert">
          Could not refresh the catalog. Showing last confirmed data.{' '}
          <button
            className="admin-secondary-button"
            onClick={() => void catalog.workspaceQuery.refetch()}
          >
            Retry
          </button>
        </div>
      ) : null}
      {catalog.advancedQuery.isError ? (
        <div className="admin-catalog-notice" role="alert">
          Recipes and extras could not refresh.{' '}
          <button
            className="admin-secondary-button"
            onClick={() => void catalog.advancedQuery.refetch()}
          >
            Retry
          </button>
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="admin-catalog-notice">
          {notice}
        </p>
      ) : null}
      {actionError ? (
        <p role="alert" className="admin-inline-error">
          {actionError}
        </p>
      ) : null}
      {workspace.drafts.some((d) => d.status === 'DRAFT') ? (
        <div className="admin-catalog-notice">
          Earlier unpublished changes are preserved separately.{' '}
          <button
            type="button"
            className="admin-secondary-button"
            onClick={() => {
              if (!hasUnsavedDrafts()) go(BASE + '/publishing');
              else setNavigationPending(BASE + '/publishing');
            }}
          >
            Review old saved changes
          </button>
        </div>
      ) : null}
      {section === 'categories' && group ? (
        <div className="admin-catalog-category-header">
          <button
            className="admin-catalog-text-button"
            type="button"
            onClick={() => {
              setGroupId(null);
              setSearch('');
              setReordering(false);
            }}
          >
            <ArrowLeft size={17} aria-hidden="true" />
            All categories
          </button>
          <div className="admin-catalog-category-heading">
            <h2>{group.label}</h2>
            <div className="admin-inline-actions">
              {canEdit && fresh ? (
                <button
                  type="button"
                  className="admin-secondary-button"
                  disabled={pendingId !== null}
                  onClick={() => openDefinition('category', group.category)}
                >
                  Edit category
                </button>
              ) : null}
              {canEdit && fresh && allProducts.filter((p) => belongs(p, group)).length > 1 ? (
                <button
                  type="button"
                  className="admin-secondary-button"
                  onClick={() => {
                    setSearch('');
                    setReordering(!reordering);
                  }}
                >
                  {reordering ? 'Done' : 'Reorder'}
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
      <div className="admin-catalog-search-row">
        <label className="admin-field admin-catalog-search">
          <span className="sr-only">
            Search {section === 'extras' ? 'extras' : group ? 'products' : 'catalog'}
          </span>
          <input
            type="search"
            value={search}
            disabled={reordering}
            onChange={(e) => setSearch(e.currentTarget.value)}
            placeholder={
              section === 'extras'
                ? 'Search extras'
                : group
                  ? 'Search products'
                  : 'Search categories or products'
            }
          />
        </label>
        {canEdit &&
        fresh &&
        !group &&
        (section === 'extras' ? activeModifiers.length > 1 : activeCategories.length > 1) ? (
          <button
            type="button"
            className="admin-secondary-button"
            onClick={() => {
              setSearch('');
              setReordering(!reordering);
            }}
          >
            {reordering ? 'Done' : 'Reorder'}
          </button>
        ) : null}
      </div>
      {section === 'extras' ? (
        catalog.advancedBundle ? (
          <div className="admin-catalog-list">
            <div className="admin-catalog-list__columns admin-catalog-extra-columns">
              <span>Extra</span>
              <span>Price</span>
              <span>Status</span>
              <span />
            </div>
            {sortRows(activeModifiers)
              .filter((m) => m.name.toLocaleLowerCase().includes(query))
              .map((m, index, rows) => (
                <div className="admin-catalog-product-line" key={m.id}>
                  <button
                    className={`admin-product-row admin-catalog-extra-row${activeId === `modifier:${m.id}` ? ' is-selected' : ''}`}
                    type="button"
                    onClick={() => openDefinition('modifier', m)}
                  >
                    <strong>{m.name}</strong>
                    <strong>EGP {formatEgpMinor(m.priceMinor)}</strong>
                    <span className="admin-status-pill">Available</span>
                    <ChevronRight size={18} aria-hidden="true" />
                  </button>
                  {reordering ? (
                    <div className="admin-catalog-reorder">
                      <button
                        className="admin-icon-button"
                        disabled={index === 0 || pendingId !== null}
                        aria-label={`Move up ${m.name}`}
                        onClick={() => void reorder('modifiers', m.id, -1)}
                      >
                        ↑
                      </button>
                      <button
                        className="admin-icon-button"
                        disabled={index === rows.length - 1 || pendingId !== null}
                        aria-label={`Move down ${m.name}`}
                        onClick={() => void reorder('modifiers', m.id, 1)}
                      >
                        ↓
                      </button>
                    </div>
                  ) : null}
                </div>
              ))}
            {activeModifiers.filter((m) => m.name.toLocaleLowerCase().includes(query)).length ===
            0 ? (
              <p className="admin-catalog-empty-recipe">No extras found.</p>
            ) : null}
          </div>
        ) : (
          <p role="status">Loading extras…</p>
        )
      ) : group ? (
        <ProductList
          products={visibleProducts}
          selectedProductId={activeTab?.kind === 'product' ? activeTab.value.id : null}
          onSelectProduct={(id) => {
            const p = allProducts.find((v) => v.id === id);
            if (p) openProduct(p);
          }}
          reordering={reordering}
          onMove={(id, direction) => void reorder('products', id, direction)}
        />
      ) : (
        <div className="admin-catalog-category-grid">
          {visibleGroups.map((g) => {
            const n = allProducts.filter((p) => belongs(p, g) && p.active).length;
            const i = sortRows(activeCategories).findIndex((c) => c.id === g.category.id);
            return (
              <div key={g.id} className="admin-catalog-category-wrap">
                <button
                  type="button"
                  className="admin-catalog-category"
                  onClick={() => {
                    setGroupId(g.id);
                    setSearch('');
                    setReordering(false);
                  }}
                >
                  <span className="admin-catalog-category__icon">
                    <LayoutGrid size={24} aria-hidden="true" />
                  </span>
                  <span className="admin-catalog-category__text">
                    <strong>{g.label}</strong>
                    <small>
                      {n} {n === 1 ? 'product' : 'products'}
                    </small>
                  </span>
                  <ChevronRight size={18} aria-hidden="true" />
                </button>
                {reordering && (!g.family || g.family === 'TUX') ? (
                  <div className="admin-catalog-reorder">
                    <button
                      className="admin-icon-button"
                      disabled={i === 0 || pendingId !== null}
                      aria-label={`Move up ${g.category.name}`}
                      onClick={() => void reorder('categories', g.category.id, -1)}
                    >
                      ↑
                    </button>
                    <button
                      className="admin-icon-button"
                      disabled={i === activeCategories.length - 1 || pendingId !== null}
                      aria-label={`Move down ${g.category.name}`}
                      onClick={() => void reorder('categories', g.category.id, 1)}
                    >
                      ↓
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
          {visibleGroups.length === 0 && query ? (
            <div className="admin-catalog-no-results" role="status">
              <strong>No matching categories or products</strong>
              <button
                type="button"
                className="admin-secondary-button"
                onClick={() => setSearch('')}
              >
                Clear search
              </button>
            </div>
          ) : groups.length === 0 ? (
            <p className="admin-catalog-empty-recipe">Add your first category to start the menu.</p>
          ) : null}
        </div>
      )}
    </PageScaffold>
  );

  return (
    <>
      <ResponsiveMasterDetail
        anchoredPanel
        className="admin-catalog-master-detail"
        listLabel="Catalog"
        detailLabel="Catalog editor"
        detailActive={Boolean(activeTab || pendingRouteProduct)}
        backHref={BASE}
        list={list}
        onClosePanel={closePanel}
        tabs={tabs.map((t) => ({
          id: t.id,
          label: t.value.name || `New ${t.kind === 'modifier' ? 'extra' : t.kind}`,
        }))}
        activeTabId={activeId}
        onSelectTab={selectTab}
        onCloseTab={exitTab}
        detail={
          <div className="admin-catalog-editor-tabs">
            {pendingRouteProduct ? (
              <div
                className="admin-catalog-editor__content"
                aria-busy={!catalog.advancedQuery.isError}
              >
                <header className="admin-catalog-editor__heading">
                  <h2>{pendingRouteProduct.name}</h2>
                </header>
                {catalog.advancedQuery.isError ? (
                  <div className="admin-callout" role="alert">
                    Product details could not load.
                    <button
                      type="button"
                      className="admin-secondary-button"
                      onClick={() => void catalog.advancedQuery.refetch()}
                    >
                      Retry
                    </button>
                  </div>
                ) : (
                  <div role="status" className="admin-catalog-notice">
                    Loading product details…
                  </div>
                )}
              </div>
            ) : null}
            {tabs.map((tab) => (
              <div
                key={`${tab.id}:${tab.resetGeneration ?? 0}`}
                hidden={tab.id !== activeId || Boolean(pendingRouteProduct)}
              >
                {tab.isNew && workspace.currentPublishVersion !== tab.version ? (
                  <div className="admin-catalog-notice" role="status">
                    Catalog changed while creating this item. Close and reopen to review the current
                    values before publishing.
                  </div>
                ) : null}
                {!tab.isNew && workspace.currentPublishVersion !== tab.version ? (
                  <div className="admin-catalog-notice" role="status">
                    A newer catalog version is available. Your edits are preserved.
                    <button
                      className="admin-secondary-button"
                      type="button"
                      disabled={
                        !dataReady || !fresh || catalog.advancedQuery.isError || pendingId !== null
                      }
                      onClick={() => reloadExistingTab(tab)}
                    >
                      Reload latest values
                    </button>
                  </div>
                ) : null}
                {tab.kind === 'product' ? (
                  <ProductEditor
                    product={tab.value}
                    categories={activeCategories}
                    canEdit={canEditProduct && tab.version === workspace.currentPublishVersion}
                    canPrice={canPrice}
                    busy={pendingId === tab.id || Boolean(pendingId && pendingId !== tab.id)}
                    isNew={tab.isNew}
                    advancedBundle={tab.bundle}
                    onDirtyChange={(value) => dirty(tab.id, value)}
                    onCancel={() => exitTab(tab.id)}
                    onDelete={() =>
                      publish(tab, { kind: 'delete', entity: 'product', id: tab.value.id })
                    }
                    onUploadImage={(file) => uploadPhoto(tab, file)}
                    onPublish={(value) =>
                      publish(tab, {
                        kind: 'product',
                        create: tab.isNew,
                        product: value.product,
                        ...(value.advanced ? { advanced: value.advanced } : {}),
                      })
                    }
                  />
                ) : (
                  <CatalogDefinitionsEditor
                    collection={tab.kind === 'category' ? 'categories' : 'modifiers'}
                    definition={tab.value}
                    isNew={tab.isNew}
                    canEdit={
                      canEdit &&
                      fresh &&
                      dataReady &&
                      !catalog.advancedQuery.isError &&
                      tab.version === workspace.currentPublishVersion &&
                      (tab.kind === 'category' || canPrice)
                    }
                    busy={pendingId !== null}
                    onDirtyChange={(value) => dirty(tab.id, value)}
                    onPublish={(patch) => publish(tab, patch)}
                    onCancel={() => exitTab(tab.id)}
                  />
                )}
              </div>
            ))}
          </div>
        }
      />
      {navigationPending && (
        <div className="modal-backdrop" role="presentation">
          <section
            className="switch-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Discard unsaved product edits?"
          >
            <h2>Discard unpublished edits?</h2>
            <p>Your edits are not live yet.</p>
            <div className="drawer-footer">
              <button className="admin-secondary-button" onClick={() => setNavigationPending(null)}>
                Stay
              </button>
              <button
                className="admin-destructive-button"
                onClick={() => {
                  const target = navigationPending;
                  dirtyIds.current.clear();
                  setTabs([]);
                  setActiveId(null);
                  setNavigationPending(null);
                  go(target);
                }}
              >
                Discard and leave
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
