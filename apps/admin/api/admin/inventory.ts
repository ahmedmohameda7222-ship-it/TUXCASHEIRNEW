import type {
  AdminInventoryCommand,
  AdminInventoryCommandResult,
  AdminInventoryItem,
  AdminInventoryDirectory,
  AdminInventoryIntelligence,
  AdminInventoryItemHistory,
  AdminInventoryReasonCode,
  AdminInventoryTransfer,
  AdminInventoryWorkspace,
  AdminStocktakeSessions,
} from '@tux/admin-contracts';
import { z } from 'zod';

import {
  AdminAuthError,
  loadAdminSession,
  requireSessionCsrf,
  type AdminSessionContext,
} from '../../server/adminAuthService.js';
import {
  AdminAuthorizationError,
  requireBusinessWidePermission,
  requirePermission,
} from '../../server/authorization.js';
import { getAdminServerEnv } from '../../server/env.js';
import {
  loadInventoryIntelligence,
  updateReplenishmentPolicy,
} from '../../server/inventory/intelligenceService.js';
import {
  firstHeader,
  readJsonObject,
  requireSameOrigin,
  sendJson,
  type AdminRequest,
  type AdminResponse,
} from '../../server/http.js';
import { readAdminSessionToken } from '../../server/session.js';
import { AdminSupabaseClient, AdminSupabaseError } from '../../server/supabaseAdmin.js';
import { adminRequestOperation } from '../../server/observability.js';

const uuidSchema = z.guid();
const microsSchema = z.number().int().safe();
const positiveMicrosSchema = microsSchema.positive();
const commandIdSchema = z.string().trim().min(1).max(160);
const noteSchema = z.string().trim().max(500).nullable();

export const inventoryMasterBindSchema = z
  .object({
    type: z.literal('master.bind'),
    shopId: uuidSchema,
    inventoryItemId: uuidSchema,
    masterInventoryItemId: uuidSchema.nullable(),
    canonicalName: z.string().trim().min(1).max(160).nullable(),
    commandId: commandIdSchema,
  })
  .strict()
  .refine(
    (input) =>
      (input.masterInventoryItemId === null && input.canonicalName !== null) ||
      (input.masterInventoryItemId !== null && input.canonicalName === null),
  );

function requireInventoryMasterAuthority(context: AdminSessionContext, shopId: string): void {
  for (const permission of ['inventory.view', 'inventory.adjust', 'catalog.edit'] as const) {
    requireBusinessWidePermission(context.principal, permission, shopId);
  }
}

