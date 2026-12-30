import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  CatalogCancelScheduleResult,
  CatalogJsonObject,
  CatalogJsonValue,
  CatalogProductDetail,
  CatalogPublishingWorkspace,
  CatalogPricePublishRequestResult,
  CatalogWorkspace,
  CatalogDirectPatch,
  CatalogDirectPublishResult,
} from '@tux/admin-contracts';
import { useMemo } from 'react';

import { useAdminSession } from '../auth/useAdminSession';
import { adminFetch } from '../lib/adminApi';
import { catalogDefinitionsFromBundle } from './catalogDefinitionsDraft';
import { createRetainedCommandIds } from '../lib/retainedCommandIds';

export class CatalogUiError extends Error {
  constructor(
    readonly code: string,
    readonly currentVersion?: number,
  ) {
    super(code);
    this.name = 'CatalogUiError';
  }
}

function catalogQueryKey(shopId: string) {
  return ['admin', 'catalog', shopId] as const;
}

function catalogPublishingQueryKey(shopId: string) {
  return ['admin', 'catalog', shopId, 'publishing'] as const;
}

function isJsonObject(value: CatalogJsonValue | undefined): value is CatalogJsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// A partial HTTP 200 must not become an empty relationship replacement on publish.
// The editor submits complete per-product relations, not a scalar-only patch.
function requireAdvancedCollection(value: CatalogJsonValue | undefined): CatalogJsonObject[] {
  if (
    !Array.isArray(value) ||
    value.some((row) => !isJsonObject(row) || typeof row.shopId !== 'string')
  )
    throw new CatalogUiError('catalog_bundle_invalid');
  return value as CatalogJsonObject[];
}
function requireCompleteAdvancedBundle(
  bundle: CatalogJsonObject,
  shopId: string,
  products: readonly CatalogProductDetail[],
): void {
  if (!isJsonObject(bundle.snapshot) || bundle.snapshot.shopId !== shopId)
    throw new CatalogUiError('catalog_bundle_invalid');
  const scoped = (value: CatalogJsonValue | undefined) =>
    requireAdvancedCollection(value).filter((row) => row.shopId === shopId);
  const modifiers = scoped(bundle.snapshot.modifiers);
  const inventory = scoped(bundle.inventoryItems);
  const recipes = scoped(bundle.snapshot.recipeLines);
  const links = scoped(bundle.snapshot.productModifierLinks);
  const combos = scoped(bundle.snapshot.comboBeverageOptions);
  const id = (v: CatalogJsonValue | undefined): v is string =>
    typeof v === 'string' && v.trim().length > 0;
  const integer = (v: CatalogJsonValue | undefined, min: number): v is number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
  const invalid = () => {
    throw new CatalogUiError('catalog_bundle_invalid');
  };
  const modifierIds = new Set(modifiers.map((row) => row.id));
  const inventoryIds = new Set(inventory.map((row) => row.id));
  const productIds = new Set(products.map((row) => row.id));
  for (const row of modifiers)
    if (
      !id(row.id) ||
      !id(row.name) ||
      typeof row.active !== 'boolean' ||
      !integer(row.sortOrder, 0) ||
      !integer(row.priceMinor, 0)
    )
      invalid();
  for (const row of inventory)
    if (!id(row.id) || !id(row.name) || !id(row.unitLabel) || typeof row.active !== 'boolean')
      invalid();
  for (const row of recipes)
    if (
      !id(row.productId) ||
      !id(row.inventoryItemId) ||
      !inventoryIds.has(row.inventoryItemId) ||
      !integer(row.quantityMicros, 1)
    )
      invalid();
  for (const row of links)
    if (
      !id(row.productId) ||
      !id(row.modifierId) ||
      !modifierIds.has(row.modifierId) ||
      !integer(row.sortOrder, 0) ||
      (row.maxQuantity !== null && !integer(row.maxQuantity, 1))
    )
      invalid();
  for (const row of combos)
    if (
      !id(row.comboProductId) ||
      !id(row.beverageProductId) ||
      (productIds.has(row.comboProductId) && !productIds.has(row.beverageProductId)) ||
      !integer(row.sortOrder, 0)
    )
      invalid();
}

