import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import type {
  AdminInventoryCommand,
  AdminInventoryCommandResult,
  AdminInventoryItemHistory,
  AdminInventoryDirectory,
  AdminInventoryIntelligence,
  AdminStocktakeSessions,
} from '@tux/admin-contracts';

import { useAdminSession } from '../auth/useAdminSession';
import { adminFetch } from '../lib/adminApi';
import { createRetainedCommandIds, isPendingApprovalResult } from '../lib/retainedCommandIds';

export class InventoryUiError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'InventoryUiError';
  }
}

function inventoryQueryKey(shopId: string) {
  return ['admin', 'inventory', shopId] as const;
}

function inventoryHistoryQueryKey(shopId: string, inventoryItemId: string) {
  return [...inventoryQueryKey(shopId), 'history', inventoryItemId] as const;
}

function csrfTokenForMutation(session: ReturnType<typeof useAdminSession>): string {
  if (session.state.status !== 'authenticated') throw new InventoryUiError('session_required');
  return session.state.session.csrfToken;
}

export function useInventory(
  shopId: string | undefined,
  inventoryItemId: string | null,
  options: {
    stocktake?: boolean;
    directory?: boolean;
    intelligence?: 'reorder' | 'variance' | false;
  } = {},
) {
  const session = useAdminSession();
  const queryClient = useQueryClient();
  const commandNamespace =
    session.state.status === 'authenticated'
      ? `${session.state.session.principal.businessId}:${session.state.session.principal.employeeId}`
      : 'unauthenticated';
  const commandIds = useMemo(() => createRetainedCommandIds(commandNamespace), [commandNamespace]);

  const workspaceQuery = useQuery({
    queryKey: shopId ? inventoryQueryKey(shopId) : ['admin', 'inventory', 'no-shop'],
    enabled: Boolean(shopId) && options.directory !== false,
    staleTime: 5_000,
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    queryFn: async ({ signal }) => {
      if (!shopId) throw new InventoryUiError('concrete_shop_required');
      return adminFetch<AdminInventoryDirectory>(
        `/api/admin/inventory?shopId=${encodeURIComponent(shopId)}&view=directory`,
        { signal },
      );
    },
  });

  const intelligenceQuery = useQuery({
    queryKey: shopId
      ? [...inventoryQueryKey(shopId), 'intelligence', options.intelligence]
      : ['admin', 'inventory', 'no-intelligence'],
    enabled: Boolean(shopId) && Boolean(options.intelligence),
    queryFn: async ({ signal }) => {
      if (!shopId) throw new InventoryUiError('concrete_shop_required');
      return adminFetch<AdminInventoryIntelligence>(
        `/api/admin/inventory?shopId=${encodeURIComponent(shopId)}&view=${options.intelligence ?? ''}`,
        { signal },
      );
    },
    staleTime: 30_000,
  });

  const stocktakePermission =
    session.state.status === 'authenticated' &&
    session.state.session.principal.permissions.includes('inventory.stocktake');

  const stocktakeEligibilityQuery = useQuery({
    queryKey: shopId
      ? [...inventoryQueryKey(shopId), 'stocktake-eligibility']
      : ['admin', 'inventory', 'no-stocktake-eligibility'],
    enabled: Boolean(shopId) && stocktakePermission && options.stocktake !== false,
    queryFn: async () => {
      if (!shopId) throw new InventoryUiError('concrete_shop_required');
      return adminFetch<{ allowed: boolean; code: string }>(
        `/api/admin/inventory?shopId=${encodeURIComponent(shopId)}&view=stocktake-eligibility`,
      );
    },
    staleTime: 5_000,
    refetchInterval: 15_000,
  });

  const stocktakeSessionsQuery = useQuery({
    queryKey: shopId
      ? [...inventoryQueryKey(shopId), 'stocktake-sessions']
      : ['admin', 'inventory', 'no-stocktake-sessions'],
    enabled: Boolean(shopId) && stocktakePermission && options.stocktake === true,
    queryFn: async () => {
      if (!shopId) throw new InventoryUiError('concrete_shop_required');
      return adminFetch<AdminStocktakeSessions>(
        `/api/admin/inventory?shopId=${encodeURIComponent(shopId)}&view=stocktake-sessions`,
      );
    },
    staleTime: 5_000,
  });

  const itemHistoryQuery = useQuery({
    queryKey:
      shopId && inventoryItemId
        ? inventoryHistoryQueryKey(shopId, inventoryItemId)
        : ['admin', 'inventory', 'no-item-history'],
    enabled: Boolean(shopId && inventoryItemId),
    queryFn: async () => {
      if (!shopId || !inventoryItemId) throw new InventoryUiError('inventory_item_required');
      return adminFetch<AdminInventoryItemHistory>(
        `/api/admin/inventory?shopId=${encodeURIComponent(shopId)}&inventoryItemId=${encodeURIComponent(inventoryItemId)}`,
      );
    },
  });

  async function post(
    command: AdminInventoryCommand,
    onAuthoritativeResponse?: () => void,
  ): Promise<AdminInventoryCommandResult> {
    const result = await adminFetch<AdminInventoryCommandResult>(
      '/api/admin/inventory',
      { method: 'POST', body: JSON.stringify(command) },
      csrfTokenForMutation(session),
    );
    if (!isPendingApprovalResult(result)) onAuthoritativeResponse?.();
    if (!result.ok) throw new InventoryUiError(result.code);
    return result;
  }

  async function postRetained(
    scope: string,
    intent: unknown,
    buildCommand: (retainedCommandId: string) => AdminInventoryCommand,
  ): Promise<AdminInventoryCommandResult> {
    if (!shopId) throw new InventoryUiError('concrete_shop_required');
    csrfTokenForMutation(session);
    const retainedIntent = { shopId, intent };
    const retainedCommandId = commandIds.forIntent(scope, retainedIntent);
    return post(buildCommand(retainedCommandId), () => commandIds.complete(scope, retainedIntent));
  }

  async function invalidate(): Promise<void> {
    if (shopId) await queryClient.invalidateQueries({ queryKey: inventoryQueryKey(shopId) });
  }

  const manageDefinition = useMutation({
    mutationFn: async (input: {
      type:
        | 'item.create'
        | 'item.update'
        | 'item.delete'
        | 'item.archive'
        | 'item.restore'
        | 'conversion.create'
        | 'conversion.update'
        | 'conversion.archive'
        | 'conversion.restore';
      entityId: string | null;
      expectedVersion: number | null;
      payload: Record<string, unknown>;
    }) => {
      return postRetained('inventory.definition.' + input.type, input, (commandId) => ({
        ...input,
        shopId: shopId!,
        commandId,
      }));
    },
    onSuccess: async () => {
      await invalidate();
      if (shopId)
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['admin', 'purchasing', shopId] }),
          queryClient.invalidateQueries({ queryKey: ['admin', 'catalog', shopId] }),
        ]);
    },
  });

  const adjustStock = useMutation({
    mutationFn: async (input: {
      inventoryItemId: string;
      quantityDeltaMicros: number;
      reason: string;
      note: string | null;
      requesterPin?: string;
    }) => {
      // Do not put the PIN in the retained command fingerprint: it is used
      // as a persistent command key. Only the one-shot HTTPS request may carry it.
      const { requesterPin, ...adjustment } = input;
      const intent = { ...adjustment, emergencyNegativeOverride: false as const };
      return postRetained('adjust', intent, (retainedCommandId) => ({
        type: 'adjust',
        shopId: shopId!,
        commandId: retainedCommandId,
        ...intent,
        ...(requesterPin ? { requesterPin } : {}),
      }));
    },
    onSuccess: invalidate,
  });

  const recordWaste = useMutation({
    mutationFn: async (input: {
      inventoryItemId: string;
      quantityMicros: number;
      reason: string;
      note: string | null;
    }) => {
      const intent = { ...input, emergencyNegativeOverride: false as const };
      return postRetained('waste', intent, (retainedCommandId) => ({
        type: 'waste',
        shopId: shopId!,
        commandId: retainedCommandId,
        ...intent,
      }));
    },
    onSuccess: invalidate,
  });

  const beginStocktake = useMutation({
    mutationFn: async (inventoryItemIds: readonly string[]) => {
      const result = await postRetained(
        'stocktake.begin',
        inventoryItemIds,
        (retainedCommandId) => ({
          type: 'stocktake.begin',
          shopId: shopId!,
          inventoryItemIds,
          commandId: retainedCommandId,
        }),
      );
      if (!result.ok || !result.stocktakeId || !result.lines) {
        throw new InventoryUiError('invalid_stocktake_snapshot');
      }
      return { stocktakeId: result.stocktakeId, lines: result.lines };
    },
    onSuccess: invalidate,
  });

  const saveStocktakeDraft = useMutation({
    mutationFn: async (input: {
      stocktakeId: string;
      expectedRevision: number;
      lines: readonly { inventoryItemId: string; actualCountMicros: number | null }[];
    }) => {
      return postRetained('stocktake.save', input, (retainedCommandId) => ({
        type: 'stocktake.save',
        shopId: shopId!,
        stocktakeId: input.stocktakeId,
        expectedRevision: input.expectedRevision,
        lines: input.lines,
        commandId: retainedCommandId,
      }));
    },
    onSuccess: invalidate,
  });

  const cancelStocktakeDraft = useMutation({
    mutationFn: async (stocktakeId: string) => {
      return postRetained('stocktake.cancel', stocktakeId, (retainedCommandId) => ({
        type: 'stocktake.cancel',
        shopId: shopId!,
        stocktakeId,
        commandId: retainedCommandId,
      }));
    },
    onSuccess: invalidate,
  });

  const postStocktake = useMutation({
    mutationFn: async (input: {
      stocktakeId: string;
      lines: readonly { inventoryItemId: string; actualCountMicros: number }[];
    }) => {
      return postRetained('stocktake.post', input, (retainedCommandId) => ({
        type: 'stocktake.post',
        shopId: shopId!,
        stocktakeId: input.stocktakeId,
        commandId: retainedCommandId,
        lines: input.lines,
      }));
    },
    onSuccess: invalidate,
  });

  const updateReplenishment = useMutation({
    mutationFn: async (input: {
      inventoryItemId: string;
      expectedVersion: number;
      parLevelMicros: number;
      reorderPointMicros: number;
      preferredPurchaseUnit: string | null;
      leadTimeDays: number;
      minimumOrderMicros: number | null;
      orderMultipleMicros: number | null;
    }) => {
      if (!shopId) throw new InventoryUiError('concrete_shop_required');
      return post({ type: 'replenishment.update', shopId, ...input });
    },
    onSuccess: invalidate,
  });

  return {
    workspaceQuery,
    intelligenceQuery,
    itemHistoryQuery,
    stocktakeEligibilityQuery,
    stocktakeSessionsQuery,
    manageDefinition,
    adjustStock,
    recordWaste,
    beginStocktake,
    saveStocktakeDraft,
    cancelStocktakeDraft,
    postStocktake,
    updateReplenishment,
  };
}