export const inventoryCommandSchema = z
  .discriminatedUnion('type', [
    z
      .object({
        type: z.literal('item.create'),
        shopId: uuidSchema,
        entityId: z.null(),
        expectedVersion: z.null(),
        payload: z
          .object({
            name: z.string().trim().min(1).max(160),
            unitLabel: z.string().trim().min(1).max(80),
            trackingMode: z.enum(['RECIPE_TRACKED', 'BULK_MANUAL']),
            lowStockThresholdMicros: microsSchema.nonnegative().nullable(),
            openingQuantityMicros: microsSchema.nonnegative().optional(),
            openingUnitCostMinor: microsSchema
              .nonnegative()
              .max(99999999999999)
              .nullable()
              .optional(),
          })
          .strict(),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('item.opening-stock'),
        shopId: uuidSchema,
        entityId: uuidSchema,
        expectedVersion: microsSchema.positive(),
        payload: z
          .object({
            openingQuantityMicros: positiveMicrosSchema,
            openingUnitCostMinor: microsSchema.nonnegative().max(99999999999999).nullable(),
          })
          .strict(),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('item.update'),
        shopId: uuidSchema,
        entityId: uuidSchema,
        expectedVersion: z.number().int().positive(),
        payload: z
          .object({
            name: z.string().trim().min(1).max(160),
            unitLabel: z.string().trim().min(1).max(80),
            trackingMode: z.enum(['RECIPE_TRACKED', 'BULK_MANUAL']),
            lowStockThresholdMicros: microsSchema.nonnegative().nullable(),
          })
          .strict(),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('item.delete'),
        shopId: uuidSchema,
        entityId: uuidSchema,
        expectedVersion: z.number().int().positive(),
        payload: z.object({}).strict(),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('item.archive'),
        shopId: uuidSchema,
        entityId: uuidSchema,
        expectedVersion: z.number().int().positive(),
        payload: z.object({}).strict(),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('item.restore'),
        shopId: uuidSchema,
        entityId: uuidSchema,
        expectedVersion: z.number().int().positive(),
        payload: z.object({}).strict(),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('conversion.create'),
        shopId: uuidSchema,
        entityId: z.null(),
        expectedVersion: z.null(),
        payload: z
          .object({
            inventoryItemId: uuidSchema,
            purchaseUnitLabel: z.string().trim().min(1).max(120),
            baseMicrosPerPurchaseUnit: positiveMicrosSchema,
          })
          .strict(),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('conversion.update'),
        shopId: uuidSchema,
        entityId: uuidSchema,
        expectedVersion: z.number().int().positive(),
        payload: z
          .object({
            purchaseUnitLabel: z.string().trim().min(1).max(120),
            baseMicrosPerPurchaseUnit: positiveMicrosSchema,
          })
          .strict(),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('conversion.archive'),
        shopId: uuidSchema,
        entityId: uuidSchema,
        expectedVersion: z.number().int().positive(),
        payload: z.object({}).strict(),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('conversion.restore'),
        shopId: uuidSchema,
        entityId: uuidSchema,
        expectedVersion: z.number().int().positive(),
        payload: z.object({}).strict(),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('adjust'),
        shopId: uuidSchema,
        inventoryItemId: uuidSchema,
        quantityDeltaMicros: microsSchema.refine((value) => value !== 0),
        reasonCodeId: uuidSchema.optional(),
        reason: z.string().trim().min(1).max(160).optional(),
        note: noteSchema,
        emergencyNegativeOverride: z.literal(false).default(false),
        requesterPin: z.string().min(1).max(128).optional(),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('waste'),
        shopId: uuidSchema,
        inventoryItemId: uuidSchema,
        quantityMicros: positiveMicrosSchema,
        reasonCodeId: uuidSchema.optional(),
        reason: z.string().trim().min(1).max(160).optional(),
        note: noteSchema,
        emergencyNegativeOverride: z.literal(false).default(false),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('stocktake.begin'),
        shopId: uuidSchema,
        inventoryItemIds: z.array(uuidSchema).min(1).max(500),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('stocktake.save'),
        shopId: uuidSchema,
        stocktakeId: uuidSchema,
        expectedRevision: microsSchema.nonnegative(),
        lines: z
          .array(
            z
              .object({
                inventoryItemId: uuidSchema,
                actualCountMicros: microsSchema.nonnegative().nullable(),
              })
              .strict(),
          )
          .min(1)
          .max(500),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('stocktake.cancel'),
        shopId: uuidSchema,
        stocktakeId: uuidSchema,
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('stocktake.post'),
        shopId: uuidSchema,
        stocktakeId: uuidSchema,
        lines: z
          .array(
            z
              .object({
                inventoryItemId: uuidSchema,
                actualCountMicros: microsSchema.nonnegative(),
              })
              .strict(),
          )
          .min(1)
          .max(500),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('transfer.send'),
        shopId: uuidSchema,
        destinationShopId: uuidSchema,
        lines: z
          .array(
            z
              .object({
                inventoryItemId: uuidSchema,
                quantityMicros: positiveMicrosSchema,
              })
              .strict(),
          )
          .min(1)
          .max(500),
        commandId: commandIdSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('replenishment.update'),
        shopId: uuidSchema,
        inventoryItemId: uuidSchema,
        expectedVersion: microsSchema.nonnegative(),
        parLevelMicros: microsSchema.nonnegative(),
        reorderPointMicros: microsSchema.nonnegative(),
        preferredPurchaseUnit: z.string().trim().min(1).max(120).nullable(),
        leadTimeDays: z.number().int().min(0).max(3650),
        minimumOrderMicros: positiveMicrosSchema.nullable(),
        orderMultipleMicros: positiveMicrosSchema.nullable(),
      })
      .strict(),
    z
      .object({
        type: z.enum(['transfer.receive', 'transfer.cancel']),
        shopId: uuidSchema,
        transferId: uuidSchema,
        commandId: commandIdSchema,
      })
      .strict(),
  ])
  .superRefine((command, context) => {
    if (command.type === 'item.create' || command.type === 'item.opening-stock') {
      const quantity = command.payload.openingQuantityMicros ?? 0;
      const cost = command.payload.openingUnitCostMinor;
      if (
        cost != null &&
        Number.isSafeInteger(quantity) &&
        Number.isSafeInteger(cost) &&
        (quantity === 0 ||
          (BigInt(quantity) * BigInt(cost) + 500000n) / 1000000n > BigInt(Number.MAX_SAFE_INTEGER))
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['payload', 'openingUnitCostMinor'],
          message: 'Opening cost requires a positive quantity and a safe total value',
        });
      }
    }
    if (command.type !== 'adjust' && command.type !== 'waste') return;
    if ((command.reason === undefined) === (command.reasonCodeId === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reason'],
        message: 'A single written reason or legacy reason code is required',
      });
    }
  })
  .transform((command) => command as AdminInventoryCommand);

export type InventoryItemRow = {
  id: string;
  shop_id: string;
  name: string;
  unit_label: string;
  tracking_mode: string;
  active: boolean;
  definition_version: number | string;
  low_stock_threshold_micros: number | string | null;
};

export type BalanceRow = {
  inventory_item_id: string;
  on_hand_micros: number | string;
  reserved_micros: number | string;
  available_micros: number | string;
};

type UnitConversionRow = {
  id: string;
  inventory_item_id: string;
  purchase_unit_label: string;
  base_micros_per_purchase_unit: number | string;
  active: boolean;
  definition_version: number | string;
};

type MovementRow = {
  id: string;
  inventory_item_id: string;
  movement_type: string;
  quantity_delta_micros: number | string;
  reserved_delta_micros: number | string;
  reason_label_snapshot: string | null;
  created_at: string;
};

export type CostRow = {
  inventory_item_id: string;
  weighted_unit_cost_minor: number | string | null;
};

type ReasonRow = {
  id: string;
  shop_id: string | null;
  reason_key: string;
  family: string;
  label: string;
  version: number | string;
};

type TransferRow = {
  id: string;
  source_shop_id: string;
  destination_shop_id: string;
  status: 'SENT' | 'RECEIVED' | 'CANCELLED';
  sent_at: string;
  received_at: string | null;
};

type TransferLineRow = {
  transfer_id: string;
  inventory_item_id: string;
  quantity_micros: number | string;
};