function productJson(product: CatalogProductDetail): CatalogJsonObject {
  return {
    id: product.id,
    shopId: product.shopId,
    categoryId: product.categoryId,
    slug: product.slug,
    name: product.name,
    description: product.description,
    priceMinor: product.priceMinor,
    imageKey: product.imageKey,
    family: product.family,
    bestSeller: product.bestSeller,
    active: product.active,
    soldOut: product.soldOut,
    isCombo: product.isCombo,
    sortOrder: product.sortOrder,
  };
}

function csrfTokenForMutation(session: ReturnType<typeof useAdminSession>): string {
  if (session.state.status !== 'authenticated') throw new CatalogUiError('session_required');
  return session.state.session.csrfToken;
}

// Periodic refetch is scoped to the currently authorized shop's active queries.
const CATALOG_REFRESH_INTERVAL_MS = 15_000;

async function invalidateCatalogState(queryClient: QueryClient, shopId: string): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: catalogQueryKey(shopId) }),
    queryClient.invalidateQueries({ queryKey: catalogPublishingQueryKey(shopId) }),
  ]);
}

export function useCatalog(shopId: string | undefined) {
  const session = useAdminSession();
  const queryClient = useQueryClient();
  const namespace =
    session.state.status === 'authenticated'
      ? `${session.state.session.principal.businessId}:${session.state.session.principal.employeeId}`
      : 'unauthenticated';
  const retained = useMemo(() => createRetainedCommandIds(namespace), [namespace]);
  const authority =
    session.state.status === 'authenticated'
      ? JSON.stringify([
          namespace,
          session.state.session.principal.role,
          [...session.state.session.principal.permissions].sort(),
        ])
      : namespace;
  const workspaceKey = shopId
    ? [...catalogQueryKey(shopId), 'workspace', authority]
    : ['admin', 'catalog', 'no-shop'];
  const workspaceQuery = useQuery({
    queryKey: workspaceKey,
    enabled: Boolean(shopId),
    refetchInterval: CATALOG_REFRESH_INTERVAL_MS,
    queryFn: async ({ signal }) => {
      const result = await adminFetch<CatalogWorkspace>(
        `/api/admin/catalog?shopId=${encodeURIComponent(shopId!)}`,
        { signal },
      );
      if (result.shopId !== shopId) throw new CatalogUiError('catalog_shop_mismatch');
      return {
        ...result,
        products: result.products.filter((x) => x.shopId === shopId),
        categories: result.categories.filter((x) => x.shopId === shopId),
        drafts: result.drafts.filter((x) => x.shopId === shopId),
      };
    },
  });
  const version = workspaceQuery.data?.currentPublishVersion;
  const advancedQuery = useQuery({
    queryKey: ['admin', 'catalog', shopId, 'advanced', version, authority],
    enabled: Boolean(shopId && version !== undefined),
    staleTime: CATALOG_REFRESH_INTERVAL_MS,
    refetchInterval: 30_000,
    queryFn: async ({ signal }) => {
      const result = await adminFetch<CatalogJsonObject>(
        `/api/admin/catalog?shopId=${encodeURIComponent(shopId!)}&view=advanced`,
        { signal },
      );
      if (result.currentPublishVersion !== version) {
        void queryClient.invalidateQueries({ queryKey: workspaceKey, exact: true });
        throw new CatalogUiError('catalog_changed_during_read');
      }
      requireCompleteAdvancedBundle(result, shopId!, workspaceQuery.data?.products ?? []);
      return result;
    },
  });
  const publish = useMutation({
    mutationFn: async ({
      patch,
      expectedVersion,
    }: {
      patch: CatalogDirectPatch;
      expectedVersion: number;
    }) => {
      if (!shopId) throw new CatalogUiError('concrete_shop_required');
      const digest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(JSON.stringify(patch)),
      );
      const intent = {
        shopId,
        expectedVersion,
        digest: Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join(''),
      };
      const commandId = retained.forIntent('catalog.publish.direct', intent);
      const result = await adminFetch<CatalogDirectPublishResult>(
        '/api/admin/catalog',
        {
          method: 'POST',
          body: JSON.stringify({
            type: 'publish.direct',
            shopId,
            expectedVersion,
            commandId,
            patch,
          }),
        },
        csrfTokenForMutation(session),
      );
      if (!result.ok) {
        retained.complete('catalog.publish.direct', intent);
        throw new CatalogUiError(result.code, result.currentVersion);
      }
      retained.complete('catalog.publish.direct', intent);
      return result;
    },
    onSuccess: async () => {
      if (shopId) await invalidateCatalogState(queryClient, shopId);
    },
  });
  const advancedBundle = useMemo(() => {
    const raw = advancedQuery.data;
    const products = workspaceQuery.data?.products;
    if (!raw || !products || !isJsonObject(raw.snapshot)) return null;
    const scoped = (items: CatalogJsonValue | undefined) =>
      requireAdvancedCollection(items).filter((row) => row.shopId === shopId);
    return {
      ...raw,
      inventoryItems: scoped(raw.inventoryItems),
      snapshot: {
        ...raw.snapshot,
        products: products.map(productJson),
        modifiers: scoped(raw.snapshot.modifiers),
        recipeLines: scoped(raw.snapshot.recipeLines),
        productModifierLinks: scoped(raw.snapshot.productModifierLinks),
        comboBeverageOptions: scoped(raw.snapshot.comboBeverageOptions),
      },
    } as CatalogJsonObject;
  }, [advancedQuery.data, workspaceQuery.data?.products, shopId]);
  const modifiers = useMemo(
    () =>
      advancedBundle
        ? catalogDefinitionsFromBundle(advancedBundle, 'modifiers').map((entry) => ({
            id: String(entry.id),
            shopId: String(entry.shopId),
            name: String(entry.name),
            priceMinor: Number(entry.priceMinor),
            active: entry.active === true,
            sortOrder: Number(entry.sortOrder),
          }))
        : [],
    [advancedBundle],
  );
  return { workspaceQuery, advancedQuery, advancedBundle, modifiers, publish };
}

