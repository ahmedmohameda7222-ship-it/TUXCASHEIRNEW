import type {
  AdminPurchaseOrder,
  AdminPurchaseOrderHistory,
  AdminPurchasingWorkspace,
  AdminSupplier,
  PurchasingCommandResult,
  DirectPurchaseWorkspace,
  DirectPurchaseCommandResult,
} from '@tux/admin-contracts';
import { z } from 'zod';
import { inventoryUnitOptions, purchaseUnitCostFromTotalMinor } from '@tux/domain';

import {
  AdminAuthError,
  loadAdminSession,
  requireSessionCsrf,
  type AdminSessionContext,
} from '../../server/adminAuthService.js';
import { AdminAuthorizationError } from '../../server/authorization.js';
import { getAdminServerEnv } from '../../server/env.js';
import {
  firstHeader,
  readJsonObject,
  requireSameOrigin,
  sendJson,
  type AdminRequest,
  type AdminResponse,
} from '../../server/http.js';
import {
  createPurchasingService,
  type PurchasingStore,
} from '../../server/purchasing/purchasingService.js';
import { readAdminSessionToken } from '../../server/session.js';
import { AdminSupabaseClient, AdminSupabaseError } from '../../server/supabaseAdmin.js';

const uuidSchema = z.guid();
const nullableText = z.string().trim().max(240).nullable();
const commandIdSchema = z.string().trim().min(1).max(160);
const microsSchema = z.number().int().safe().positive();
const moneySchema = z.number().int().safe().nonnegative();

const directCommandSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('purchase.create'),
      shopId: uuidSchema,
      commandId: commandIdSchema,
      supplierId: uuidSchema.nullable(),
      note: z.string().trim().max(500).nullable(),
      lines: z
        .array(
          z
            .object({
              inventoryItemId: uuidSchema,
              purchaseUnitLabel: z.string().trim().min(1).max(120),
              quantityMicros: microsSchema,
              unitCostMinor: moneySchema,
              totalCostMinor: moneySchema.optional(),
            })
            .strict()
            .refine(
              (line) => {
                try {
                  return (
                    line.totalCostMinor === undefined ||
                    purchaseUnitCostFromTotalMinor(line.quantityMicros, line.totalCostMinor) ===
                      line.unitCostMinor
                  );
                } catch {
                  return false;
                }
              },
              { message: 'Purchase total and rounded unit price disagree.' },
            ),
        )
        .min(1)
        .max(100),
      paidAmountMinor: moneySchema,
      paidFrom: z.enum(['CASH', 'OTHER']).nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal('purchase.pay'),
      shopId: uuidSchema,
      commandId: commandIdSchema,
      purchaseId: uuidSchema,
      amountMinor: moneySchema.positive(),
      paidFrom: z.enum(['CASH', 'OTHER']),
    })
    .strict(),
  z
    .object({
      type: z.literal('purchase.return'),
      shopId: uuidSchema,
      commandId: commandIdSchema,
      purchaseId: uuidSchema,
      reason: z.string().trim().min(1).max(500),
      lines: z
        .array(z.object({ lineId: uuidSchema, quantityMicros: microsSchema }).strict())
        .min(1)
        .max(100),
      refundFrom: z.enum(['CASH', 'OTHER']).nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal('purchase.cancel'),
      shopId: uuidSchema,
      commandId: commandIdSchema,
      purchaseId: uuidSchema,
      reason: z.string().trim().min(1).max(500),
    })
    .strict(),
]);

const commandSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('supplier.update'),
      shopId: uuidSchema,
      supplierId: uuidSchema,
      expectedVersion: z.number().int().positive(),
      commandId: commandIdSchema,
      payload: z
        .object({
          name: z.string().trim().min(1).max(160),
          contactName: nullableText,
          phone: nullableText,
          email: z.string().trim().email().max(240).nullable(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('supplier.archive'),
      shopId: uuidSchema,
      supplierId: uuidSchema,
      expectedVersion: z.number().int().positive(),
      commandId: commandIdSchema,
      payload: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('supplier.restore'),
      shopId: uuidSchema,
      supplierId: uuidSchema,
      expectedVersion: z.number().int().positive(),
      commandId: commandIdSchema,
      payload: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('supplier.create'),
      shopId: uuidSchema,
      name: z.string().trim().min(1).max(160),
      contactName: nullableText,
      phone: nullableText,
      email: z.string().trim().email().max(240).nullable(),
      commandId: commandIdSchema,
    })
    .strict(),
]);

type PurchasingHistoryHeader = {
  id: string;
  supplier_reference: string | null;
  received_at?: string;
  returned_at?: string;
};

type PurchasingReceiptHistoryLine = {
  id: string;
  purchase_receipt_id: string;
  purchase_order_line_id: string;
  received_purchase_units_micros: number | string;
  purchase_unit_cost_minor: number | string;
};

type PurchasingReturnHistoryLine = {
  id: string;
  purchase_return_id: string;
  purchase_order_line_id: string;
  returned_purchase_units_micros: number | string;
};

type SupplierRow = {
  id: string;
  business_id: string;
  name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  active: boolean;
  version: number | string;
};

type PurchaseOrderRow = {
  id: string;
  shop_id: string;
  supplier_id: string;
  status: AdminPurchaseOrder['status'];
  reference: string | null;
  expected_delivery_date: string | null;
  version: number | string;
  ordered_at: string | null;
  created_at: string;
  updated_at: string;
};

type PurchaseOrderLineRow = {
  id: string;
  purchase_order_id: string;
  inventory_item_id: string;
  purchase_unit_label: string;
  base_micros_per_purchase_unit: number | string;
  ordered_purchase_units_micros: number | string;
  received_purchase_units_micros: number | string;
  returned_purchase_units_micros: number | string;
  ordered_base_micros: number | string;
  received_base_micros: number | string;
  returned_base_micros: number | string;
  expected_purchase_unit_cost_minor: number | string;
  expected_unit_cost_minor: number | string;
};

type InventoryItemRow = {
  id: string;
  name: string;
  unit_label: string;
  active: boolean;
};

type PurchaseConversionRow = {
  inventory_item_id: string;
  purchase_unit_label: string;
  base_micros_per_purchase_unit: number | string;
};

function safeInteger(value: number | string): number {
  const result = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(result)) throw new Error('purchasing_backend_contract_invalid');
  return result;
}