type ShopNameRow = { id: string; name: string };
type SupplierNameRow = { id: string; name: string };

const TRANSFER_HISTORY_LIMIT = 100;
const TRANSFER_PAGE_SIZE = 500;
const TRANSFER_LINE_BATCH_SIZE = 100;
const TRANSFER_LINE_PAGE_SIZE = 1_000;
const TRANSFER_ITEM_BATCH_SIZE = 100;

const INVENTORY_ITEM_PAGE_SIZE = 10_000;

const INVENTORY_BALANCE_PAGE_SIZE = 10_000;
const INVENTORY_COST_PAGE_SIZE = 10_000;
const INVENTORY_HISTORY_PER_ITEM_LIMIT = 50;

export async function loadInventoryBalanceRows(
  client: AdminSupabaseClient,
  employeeId: string,
  shopId: string,
): Promise<BalanceRow[]> {
  const rows: BalanceRow[] = [];
  let offset = 0;
  for (;;) {
    const page = await client.rpc<BalanceRow[]>(
      'read_admin_inventory_balances_v1',
      {
        p_employee_id: employeeId,
        p_shop_id: shopId,
      },
      new URLSearchParams({
        order: 'inventory_item_id.asc',
        limit: String(INVENTORY_BALANCE_PAGE_SIZE),
        offset: String(offset),
      }),
    );
    if (page.length === 0) return rows;
    rows.push(...page);
    offset += page.length;
  }
}

export async function loadInventoryMovementHistoryRows(
  client: AdminSupabaseClient,
  employeeId: string,
  shopId: string,
  inventoryItemId: string,
): Promise<MovementRow[]> {
  return client.rpc<MovementRow[]>('read_admin_inventory_movement_history_v1', {
    p_employee_id: employeeId,
    p_shop_id: shopId,
    p_inventory_item_id: inventoryItemId,
    p_per_item_limit: INVENTORY_HISTORY_PER_ITEM_LIMIT,
  });
}

function mapInventoryMovementHistory(
  rows: readonly MovementRow[],
): AdminInventoryItemHistory['history'] {
  return rows.map((movement) => ({
    id: movement.id,
    movementType: movement.movement_type,
    quantityDeltaMicros: safeInteger(movement.quantity_delta_micros),
    reservedDeltaMicros: safeInteger(movement.reserved_delta_micros),
    reasonLabel: movement.reason_label_snapshot,
    createdAt: movement.created_at,
  }));
}

export async function loadInventoryCostRows(
  client: AdminSupabaseClient,
  shopId: string,
): Promise<CostRow[]> {
  const rows: CostRow[] = [];
  let offset = 0;
  for (;;) {
    const page = await client.select<CostRow[]>(
      'inventory_cost_state',
      new URLSearchParams({
        select: 'inventory_item_id,weighted_unit_cost_minor',
        shop_id: `eq.${shopId}`,
        order: 'inventory_item_id.asc',
        limit: String(INVENTORY_COST_PAGE_SIZE),
        offset: String(offset),
      }),
    );
    if (page.length === 0) return rows;
    rows.push(...page);
    offset += page.length;
  }
}

export async function loadInventoryItemRows(
  client: AdminSupabaseClient,
  shopId: string,
): Promise<InventoryItemRow[]> {
  const rows: InventoryItemRow[] = [];
  let offset = 0;
  for (;;) {
    const page = await client.select<InventoryItemRow[]>(
      'inventory_items',
      new URLSearchParams({
        select:
          'id,shop_id,name,unit_label,tracking_mode,active,definition_version,low_stock_threshold_micros',
        deleted_at: 'is.null',
        shop_id: `eq.${shopId}`,
        order: 'name.asc,id.asc',
        limit: String(INVENTORY_ITEM_PAGE_SIZE),
        offset: String(offset),
      }),
    );
    if (page.length === 0) return rows;
    rows.push(...page);
    offset += page.length;
  }
}

/** Follow every authorized conversion page: PostgREST can cap a requested limit
 * to 1,000 rows, even when the query asks for more. Stable ID tiebreaker
 * prevents dropping equal-name conversions across page boundaries. */
export async function loadInventoryUnitConversionRows(
  client: AdminSupabaseClient,
  shopId: string,
): Promise<UnitConversionRow[]> {
  const rows: UnitConversionRow[] = [];
  let offset = 0;
  for (;;) {
    const page = await client.select<UnitConversionRow[]>(
      'inventory_unit_conversions',
      new URLSearchParams({
        select:
          'id,inventory_item_id,purchase_unit_label,base_micros_per_purchase_unit,active,definition_version',
        shop_id: `eq.${shopId}`,
        order: 'inventory_item_id.asc,purchase_unit_label.asc,id.asc',
        limit: String(INVENTORY_ITEM_PAGE_SIZE),
        offset: String(offset),
      }),
    );
    if (page.length === 0) return rows;
    rows.push(...page);
    offset += page.length;
  }
}

async function loadIncomingSentTransfers(
  client: AdminSupabaseClient,
  shopId: string,
): Promise<TransferRow[]> {
  const rows: TransferRow[] = [];
  let offset = 0;
  for (;;) {
    const page = await client.select<TransferRow[]>(
      'stock_transfers',
      new URLSearchParams({
        select: 'id,source_shop_id,destination_shop_id,status,sent_at,received_at',
        destination_shop_id: `eq.${shopId}`,
        status: 'eq.SENT',
        order: 'sent_at.desc,id.desc',
        limit: String(TRANSFER_PAGE_SIZE),
        offset: String(offset),
      }),
    );
    if (page.length === 0) return rows;
    rows.push(...page);
    offset += page.length;
  }
}