export function useCatalogPublishing(shopId: string | undefined) {
  const session = useAdminSession();
  const queryClient = useQueryClient();

  const publishingQuery = useQuery({
    queryKey: shopId
      ? catalogPublishingQueryKey(shopId)
      : ['admin', 'catalog', 'no-shop', 'publishing'],
    enabled: Boolean(shopId),
    refetchInterval: CATALOG_REFRESH_INTERVAL_MS,
    queryFn: async () => {
      if (!shopId) throw new CatalogUiError('concrete_shop_required');
      return adminFetch<CatalogPublishingWorkspace>(
        `/api/admin/catalog?shopId=${encodeURIComponent(shopId)}&view=publishing`,
      );
    },
  });

  const publishDraft = useMutation({
    mutationFn: async (input: {
      draftId: string;
      expectedDraftRevision: number;
      expectedVersion: number;
      requesterPin?: string;
    }) => {
      if (!shopId) throw new CatalogUiError('concrete_shop_required');
      const result = await adminFetch<CatalogPricePublishRequestResult>(
        '/api/admin/catalog',
        { method: 'POST', body: JSON.stringify({ type: 'draft.publish', shopId, ...input }) },
        csrfTokenForMutation(session),
      );
      if (!result.ok) {
        throw new CatalogUiError(
          result.code,
          'currentVersion' in result ? result.currentVersion : undefined,
        );
      }
      return result;
    },
    async onSuccess() {
      if (shopId) await invalidateCatalogState(queryClient, shopId);
    },
  });

  const cancelSchedule = useMutation({
    mutationFn: async (scheduleId: string) => {
      if (!shopId) throw new CatalogUiError('concrete_shop_required');
      const result = await adminFetch<CatalogCancelScheduleResult>(
        '/api/admin/catalog',
        { method: 'POST', body: JSON.stringify({ type: 'schedule.cancel', shopId, scheduleId }) },
        csrfTokenForMutation(session),
      );
      if (!result.ok) throw new CatalogUiError(result.code);
      return result;
    },
    async onSuccess() {
      if (shopId) await invalidateCatalogState(queryClient, shopId);
    },
  });

  return { publishingQuery, publishDraft, cancelSchedule };
}
