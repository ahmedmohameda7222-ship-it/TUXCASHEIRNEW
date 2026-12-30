import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type {
  AdminOrderDetail,
  AdminOrderSearchInput,
  AdminOrderSearchResult,
  AdminOrderKpisResult,
  AdminOrderSource,
  AdminOrderStatus,
} from '@tux/admin-contracts';

import { adminFetch } from '../lib/adminApi';

// Cross-app changes must reach an open Admin order workspace without user refresh.
const ORDER_REFRESH_INTERVAL_MS = 20_000;
const SEARCH_DEBOUNCE_MS = 250;

function useDebouncedSearch(term: string) {
  const [debounced, setDebounced] = useState(term);
  useEffect(() => {
    if (term === debounced) return;
    const timer = setTimeout(() => setDebounced(term), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [term, debounced]);
  return debounced;
}

export class OrdersUiError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'OrdersUiError';
  }
}

export type OrderSearchFilters = {
  query: string;
  statuses: readonly AdminOrderStatus[];
  source: AdminOrderSource | null;
  businessDayId: string | null;
  from: string | null;
  to: string | null;
  limit: number;
};

export function buildOrderSearchUrl(input: AdminOrderSearchInput): string {
  const query = new URLSearchParams({ shopId: input.shopId });
  const term = input.query?.trim();
  if (term) query.set('q', term);
  for (const status of input.statuses ?? []) query.append('status', status);
  if (input.source) query.set('source', input.source);
  if (input.businessDayId) query.set('businessDayId', input.businessDayId);
  if (input.from) query.set('from', input.from);
  if (input.to) query.set('to', input.to);
  if (input.cursor) query.set('cursor', input.cursor);
  if (input.limit !== undefined) query.set('limit', String(input.limit));
  return `/api/admin/orders?${query.toString()}`;
}

function listKey(shopId: string, filters: OrderSearchFilters) {
  return [
    'admin',
    'orders',
    shopId,
    filters.query,
    filters.statuses.join(','),
    filters.source ?? '',
    filters.businessDayId ?? '',
    filters.from ?? '',
    filters.to ?? '',
    filters.limit,
  ] as const;
}

function detailKey(shopId: string, orderId: string) {
  return ['admin', 'orders', shopId, 'detail', orderId] as const;
}

export function useOrders(
  shopId: string | undefined,
  selectedOrderId: string | null,
  filters: OrderSearchFilters,
  searchEnabled = true,
) {
  const query = useDebouncedSearch(filters.query.trim());
  const isSearchPending = query !== filters.query.trim();
  const effectiveFilters = { ...filters, query };
  const searchQuery = useInfiniteQuery({
    queryKey: shopId ? listKey(shopId, effectiveFilters) : ['admin', 'orders', 'no-shop'],
    enabled: Boolean(shopId) && searchEnabled,
    initialPageParam: null as string | null,
    refetchInterval: ORDER_REFRESH_INTERVAL_MS,
    queryFn: async ({ pageParam, signal }) => {
      if (!shopId) throw new OrdersUiError('concrete_shop_required');
      return adminFetch<AdminOrderSearchResult>(
        buildOrderSearchUrl({
          shopId,
          query: effectiveFilters.query,
          statuses: filters.statuses,
          source: filters.source,
          businessDayId: filters.businessDayId,
          from: filters.from,
          to: filters.to,
          cursor: pageParam,
          limit: filters.limit,
        }),
        { signal },
      );
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  // Separately authorized complete-population aggregation. Never derive KPI values
  // from the cursor-paginated orders search (initial list limit: 50).
  const kpiQuery = useQuery({
    queryKey: ['admin', 'orders', shopId, 'kpis', filters.from, filters.to],
    enabled: Boolean(shopId) && searchEnabled,
    refetchInterval: ORDER_REFRESH_INTERVAL_MS,
    queryFn: ({ signal }) => {
      if (!shopId) throw new OrdersUiError('concrete_shop_required');
      const params = new URLSearchParams({ shopId, view: 'kpis' });
      if (filters.from) params.set('from', filters.from);
      if (filters.to) params.set('to', filters.to);
      return adminFetch<AdminOrderKpisResult>(`/api/admin/orders?${params}`, { signal });
    },
  });

  const detailQuery = useQuery({
    queryKey:
      shopId && selectedOrderId
        ? detailKey(shopId, selectedOrderId)
        : ['admin', 'orders', 'no-detail'],
    enabled: Boolean(shopId && selectedOrderId),
    refetchInterval: ORDER_REFRESH_INTERVAL_MS,
    queryFn: async ({ signal }) => {
      if (!shopId || !selectedOrderId) throw new OrdersUiError('order_required');
      return adminFetch<AdminOrderDetail>(
        `/api/admin/orders?shopId=${encodeURIComponent(shopId)}&orderId=${encodeURIComponent(selectedOrderId)}`,
        { signal },
      );
    },
  });

  return { searchQuery, kpiQuery, detailQuery, isSearchPending };
}