export async function loadTransferRows(
  client: AdminSupabaseClient,
  shopId: string,
): Promise<TransferRow[]> {
  const [recentRows, incomingSentRows] = await Promise.all([
    client.select<TransferRow[]>(
      'stock_transfers',
      new URLSearchParams({
        select: 'id,source_shop_id,destination_shop_id,status,sent_at,received_at',
        or: `(source_shop_id.eq.${shopId},destination_shop_id.eq.${shopId})`,
        order: 'sent_at.desc,id.desc',
        limit: String(TRANSFER_HISTORY_LIMIT),
      }),
    ),
    loadIncomingSentTransfers(client, shopId),
  ]);

  const byId = new Map<string, TransferRow>();
  for (const row of [...recentRows, ...incomingSentRows]) byId.set(row.id, row);
  return [...byId.values()].sort(
    (left, right) => right.sent_at.localeCompare(left.sent_at) || right.id.localeCompare(left.id),
  );
}

async function loadTransferLines(
  client: AdminSupabaseClient,
  transferIds: readonly string[],
): Promise<TransferLineRow[]> {
  const rows: TransferLineRow[] = [];
  for (let start = 0; start < transferIds.length; start += TRANSFER_LINE_BATCH_SIZE) {
    const batch = transferIds.slice(start, start + TRANSFER_LINE_BATCH_SIZE);
    let offset = 0;
    for (;;) {
      const page = await client.select<TransferLineRow[]>(
        'stock_transfer_lines',
        new URLSearchParams({
          select: 'transfer_id,inventory_item_id,quantity_micros',
          transfer_id: `in.(${batch.join(',')})`,
          order: 'transfer_id.asc,inventory_item_id.asc',
          limit: String(TRANSFER_LINE_PAGE_SIZE),
          offset: String(offset),
        }),
      );
      if (page.length === 0) break;
      rows.push(...page);
      offset += page.length;
    }
  }
  return rows;
}

async function loadTransferItems(
  client: AdminSupabaseClient,
  inventoryItemIds: readonly string[],
): Promise<InventoryItemRow[]> {
  const rows: InventoryItemRow[] = [];
  for (let start = 0; start < inventoryItemIds.length; start += TRANSFER_ITEM_BATCH_SIZE) {
    const batch = inventoryItemIds.slice(start, start + TRANSFER_ITEM_BATCH_SIZE);
    rows.push(
      ...(await client.select<InventoryItemRow[]>(
        'inventory_items',
        new URLSearchParams({
          select: 'id,shop_id,name,unit_label,tracking_mode,active',
          id: `in.(${batch.join(',')})`,
          order: 'id.asc',
        }),
      )),
    );
  }
  return rows;
}

function safeInteger(value: number | string): number {
  const result = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(result)) throw new Error('inventory_backend_contract_invalid');
  return result;
}

function finiteNumber(value: number | string): number {
  const result = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(result) || result < 0) {
    throw new Error('inventory_backend_contract_invalid');
  }
  return result;
}

async function loadContext(
  request: AdminRequest,
  client: AdminSupabaseClient,
  csrfRequired: boolean,
): Promise<AdminSessionContext> {
  const token = readAdminSessionToken(firstHeader(request.headers.cookie));
  if (!token) throw new AdminAuthError('session_required', 401);
  const context = await loadAdminSession(token, client);
  if (csrfRequired) {
    requireSessionCsrf(context, firstHeader(request.headers['x-tux-admin-csrf']).trim());
  }
  return context;
}

function selectScopedReasons(
  rows: readonly ReasonRow[],
  shopId: string,
): AdminInventoryReasonCode[] {
  const selected = new Map<string, ReasonRow>();
  for (const row of rows) {
    if (row.family !== 'WASTE' && row.family !== 'STOCK_ADJUSTMENT') continue;
    if (row.shop_id !== null && row.shop_id !== shopId) continue;
    const key = `${row.family}:${row.reason_key}`;
    const current = selected.get(key);
    if (
      !current ||
      (current.shop_id === null && row.shop_id === shopId) ||
      (current.shop_id === row.shop_id && safeInteger(row.version) > safeInteger(current.version))
    ) {
      selected.set(key, row);
    }
  }
  return [...selected.values()]
    .map((row) => ({
      id: row.id,
      key: row.reason_key,
      family: row.family as AdminInventoryReasonCode['family'],
      label: row.label,
    }))
    .sort(
      (left, right) =>
        left.family.localeCompare(right.family) || left.label.localeCompare(right.label),
    );
}

async function loadInventoryOpeningEligible(
  client: AdminSupabaseClient,
  employeeId: string,
  shopId: string,
): Promise<Set<string>> {
  const ids = new Set<string>();
  for (let offset = 0; ;) {
    const page = await client.rpc<Array<{ inventory_item_id: string }>>(
      'read_inventory_opening_eligible_v1',
      { p_employee_id: employeeId, p_shop_id: shopId },
      new URLSearchParams({
        order: 'inventory_item_id.asc',
        limit: '1000',
        offset: String(offset),
      }),
    );
    if (page.length === 0) return ids;
    for (const row of page) ids.add(row.inventory_item_id);
    offset += page.length;
  }
}