function finiteNumber(value: number | string): number {
  const result = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(result) || result < 0) {
    throw new Error('purchasing_backend_contract_invalid');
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

const PURCHASE_EVENT_LIMIT = 100;
const PURCHASE_EVENT_LINE_BATCH_SIZE = 100;
const PURCHASE_EVENT_LINE_PAGE_SIZE = 1_000;

async function loadPersistedPurchaseEventLines<T>(
  client: AdminSupabaseClient,
  table: string,
  parentColumn: string,
  columns: string,
  ids: readonly string[],
): Promise<T[]> {
  const results: T[] = [];
  for (let start = 0; start < ids.length; start += PURCHASE_EVENT_LINE_BATCH_SIZE) {
    const batch = ids.slice(start, start + PURCHASE_EVENT_LINE_BATCH_SIZE);
    let offset = 0;
    for (;;) {
      const page = await client.select<T[]>(
        table,
        new URLSearchParams({
          select: columns,
          [parentColumn]: `in.(${batch.join(',')})`,
          order: `${parentColumn}.asc,id.asc`,
          limit: String(PURCHASE_EVENT_LINE_PAGE_SIZE),
          offset: String(offset),
        }),
      );
      if (page.length === 0) break;
      results.push(...page);
      offset += page.length;
    }
  }
  return results;
}

const PURCHASE_ORDER_HISTORY_LIMIT = 500;
const PURCHASE_ORDER_PAGE_SIZE = 500;
const PURCHASE_ORDER_LINE_BATCH_SIZE = 100;
const PURCHASE_ORDER_LINE_PAGE_SIZE = 10_000;
const PURCHASE_ORDER_ITEM_BATCH_SIZE = 100;
const PURCHASE_ORDER_ITEM_PAGE_SIZE = 1_000;
const PURCHASABLE_ITEM_PAGE_SIZE = 10_000;
const SUPPLIER_PAGE_SIZE = 10_000;

async function loadActionablePurchaseOrders(
  client: AdminSupabaseClient,
  businessId: string,
  shopId: string,
): Promise<PurchaseOrderRow[]> {
  const rows: PurchaseOrderRow[] = [];
  let offset = 0;
  for (;;) {
    const page = await client.select<PurchaseOrderRow[]>(
      'purchase_orders',
      new URLSearchParams({
        select:
          'id,shop_id,supplier_id,status,reference,expected_delivery_date,version,ordered_at,created_at,updated_at',
        business_id: `eq.${businessId}`,
        shop_id: `eq.${shopId}`,
        status: 'in.(DRAFT,ORDERED,PARTIALLY_RECEIVED,RECEIVED)',
        order: 'created_at.desc,id.desc',
        limit: String(PURCHASE_ORDER_PAGE_SIZE),
        offset: String(offset),
      }),
    );
    if (page.length === 0) return rows;
    rows.push(...page);
    offset += page.length;
  }
}

async function loadSupplierRows(
  client: AdminSupabaseClient,
  businessId: string,
): Promise<SupplierRow[]> {
  const rows: SupplierRow[] = [];
  let offset = 0;
  for (;;) {
    const page = await client.select<SupplierRow[]>(
      'suppliers',
      new URLSearchParams({
        select: 'id,business_id,name,contact_name,phone,email,active,version',
        business_id: `eq.${businessId}`,
        order: 'name.asc,id.asc',
        limit: String(SUPPLIER_PAGE_SIZE),
        offset: String(offset),
      }),
    );
    if (page.length === 0) return rows;
    rows.push(...page);
    offset += page.length;
  }
}

async function loadPurchasableInventoryItems(
  client: AdminSupabaseClient,
  shopId: string,
): Promise<InventoryItemRow[]> {
  const rows: InventoryItemRow[] = [];
  let offset = 0;
  for (;;) {
    const page = await client.select<InventoryItemRow[]>(
      'inventory_items',
      new URLSearchParams({
        select: 'id,name,unit_label,active',
        shop_id: `eq.${shopId}`,
        active: 'eq.true',
        order: 'name.asc,id.asc',
        limit: String(PURCHASABLE_ITEM_PAGE_SIZE),
        offset: String(offset),
      }),
    );
    if (page.length === 0) return rows;
    rows.push(...page);
    offset += page.length;
  }
}

async function loadActivePurchaseUnitConversions(
  client: AdminSupabaseClient,
  shopId: string,
): Promise<PurchaseConversionRow[]> {
  const rows: PurchaseConversionRow[] = [];
  let offset = 0;
  for (;;) {
    const page = await client.select<PurchaseConversionRow[]>(
      'inventory_unit_conversions',
      new URLSearchParams({
        select: 'inventory_item_id,purchase_unit_label,base_micros_per_purchase_unit',
        shop_id: `eq.${shopId}`,
        active: 'eq.true',
        order: 'inventory_item_id.asc,purchase_unit_label.asc',
        limit: String(PURCHASABLE_ITEM_PAGE_SIZE),
        offset: String(offset),
      }),
    );
    if (page.length === 0) return rows;
    rows.push(...page);
    offset += page.length;
  }
}

async function loadPurchaseOrderItemMetadata(
  client: AdminSupabaseClient,
  shopId: string,
  inventoryItemIds: readonly string[],
): Promise<InventoryItemRow[]> {
  const rows: InventoryItemRow[] = [];
  const uniqueIds = [...new Set(inventoryItemIds)];
  for (let start = 0; start < uniqueIds.length; start += PURCHASE_ORDER_ITEM_BATCH_SIZE) {
    const batch = uniqueIds.slice(start, start + PURCHASE_ORDER_ITEM_BATCH_SIZE);
    let offset = 0;
    for (;;) {
      const page = await client.select<InventoryItemRow[]>(
        'inventory_items',
        new URLSearchParams({
          select: 'id,name,unit_label,active',
          shop_id: `eq.${shopId}`,
          id: `in.(${batch.join(',')})`,
          order: 'id.asc',
          limit: String(PURCHASE_ORDER_ITEM_PAGE_SIZE),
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

async function loadPurchaseOrderLines(
  client: AdminSupabaseClient,
  purchaseOrderIds: readonly string[],
): Promise<PurchaseOrderLineRow[]> {
  const rows: PurchaseOrderLineRow[] = [];
  for (let start = 0; start < purchaseOrderIds.length; start += PURCHASE_ORDER_LINE_BATCH_SIZE) {
    const batch = purchaseOrderIds.slice(start, start + PURCHASE_ORDER_LINE_BATCH_SIZE);
    let offset = 0;
    for (;;) {
      const page = await client.select<PurchaseOrderLineRow[]>(
        'purchase_order_lines',
        new URLSearchParams({
          select:
            'id,purchase_order_id,inventory_item_id,purchase_unit_label,base_micros_per_purchase_unit,ordered_purchase_units_micros,received_purchase_units_micros,returned_purchase_units_micros,ordered_base_micros,received_base_micros,returned_base_micros,expected_purchase_unit_cost_minor,expected_unit_cost_minor',
          purchase_order_id: `in.(${batch.join(',')})`,
          order: 'purchase_order_id.asc,id.asc',
          limit: String(PURCHASE_ORDER_LINE_PAGE_SIZE),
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

export function createPurchasingStore(client: AdminSupabaseClient): PurchasingStore {
  return {
    async loadWorkspace(shopId, businessId): Promise<AdminPurchasingWorkspace> {
      const [
        supplierRows,
        recentPurchaseOrderRows,
        actionablePurchaseOrderRows,
        inventoryRows,
        conversionRows,
      ] = await Promise.all([
        loadSupplierRows(client, businessId),
        client.select<PurchaseOrderRow[]>(
          'purchase_orders',
          new URLSearchParams({
            select:
              'id,shop_id,supplier_id,status,reference,expected_delivery_date,version,ordered_at,created_at,updated_at',
            business_id: `eq.${businessId}`,
            shop_id: `eq.${shopId}`,
            order: 'created_at.desc,id.desc',
            limit: String(PURCHASE_ORDER_HISTORY_LIMIT),
          }),
        ),
        loadActionablePurchaseOrders(client, businessId, shopId),
        loadPurchasableInventoryItems(client, shopId),
        loadActivePurchaseUnitConversions(client, shopId),
      ]);

      const purchaseOrdersById = new Map<string, PurchaseOrderRow>();
      for (const row of [...recentPurchaseOrderRows, ...actionablePurchaseOrderRows]) {
        purchaseOrdersById.set(row.id, row);
      }
      const purchaseOrderRows = [...purchaseOrdersById.values()].sort(
        (left, right) =>
          right.created_at.localeCompare(left.created_at) || right.id.localeCompare(left.id),
      );
      const purchaseOrderIds = purchaseOrderRows.map((row) => row.id);
      const lineRows =
        purchaseOrderIds.length === 0 ? [] : await loadPurchaseOrderLines(client, purchaseOrderIds);
      const purchaseOrderItemRows =
        lineRows.length === 0
          ? []
          : await loadPurchaseOrderItemMetadata(
              client,
              shopId,
              lineRows.map((line) => line.inventory_item_id),
            );

      const suppliers: AdminSupplier[] = supplierRows.map((row) => ({
        id: row.id,
        businessId: row.business_id,
        name: row.name,
        contactName: row.contact_name,
        phone: row.phone,
        email: row.email,
        active: row.active,
        version: safeInteger(row.version),
      }));
      const supplierNames = new Map(suppliers.map((supplier) => [supplier.id, supplier.name]));
      const itemNames = new Map(
        [...inventoryRows, ...purchaseOrderItemRows].map((item) => [
          item.id,
          { name: item.name, unitLabel: item.unit_label },
        ]),
      );
      const linesByOrder = new Map<string, PurchaseOrderLineRow[]>();
      for (const line of lineRows) {
        const list = linesByOrder.get(line.purchase_order_id) ?? [];
        list.push(line);
        linesByOrder.set(line.purchase_order_id, list);
      }

      return {
        shopId,
        suppliers,
        inventoryItems: inventoryRows.map((row) => {
          const units = inventoryUnitOptions(
            row.unit_label,
            conversionRows
              .filter((conversion) => conversion.inventory_item_id === row.id)
              .map((conversion) => ({
                purchaseUnitLabel: conversion.purchase_unit_label,
                baseMicrosPerPurchaseUnit: safeInteger(conversion.base_micros_per_purchase_unit),
                active: true,
              })),
          );
          return {
            id: row.id,
            name: row.name,
            unitLabel: row.unit_label,
            purchaseUnits: units.map((unit) => ({
              label: unit.label,
              baseMicrosPerPurchaseUnit: unit.baseMicrosPerUnit,
            })),
          };
        }),
        purchaseOrders: purchaseOrderRows.map((row) => ({
          id: row.id,
          shopId: row.shop_id,
          supplierId: row.supplier_id,
          supplierName: supplierNames.get(row.supplier_id) ?? 'Supplier',
          status: row.status,
          reference: row.reference,
          expectedDeliveryDate: row.expected_delivery_date,
          version: safeInteger(row.version),
          orderedAt: row.ordered_at,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          lines: (linesByOrder.get(row.id) ?? []).map((line) => {
            const orderedBaseMicros = safeInteger(line.ordered_base_micros);
            const receivedBaseMicros = safeInteger(line.received_base_micros);
            const item = itemNames.get(line.inventory_item_id);
            return {
              id: line.id,
              inventoryItemId: line.inventory_item_id,
              itemName: item?.name ?? 'Inventory item',
              unitLabel: item?.unitLabel ?? 'unit',
              purchaseUnitLabel: line.purchase_unit_label,
              baseMicrosPerPurchaseUnit: safeInteger(line.base_micros_per_purchase_unit),
              orderedPurchaseUnitsMicros: safeInteger(line.ordered_purchase_units_micros),
              receivedPurchaseUnitsMicros: safeInteger(line.received_purchase_units_micros),
              returnedPurchaseUnitsMicros: safeInteger(line.returned_purchase_units_micros),
              orderedBaseMicros,
              receivedBaseMicros,
              returnedBaseMicros: safeInteger(line.returned_base_micros),
              remainingBaseMicros: Math.max(0, orderedBaseMicros - receivedBaseMicros),
              expectedPurchaseUnitCostMinor: finiteNumber(line.expected_purchase_unit_cost_minor),
              expectedUnitCostMinor: finiteNumber(line.expected_unit_cost_minor),
            };
          }),
        })),
      };
    },

    async loadHistory(
      shopId,
      businessId,
      purchaseOrderId,
    ): Promise<AdminPurchaseOrderHistory | null> {
      // The service enforces purchasing.view. The PostgREST service client can
      // bypass RLS, so the order must also match BOTH authorized scopes here.
      const matchingOrders = await client.select<{ id: string }[]>(
        'purchase_orders',
        new URLSearchParams({
          select: 'id',
          id: `eq.${purchaseOrderId}`,
          shop_id: `eq.${shopId}`,
          business_id: `eq.${businessId}`,
          limit: '1',
        }),
      );
      if (matchingOrders.length === 0) return null;

      const [receiptHeaders, returnHeaders] = await Promise.all([
        client.select<PurchasingHistoryHeader[]>(
          'purchase_receipts',
          new URLSearchParams({
            select: 'id,supplier_reference,received_at',
            shop_id: `eq.${shopId}`,
            purchase_order_id: `eq.${purchaseOrderId}`,
            order: 'received_at.desc,id.desc',
            limit: String(PURCHASE_EVENT_LIMIT + 1),
          }),
        ),
        client.select<PurchasingHistoryHeader[]>(
          'purchase_returns',
          new URLSearchParams({
            select: 'id,supplier_reference,returned_at',
            shop_id: `eq.${shopId}`,
            purchase_order_id: `eq.${purchaseOrderId}`,
            order: 'returned_at.desc,id.desc',
            limit: String(PURCHASE_EVENT_LIMIT + 1),
          }),
        ),
      ]);
      const truncated =
        receiptHeaders.length > PURCHASE_EVENT_LIMIT || returnHeaders.length > PURCHASE_EVENT_LIMIT;
      const receipts = receiptHeaders.slice(0, PURCHASE_EVENT_LIMIT);
      const returns = returnHeaders.slice(0, PURCHASE_EVENT_LIMIT);
      const [receiptLines, returnLines] = await Promise.all([
        loadPersistedPurchaseEventLines<PurchasingReceiptHistoryLine>(
          client,
          'purchase_receipt_lines',
          'purchase_receipt_id',
          'id,purchase_receipt_id,purchase_order_line_id,received_purchase_units_micros,purchase_unit_cost_minor',
          receipts.map((row) => row.id),
        ),
        loadPersistedPurchaseEventLines<PurchasingReturnHistoryLine>(
          client,
          'purchase_return_lines',
          'purchase_return_id',
          'id,purchase_return_id,purchase_order_line_id,returned_purchase_units_micros',
          returns.map((row) => row.id),
        ),
      ]);

      const receiptsById = new Map<
        string,
        AdminPurchaseOrderHistory['events'][number]['lines'][number][]
      >();
      for (const row of receiptLines) {
        const lines = receiptsById.get(row.purchase_receipt_id) ?? [];
        lines.push({
          purchaseOrderLineId: row.purchase_order_line_id,
          quantityPurchaseUnitsMicros: safeInteger(row.received_purchase_units_micros),
          purchaseUnitCostMinor: safeInteger(row.purchase_unit_cost_minor),
        });
        receiptsById.set(row.purchase_receipt_id, lines);
      }
      const returnsById = new Map<string, Map<string, number>>();
      for (const row of returnLines) {
        const lines = returnsById.get(row.purchase_return_id) ?? new Map<string, number>();
        const next =
          (lines.get(row.purchase_order_line_id) ?? 0) +
          safeInteger(row.returned_purchase_units_micros);
        if (!Number.isSafeInteger(next)) throw new Error('purchasing_backend_contract_invalid');
        lines.set(row.purchase_order_line_id, next);
        returnsById.set(row.purchase_return_id, lines);
      }
      const events: AdminPurchaseOrderHistory['events'][number][] = [
        ...receipts.map((row) => ({
          id: row.id,
          type: 'RECEIPT' as const,
          occurredAt: row.received_at!,
          supplierReference: row.supplier_reference,
          lines: receiptsById.get(row.id) ?? [],
        })),
        ...returns.map((row) => ({
          id: row.id,
          type: 'RETURN' as const,
          occurredAt: row.returned_at!,
          supplierReference: row.supplier_reference,
          lines: [...(returnsById.get(row.id)?.entries() ?? [])].map(
            ([purchaseOrderLineId, quantityPurchaseUnitsMicros]) => ({
              purchaseOrderLineId,
              quantityPurchaseUnitsMicros,
              purchaseUnitCostMinor: null,
            }),
          ),
        })),
      ].sort(
        (left, right) =>
          right.occurredAt.localeCompare(left.occurredAt) || right.id.localeCompare(left.id),
      );

      return { shopId, purchaseOrderId, events, truncated };
    },

    createSupplier(input) {
      return client.rpc<PurchasingCommandResult>('create_supplier_v1', {
        p_employee_id: input.employeeId,
        p_business_id: input.businessId,
        p_shop_id: input.shopId,
        p_name: input.name,
        p_contact_name: input.contactName,
        p_phone: input.phone,
        p_email: input.email,
        p_command_id: input.commandId,
      });
    },

    manageSupplier(input) {
      return client.rpc<PurchasingCommandResult>('manage_supplier_v1', {
        p_employee_id: input.employeeId,
        p_shop_id: input.shopId,
        p_supplier_id: input.supplierId,
        p_expected_version: input.expectedVersion,
        p_action: input.type,
        p_payload: input.payload,
        p_command_id: input.commandId,
      });
    },

    createPurchaseOrder(input) {
      return client.rpc<PurchasingCommandResult>('create_purchase_order_v1', {
        p_employee_id: input.employeeId,
        p_business_id: input.businessId,
        p_shop_id: input.shopId,
        p_supplier_id: input.supplierId,
        p_reference: input.reference,
        p_expected_delivery_date: input.expectedDeliveryDate,
        p_lines: input.lines,
        p_command_id: input.commandId,
      });
    },

    updatePurchaseOrder(input) {
      return client.rpc<PurchasingCommandResult>('update_purchase_order_v1', {
        p_employee_id: input.employeeId,
        p_shop_id: input.shopId,
        p_purchase_order_id: input.purchaseOrderId,
        p_expected_version: input.expectedVersion,
        p_reference: input.reference,
        p_expected_delivery_date: input.expectedDeliveryDate,
      });
    },

    replaceDraftPurchaseOrderLines(input) {
      return client.rpc<PurchasingCommandResult>('replace_draft_purchase_order_lines_v1', {
        p_employee_id: input.employeeId,
        p_shop_id: input.shopId,
        p_purchase_order_id: input.purchaseOrderId,
        p_expected_version: input.expectedVersion,
        p_lines: input.lines,
        p_command_id: input.commandId,
      });
    },

    cancelPurchaseOrder(input) {
      return client.rpc<PurchasingCommandResult>('cancel_purchase_order_v1', {
        p_employee_id: input.employeeId,
        p_shop_id: input.shopId,
        p_purchase_order_id: input.purchaseOrderId,
        p_expected_version: input.expectedVersion,
        p_command_id: input.commandId,
      });
    },

    orderPurchaseOrder(input) {
      return client.rpc<PurchasingCommandResult>('order_purchase_order_v1', {
        p_employee_id: input.employeeId,
        p_shop_id: input.shopId,
        p_purchase_order_id: input.purchaseOrderId,
        p_expected_version: input.expectedVersion,
        p_command_id: input.commandId,
      });
    },

    receivePurchase(input) {
      return client.rpc<PurchasingCommandResult>('receive_purchase_order_v1', {
        p_employee_id: input.employeeId,
        p_shop_id: input.shopId,
        p_purchase_order_id: input.purchaseOrderId,
        p_command_id: input.commandId,
        p_supplier_reference: input.supplierReference,
        p_lines: input.lines,
      });
    },

    returnPurchase(input) {
      return client.rpc<PurchasingCommandResult>('return_purchase_order_v1', {
        p_employee_id: input.employeeId,
        p_shop_id: input.shopId,
        p_purchase_order_id: input.purchaseOrderId,
        p_command_id: input.commandId,
        p_supplier_reference: input.supplierReference,
        p_lines: input.lines,
      });
    },
  };
}

function failureStatus(result: PurchasingCommandResult | DirectPurchaseCommandResult): number {
  if (result.ok) return 200;
  if (
    result.code === 'stale_version' ||
    result.code.includes('exceeds') ||
    result.code.includes('conflict') ||
    result.code === 'insufficient_stock' ||
    result.code === 'business_day_not_open' ||
    result.code === 'cash_account_required'
  ) {
    return 409;
  }
  if (
    result.code === 'owner_required' ||
    result.code.includes('forbidden') ||
    result.code.includes('permission')
  )
    return 403;
  if (result.code.includes('not_found')) return 404;
  return 400;
}

function handleFailure(response: AdminResponse, error: unknown): void {
  if (error instanceof AdminAuthError) {
    sendJson(response, error.status, { error: error.code });
    return;
  }
  if (error instanceof AdminAuthorizationError) {
    sendJson(response, 403, { error: error.code });
    return;
  }
  if (error instanceof z.ZodError) {
    sendJson(response, 400, { error: 'invalid_purchasing_request' });
    return;
  }
  if (error instanceof AdminSupabaseError) {
    if (error.responseBody.includes('TUX_SUPPLIER_HAS_OUTSTANDING_PURCHASES')) {
      sendJson(response, 409, { ok: false, code: 'supplier_has_outstanding_purchases' });
      return;
    }
    if (error.responseBody.includes('TUX_ADMIN_PURCHASING_PERMISSION_REQUIRED')) {
      sendJson(response, 403, { error: 'permission_forbidden' });
      return;
    }
    console.error('Admin purchasing database request failed', { status: error.status });
    sendJson(response, 502, { error: 'admin_backend_unavailable' });
    return;
  }
  console.error('Admin purchasing request failed');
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
    const service = createPurchasingService(createPurchasingStore(client));

    if (request.method === 'GET') {
      const query = new URL(request.url ?? '/', 'http://admin.local').searchParams;
      const shopId = uuidSchema.parse(query.get('shopId'));
      const context = await loadContext(request, client, false);
      if (query.get('view') === 'direct') {
        const workspace = await client.rpc<DirectPurchaseWorkspace>(
          'admin_direct_purchase_workspace_v1',
          {
            p_employee_id: context.principal.employeeId,
            p_shop_id: shopId,
            p_inventory_item_id: query.has('inventoryItemId')
              ? uuidSchema.parse(query.get('inventoryItemId'))
              : null,
            p_offset: z.coerce
              .number()
              .int()
              .min(0)
              .max(2147482647)
              .parse(query.get('offset') ?? '0'),
            p_purchase_id: query.has('purchaseId')
              ? uuidSchema.parse(query.get('purchaseId'))
              : null,
          },
        );
        sendJson(response, 200, workspace);
        return;
      }
      if (query.has('purchaseOrderId')) {
        const purchaseOrderId = uuidSchema.parse(query.get('purchaseOrderId'));
        const history = await service.loadHistory(shopId, purchaseOrderId, context.principal);
        if (!history) {
          sendJson(response, 404, { error: 'purchase_order_not_found' });
          return;
        }
        sendJson(response, 200, history);
        return;
      }
      sendJson(response, 200, await service.loadWorkspace(shopId, context.principal));
      return;
    }

    if (!requireSameOrigin(request, response)) return;
    const payload = await readJsonObject(request);
    const context = await loadContext(request, client, true);
    if (typeof payload.type === 'string' && payload.type.startsWith('purchase.')) {
      const command = directCommandSchema.parse(payload);
      const result = await client.rpc<DirectPurchaseCommandResult>(
        'admin_direct_purchase_command_v1',
        {
          p_employee_id: context.principal.employeeId,
          p_shop_id: command.shopId,
          p_payload: command,
        },
      );
      sendJson(response, failureStatus(result), result);
      return;
    }
    if (typeof payload.type === 'string' && payload.type.startsWith('po.')) {
      sendJson(response, 410, { ok: false, code: 'purchase_order_workflow_retired' });
      return;
    }
    const command = commandSchema.parse(payload);
    let result: PurchasingCommandResult;

    switch (command.type) {
      case 'supplier.create':
        result = await service.createSupplier(command, context.principal);
        break;
      case 'supplier.update':
      case 'supplier.archive':
      case 'supplier.restore':
        result = await service.manageSupplier(command, context.principal);
        break;
    }

    sendJson(response, failureStatus(result), result);
  } catch (error) {
    handleFailure(response, error);
  }
}
