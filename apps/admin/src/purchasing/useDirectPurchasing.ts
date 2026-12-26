import { useMemo } from 'react';
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import type {
  CreateDirectPurchaseInput,
  DirectPurchaseCommandResult,
  DirectPurchaseWorkspace,
  PurchasingCommandResult,
  ReturnDirectPurchaseInput,
} from '@tux/admin-contracts';
import { useAdminSession } from '../auth/useAdminSession';
import { adminFetch } from '../lib/adminApi';
import { createRetainedCommandIds } from '../lib/retainedCommandIds';

export function useDirectPurchaseWorkspace(
  shopId: string | undefined,
  inventoryItemId?: string | null,
  enabled = true,
  purchaseId?: string | null,
) {
  const query = useInfiniteQuery<
    DirectPurchaseWorkspace,
    Error,
    InfiniteData<DirectPurchaseWorkspace, number>,
    readonly unknown[],
    number
  >({
    queryKey: [
      'admin',
      'purchasing',
      shopId ?? 'no-shop',
      'direct',
      inventoryItemId ?? 'all',
      purchaseId ?? 'all',
    ],
    enabled: !!shopId && enabled,
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextOffset ?? undefined,
    queryFn: ({ signal, pageParam }) => {
      if (!shopId) throw Error('concrete_shop_required');
      const params = new URLSearchParams({ shopId, view: 'direct', offset: String(pageParam) });
      if (inventoryItemId) params.set('inventoryItemId', inventoryItemId);
      if (purchaseId) params.set('purchaseId', purchaseId);
      return adminFetch<DirectPurchaseWorkspace>('/api/admin/purchasing?' + params, { signal });
    },
    staleTime: 5000,
  });
  const data = useMemo<DirectPurchaseWorkspace | undefined>(() => {
    const pages = query.data?.pages;
    const first = pages?.[0];
    if (!first || !pages) return undefined;
    const records = new Map(pages.flatMap((page) => page.purchases).map((p) => [p.id, p]));
    return { ...first, purchases: [...records.values()], truncated: !!pages.at(-1)?.truncated };
  }, [query.data]);
  return { ...query, data };
}

type DirectCommand =
  | { type: 'purchase.create'; input: CreateDirectPurchaseInput }
  | {
      type: 'purchase.pay';
      input: { purchaseId: string; amountMinor: number; paidFrom: 'CASH' | 'OTHER' };
    }
  | { type: 'purchase.cancel'; input: { purchaseId: string; reason: string } }
  | { type: 'purchase.return'; input: ReturnDirectPurchaseInput }
  | {
      type: 'supplier.create';
      input: {
        name: string;
        contactName: string | null;
        phone: string | null;
        email: string | null;
      };
    }
  | {
      type: 'supplier.update' | 'supplier.archive';
      input: {
        supplierId: string;
        expectedVersion: number;
        payload: {
          name?: string;
          contactName?: string | null;
          phone?: string | null;
          email?: string | null;
        };
      };
    };

export function useDirectPurchasing(shopId: string | undefined) {
  const session = useAdminSession();
  const client = useQueryClient();
  const namespace =
    session.state.status === 'authenticated'
      ? `${session.state.session.principal.businessId}:${session.state.session.principal.employeeId}`
      : 'unauthenticated';
  const retained = useMemo(() => createRetainedCommandIds(namespace), [namespace]);
  const workspace = useDirectPurchaseWorkspace(shopId);
  const mutation = useMutation({
    mutationFn: async (command: DirectCommand) => {
      if (!shopId || session.state.status !== 'authenticated') throw Error('session_required');
      const intent = { shopId, ...command };
      const commandId = retained.forIntent(command.type, intent);
      const response = await adminFetch<DirectPurchaseCommandResult | PurchasingCommandResult>(
        '/api/admin/purchasing',
        {
          method: 'POST',
          body: JSON.stringify({ type: command.type, shopId, commandId, ...command.input }),
        },
        session.state.session.csrfToken,
      );
      retained.complete(command.type, intent);
      if (!response.ok) throw Error(response.code);
      return response;
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['admin', 'purchasing', shopId] }),
        client.invalidateQueries({ queryKey: ['admin', 'inventory', shopId] }),
        client.invalidateQueries({ queryKey: ['admin', 'catalog', shopId] }),
        client.invalidateQueries({ queryKey: ['admin', 'finance', shopId] }),
        client.invalidateQueries({ queryKey: ['admin', 'dashboard', shopId] }),
      ]);
    },
  });
  return { workspace, mutation };
}

export function directPurchaseError(error: unknown): string | null {
  if (!error) return null;
  const code = error instanceof Error ? error.message : String(error);
  if (/insufficient_stock/i.test(code))
    return 'Cannot cancel: some stock is already sold, reserved or unavailable. Review stock before retrying.';
  if (/supplier/i.test(code) && /required|invalid|conflict|duplicate/i.test(code))
    return 'Check the supplier details or choose an existing contact.';
  if (/cash|drawer|business.day/i.test(code))
    return 'Cash payment requires a confirmed open till and configured cash account.';
  if (/forbidden|permission|owner/i.test(code))
    return 'You do not have permission for this action.';
  if (/conflict|stale|not.found/i.test(code)) return 'The record changed. Refresh and retry.';
  if (/payment|amount|credit/i.test(code))
    return 'Check the paid amount and the remaining balance.';
  return 'The change was not confirmed. Your details are kept; retry safely.';
}