export function loadInventoryWorkspace(
  client: AdminSupabaseClient,
  context: AdminSessionContext,
  shopId: string,
): Promise<AdminInventoryWorkspace>;
export function loadInventoryWorkspace(
  client: AdminSupabaseClient,
  context: AdminSessionContext,
  shopId: string,
  view: 'directory',
): Promise<AdminInventoryDirectory>;
export function loadInventoryWorkspace(
  client: AdminSupabaseClient,
  context: AdminSessionContext,
  shopId: string,
  view: 'reorder' | 'variance',
): Promise<AdminInventoryIntelligence>;
export async function loadInventoryWorkspace(
  client: AdminSupabaseClient,
  context: AdminSessionContext,
  shopId: string,
  view: 'directory' | 'reorder' | 'variance' | 'full' = 'full',
): Promise<AdminInventoryWorkspace | AdminInventoryDirectory | AdminInventoryIntelligence> {
  requirePermission(context.principal, 'inventory.view', shopId);
  if (view === 'reorder') requirePermission(context.principal, 'purchasing.view', shopId);
  if (view === 'variance') {
    requirePermission(context.principal, 'reports.view', shopId);
    requirePermission(context.principal, 'finance.view', shopId);
  }

  const [
    itemRows,
    balanceRows,
    costRows,
    reasonRows,
    transferRows,
    shopRows,
    supplierRows,
    unitRows,
    openingEligible,
  ] = await Promise.all([
    loadInventoryItemRows(client, shopId),
    loadInventoryBalanceRows(client, context.principal.employeeId, shopId),
    loadInventoryCostRows(client, shopId),
    client.select<ReasonRow[]>(
      'admin_reason_codes',
      new URLSearchParams({
        select: 'id,shop_id,reason_key,family,label,version',
        business_id: `eq.${context.principal.businessId}`,
        active: 'eq.true',
        or: `(shop_id.is.null,shop_id.eq.${shopId})`,
        order: 'family.asc,reason_key.asc,version.desc',
      }),
    ),
    view === 'full' ? loadTransferRows(client, shopId) : Promise.resolve([]),
    view === 'full'
      ? client.select<ShopNameRow[]>(
          'shops',
          new URLSearchParams({
            select: 'id,name',
            id: `in.(${context.principal.shopIds.join(',')})`,
            order: 'name.asc,id.asc',
          }),
        )
      : Promise.resolve([]),
    view === 'full' || view === 'reorder'
      ? client.select<SupplierNameRow[]>(
          'suppliers',
          new URLSearchParams({
            select: 'id,name',
            business_id: `eq.${context.principal.businessId}`,
            order: 'name.asc,id.asc',
          }),
        )
      : Promise.resolve([]),
    loadInventoryUnitConversionRows(client, shopId),
    (view === 'directory' || view === 'full') && context.principal.role === 'OWNER'
      ? loadInventoryOpeningEligible(client, context.principal.employeeId, shopId)
      : Promise.resolve(new Set<string>()),
  ]);

  const costs = new Map(
    costRows.map((row) => [
      row.inventory_item_id,
      row.weighted_unit_cost_minor === null ? null : finiteNumber(row.weighted_unit_cost_minor),
    ]),
  );
  const balances = new Map(
    balanceRows.map((row) => [
      row.inventory_item_id,
      {
        onHandMicros: safeInteger(row.on_hand_micros),
        reservedMicros: safeInteger(row.reserved_micros),
        availableMicros: safeInteger(row.available_micros),
      },
    ]),
  );

  const items: AdminInventoryItem[] = itemRows.map((row) => {
    const balance = balances.get(row.id) ?? {
      onHandMicros: 0,
      reservedMicros: 0,
      availableMicros: 0,
    };
    const { onHandMicros, reservedMicros, availableMicros } = balance;
    return {
      id: row.id,
      name: row.name,
      unitLabel: row.unit_label,
      trackingMode: row.tracking_mode,
      active: row.active,
      definitionVersion: safeInteger(row.definition_version),
      lowStockThresholdMicros:
        row.low_stock_threshold_micros === null
          ? null
          : safeInteger(row.low_stock_threshold_micros),
      conversions: unitRows
        .filter((unit) => unit.inventory_item_id === row.id)
        .map((unit) => ({
          id: unit.id,
          inventoryItemId: unit.inventory_item_id,
          purchaseUnitLabel: unit.purchase_unit_label,
          baseMicrosPerPurchaseUnit: safeInteger(unit.base_micros_per_purchase_unit),
          active: unit.active,
          definitionVersion: safeInteger(unit.definition_version),
        })),
      onHandMicros,
      reservedMicros,
      availableMicros,
      weightedUnitCostMinor: costs.get(row.id) ?? null,
      openingStockEligible: openingEligible.has(row.id),
      history: [],
    };
  });

  const directory: AdminInventoryDirectory = {
    shopId,
    items,
    reasonCodes: selectScopedReasons(reasonRows, shopId),
  };
  if (view === 'directory') return directory;

  const intelligenceResult = await loadInventoryIntelligence(
    client,
    shopId,
    items,
    Date.now(),
    view,
  );
  const supplierNames = new Map(supplierRows.map((row) => [row.id, row.name]));
  const intelligence = {
    ...intelligenceResult,
    reorderSuggestions: intelligenceResult.reorderSuggestions.map((row) => ({
      ...row,
      preferredSupplierName: row.preferredSupplierId
        ? (supplierNames.get(row.preferredSupplierId) ?? 'Supplier')
        : null,
    })),
  };

  if (view === 'reorder' || view === 'variance') return intelligence;
  const transferIds = transferRows.map((row) => row.id);
  const transferLineRows =
    transferIds.length === 0 ? [] : await loadTransferLines(client, transferIds);

  const transferItemIds = [...new Set(transferLineRows.map((line) => line.inventory_item_id))];
  const transferItemRows =
    transferItemIds.length === 0 ? [] : await loadTransferItems(client, transferItemIds);

  const itemNames = new Map(
    [...itemRows, ...transferItemRows].map((row) => [
      row.id,
      { name: row.name, unitLabel: row.unit_label },
    ]),
  );
  const linesByTransfer = new Map<string, TransferLineRow[]>();
  for (const line of transferLineRows) {
    const list = linesByTransfer.get(line.transfer_id) ?? [];
    list.push(line);
    linesByTransfer.set(line.transfer_id, list);
  }
  const transfers: AdminInventoryTransfer[] = transferRows.map((row) => ({
    id: row.id,
    sourceShopId: row.source_shop_id,
    destinationShopId: row.destination_shop_id,
    status: row.status,
    sentAt: row.sent_at,
    receivedAt: row.received_at,
    lines: (linesByTransfer.get(row.id) ?? []).map((line) => {
      const item = itemNames.get(line.inventory_item_id);
      return {
        inventoryItemId: line.inventory_item_id,
        itemName: item?.name ?? 'Inventory item',
        unitLabel: item?.unitLabel ?? 'unit',
        quantityMicros: safeInteger(line.quantity_micros),
      };
    }),
  }));

  return {
    ...directory,
    shops: shopRows,
    transfers,
    intelligence,
  };
}

type StocktakeEligibility = { allowed: boolean; code: string };

async function loadStocktakeEligibility(
  client: AdminSupabaseClient,
  context: AdminSessionContext,
  shopId: string,
): Promise<StocktakeEligibility> {
  requirePermission(context.principal, 'inventory.stocktake', shopId);
  // If this trusted RPC has not been migrated, the request fails CLOSED;
  // legacy database stocktake paths must never be used as a fallback.
  return client.rpc<StocktakeEligibility>('read_admin_stocktake_quiescence_v1', {
    p_employee_id: context.principal.employeeId,
    p_shop_id: shopId,
  });
}

function commandFailureStatus(result: AdminInventoryCommandResult): number {
  if (result.ok) return 200;
  if (
    result.code === 'insufficient_stock' ||
    result.code === 'active_worker_session' ||
    result.code === 'unfinished_orders' ||
    result.code === 'stocktake_requires_off_shift' ||
    result.code === 'stocktake_snapshot_stale' ||
    result.code === 'stale_version' ||
    result.code === 'inventory_semantic_change_forbidden' ||
    result.code.includes('conflict')
  )
    return 409;
  if (
    result.code === 'inventory_delete_owner_required' ||
    result.code.includes('forbidden') ||
    result.code.includes('permission')
  )
    return 403;
  if (result.code.includes('not_found')) return 404;
  return 400;
}

export async function executeInventoryCommand(
  client: AdminSupabaseClient,
  context: AdminSessionContext,
  command: AdminInventoryCommand,
): Promise<AdminInventoryCommandResult> {
  switch (command.type) {
    case 'item.create':
    case 'item.opening-stock':
    case 'item.update':
    case 'item.delete':
    case 'item.archive':
    case 'item.restore':
    case 'conversion.create':
    case 'conversion.update':
    case 'conversion.archive':
    case 'conversion.restore':
      requirePermission(context.principal, 'purchasing.manage', command.shopId);
      if (
        (command.type === 'item.delete' ||
          command.type === 'item.archive' ||
          command.type === 'item.opening-stock' ||
          (command.type === 'item.create' &&
            ('openingQuantityMicros' in command.payload ||
              'openingUnitCostMinor' in command.payload))) &&
        context.principal.role !== 'OWNER'
      ) {
        throw new AdminAuthorizationError('owner_access_forbidden');
      }
      return client.rpc<AdminInventoryCommandResult>('manage_inventory_definition_v1', {
        p_employee_id: context.principal.employeeId,
        p_shop_id: command.shopId,
        p_action: command.type,
        p_entity_id: command.entityId,
        p_expected_version: command.expectedVersion,
        p_payload: command.payload,
        p_command_id: command.commandId,
      });
    case 'adjust': {
      requirePermission(context.principal, 'inventory.adjust', command.shopId);
      return client.rpc<AdminInventoryCommandResult>(
        command.reason !== undefined
          ? 'post_inventory_adjustment_v2'
          : 'post_inventory_adjustment_v1',
        {
          p_employee_id: context.principal.employeeId,
          p_shop_id: command.shopId,
          p_inventory_item_id: command.inventoryItemId,
          p_quantity_delta_micros: command.quantityDeltaMicros,
          ...(command.reason !== undefined
            ? { p_reason_text: command.reason }
            : { p_reason_code_id: command.reasonCodeId }),
          p_note: command.note,
          p_command_id: command.commandId,
          p_emergency_negative_override: false,
        },
      );
    }
    case 'waste': {
      requirePermission(context.principal, 'inventory.adjust', command.shopId);
      return client.rpc<AdminInventoryCommandResult>(
        command.reason !== undefined ? 'post_inventory_waste_v2' : 'post_inventory_waste_v1',
        {
          p_employee_id: context.principal.employeeId,
          p_shop_id: command.shopId,
          p_inventory_item_id: command.inventoryItemId,
          p_quantity_micros: command.quantityMicros,
          ...(command.reason !== undefined
            ? { p_reason_text: command.reason }
            : { p_reason_code_id: command.reasonCodeId }),
          p_note: command.note,
          p_command_id: command.commandId,
          p_emergency_negative_override: false,
        },
      );
    }
    case 'stocktake.begin': {
      const eligibility = await loadStocktakeEligibility(client, context, command.shopId);
      if (!eligibility.allowed) return { ok: false, code: eligibility.code };
      return client.rpc<AdminInventoryCommandResult>('begin_stocktake_v1', {
        p_employee_id: context.principal.employeeId,
        p_shop_id: command.shopId,
        p_inventory_item_ids: command.inventoryItemIds,
        p_command_id: command.commandId,
      });
    }
    case 'stocktake.post': {
      const eligibility = await loadStocktakeEligibility(client, context, command.shopId);
      if (!eligibility.allowed) return { ok: false, code: eligibility.code };
      return client.rpc<AdminInventoryCommandResult>('post_stocktake_v1', {
        p_employee_id: context.principal.employeeId,
        p_shop_id: command.shopId,
        p_stocktake_id: command.stocktakeId,
        p_lines: command.lines.map((line) => ({
          inventoryItemId: line.inventoryItemId,
          actualCountMicros: line.actualCountMicros,
        })),
        p_command_id: command.commandId,
      });
    }
    case 'stocktake.save':
      requirePermission(context.principal, 'inventory.stocktake', command.shopId);
      return client.rpc<AdminInventoryCommandResult>('save_admin_stocktake_draft_v1', {
        p_employee_id: context.principal.employeeId,
        p_shop_id: command.shopId,
        p_stocktake_id: command.stocktakeId,
        p_expected_revision: command.expectedRevision,
        p_lines: command.lines,
        p_command_id: command.commandId,
      });
    case 'stocktake.cancel':
      requirePermission(context.principal, 'inventory.stocktake', command.shopId);
      return client.rpc<AdminInventoryCommandResult>('cancel_admin_stocktake_draft_v1', {
        p_employee_id: context.principal.employeeId,
        p_shop_id: command.shopId,
        p_stocktake_id: command.stocktakeId,
        p_command_id: command.commandId,
      });
    case 'replenishment.update':
      requirePermission(context.principal, 'purchasing.manage', command.shopId);
      await updateReplenishmentPolicy(client, {
        employeeId: context.principal.employeeId,
        shopId: command.shopId,
        inventoryItemId: command.inventoryItemId,
        expectedVersion: command.expectedVersion,
        parLevelMicros: command.parLevelMicros,
        reorderPointMicros: command.reorderPointMicros,
        preferredPurchaseUnit: command.preferredPurchaseUnit,
        leadTimeDays: command.leadTimeDays,
        minimumOrderMicros: command.minimumOrderMicros,
        orderMultipleMicros: command.orderMultipleMicros,
      });
      return { ok: true };
    case 'transfer.send':
      requirePermission(context.principal, 'inventory.transfer', command.shopId);
      requirePermission(context.principal, 'inventory.transfer', command.destinationShopId);
      return client.rpc<AdminInventoryCommandResult>('send_stock_transfer_v1', {
        p_employee_id: context.principal.employeeId,
        p_source_shop_id: command.shopId,
        p_destination_shop_id: command.destinationShopId,
        p_lines: command.lines.map((line) => ({
          inventoryItemId: line.inventoryItemId,
          quantityMicros: line.quantityMicros,
        })),
        p_command_id: command.commandId,
      });
    case 'transfer.receive':
      requirePermission(context.principal, 'inventory.transfer', command.shopId);
      return client.rpc<AdminInventoryCommandResult>('receive_stock_transfer_v1', {
        p_employee_id: context.principal.employeeId,
        p_transfer_id: command.transferId,
        p_command_id: command.commandId,
      });
    case 'transfer.cancel':
      requirePermission(context.principal, 'inventory.transfer', command.shopId);
      return client.rpc<AdminInventoryCommandResult>('cancel_stock_transfer_v1', {
        p_employee_id: context.principal.employeeId,
        p_transfer_id: command.transferId,
        p_command_id: command.commandId,
      });
  }
}

function handleFailure(response: AdminResponse, error: unknown, request: AdminRequest): void {
  if (error instanceof AdminAuthError) {
    sendJson(response, error.status, { error: error.code });
    return;
  }
  if (error instanceof AdminAuthorizationError) {
    sendJson(response, 403, { error: error.code });
    return;
  }
  if (error instanceof z.ZodError) {
    sendJson(response, 400, { error: 'invalid_inventory_request' });
    return;
  }
  if (error instanceof Error && error.message === 'inventory_replenishment_conflict') {
    sendJson(response, 409, { error: 'inventory_replenishment_conflict' });
    return;
  }
  if (error instanceof Error && error.message === 'inventory_replenishment_item_not_found') {
    sendJson(response, 404, { error: 'inventory_replenishment_item_not_found' });
    return;
  }
  if (error instanceof AdminSupabaseError) {
    if (
      error.responseBody.includes('TUX_ADMIN_INVENTORY_PERMISSION_REQUIRED') ||
      error.responseBody.includes('TUX_ADMIN_INVENTORY_REASON_INVALID') ||
      error.responseBody.includes('TUX_ADMIN_CATALOG_FORBIDDEN') ||
      error.responseBody.includes('inventory_master_owner_required')
    ) {
      sendJson(response, 403, { error: 'permission_forbidden' });
      return;
    }
    if (error.responseBody.includes('stocktake_requires_off_shift')) {
      sendJson(response, 409, { error: 'stocktake_requires_off_shift' });
      return;
    }
    if (error.responseBody.includes('stocktake_snapshot_stale')) {
      sendJson(response, 409, { error: 'stocktake_snapshot_stale' });
      return;
    }
    if (error.responseBody.includes('catalog_inventory_master_unit_locked')) {
      sendJson(response, 409, { error: 'inventory_master_unit_locked' });
      return;
    }
    console.error('Admin inventory database request failed', {
      resource: 'inventory',
      operation: adminRequestOperation(request),
      status: error.status,
    });
    sendJson(response, 502, { error: 'admin_backend_unavailable' });
    return;
  }
  console.error('Admin inventory request failed', {
    resource: 'inventory',
    operation: adminRequestOperation(request),
    status: 500,
  });
  sendJson(response, 500, { error: 'admin_request_failed' });
}

export default async function handler(
  request: AdminRequest,
  response: AdminResponse,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'POST') {
    response.setHeader('allow', 'GET, POST');
    sendJson(response, 405, { error: 'method_not_allowed' });
    return;
  }

  try {
    const client = new AdminSupabaseClient(getAdminServerEnv());
    if (request.method === 'GET') {
      const url = new URL(request.url ?? '/', 'http://admin.local');
      const shopId = uuidSchema.parse(url.searchParams.get('shopId'));
      const inventoryItemId = url.searchParams.get('inventoryItemId');
      const context = await loadContext(request, client, false);
      const view = url.searchParams.get('view');
      if (view === 'stocktake-sessions') {
        requirePermission(context.principal, 'inventory.stocktake', shopId);
        const sessions = await client.rpc<AdminStocktakeSessions>(
          'read_admin_stocktake_sessions_v1',
          { p_employee_id: context.principal.employeeId, p_shop_id: shopId },
        );
        sendJson(response, 200, { ...sessions });
        return;
      }
      if (view === 'stocktake-eligibility') {
        sendJson(response, 200, await loadStocktakeEligibility(client, context, shopId));
        return;
      }
      if (view === 'master-bindings') {
        requireInventoryMasterAuthority(context, shopId);
        const result = await client.rpc<Readonly<Record<string, unknown>>>(
          'list_admin_inventory_masters_v1',
          {
            p_employee_id: context.principal.employeeId,
            p_shop_id: shopId,
          },
        );
        sendJson(response, 200, result);
        return;
      }
      if (view === 'directory' && inventoryItemId === null) {
        sendJson(response, 200, {
          ...(await loadInventoryWorkspace(client, context, shopId, 'directory')),
        });
        return;
      }
      if ((view === 'reorder' || view === 'variance') && inventoryItemId === null) {
        sendJson(response, 200, {
          ...(await loadInventoryWorkspace(client, context, shopId, view)),
        });
        return;
      }
      if (view !== null) {
        sendJson(response, 400, { error: 'invalid_inventory_request' });
        return;
      }
      if (inventoryItemId !== null) {
        const parsedInventoryItemId = uuidSchema.parse(inventoryItemId);
        requirePermission(context.principal, 'inventory.view', shopId);
        const historyRows = await loadInventoryMovementHistoryRows(
          client,
          context.principal.employeeId,
          shopId,
          parsedInventoryItemId,
        );
        const result: AdminInventoryItemHistory = {
          inventoryItemId: parsedInventoryItemId,
          history: mapInventoryMovementHistory(historyRows),
        };
        sendJson(response, 200, { ...result });
        return;
      }
      sendJson(response, 200, { ...(await loadInventoryWorkspace(client, context, shopId)) });
      return;
    }

    if (!requireSameOrigin(request, response)) return;
    const body = await readJsonObject(request);
    if (body.type === 'master.bind') {
      const input = inventoryMasterBindSchema.parse(body);
      const context = await loadContext(request, client, true);
      requireInventoryMasterAuthority(context, input.shopId);
      const result = await client.rpc<{ ok: boolean; code?: string }>(
        'bind_admin_inventory_master_v1',
        {
          p_employee_id: context.principal.employeeId,
          p_shop_id: input.shopId,
          p_inventory_item_id: input.inventoryItemId,
          p_master_inventory_item_id: input.masterInventoryItemId,
          p_canonical_name: input.canonicalName,
          p_command_id: input.commandId,
        },
      );
      const code = result.code ?? '';
      const status = result.ok
        ? 200
        : code.includes('conflict') || code.includes('bound')
          ? 409
          : code.includes('not_found')
            ? 404
            : 400;
      sendJson(response, status, result);
      return;
    }
    const command = inventoryCommandSchema.parse(body);
    const context = await loadContext(request, client, true);
    const result = await executeInventoryCommand(client, context, command);
    sendJson(response, commandFailureStatus(result), result);
  } catch (error) {
    handleFailure(response, error, request);
  }
}
