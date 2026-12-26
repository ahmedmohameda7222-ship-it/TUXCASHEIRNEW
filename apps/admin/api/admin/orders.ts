import type {
  AdminOrderCancellationResult,
  AdminOrderDetail,
  AdminOrderFinancialMutationResult,
  AdminOrderSearchResult,
  AdminOrderBusinessDaysResult,
  AdminOrderSummary,
  AdminOrderStatus,
  AdminOnlineOrderRequestsResult,
  AdminReasonCodeConfiguration,
} from '@tux/admin-contracts';
import { z } from 'zod';

import {
  AdminAuthError,
  loadAdminSession,
  requireSessionCsrf,
  type AdminSessionContext,
} from '../../server/adminAuthService.js';
import { AdminAuthorizationError, requirePermission } from '../../server/authorization.js';
import { getAdminServerEnv } from '../../server/env.js';
import {
  firstHeader,
  readJsonObject,
  requireSameOrigin,
  sendJson,
  type AdminRequest,
  type AdminResponse,
} from '../../server/http.js';
import { createOrderService, type OrderStore } from '../../server/orders/orderService.js';
import { queryOrdersKpis } from '../../server/orders/orderKpiService.js';
import { ORDER_EXPORT_MAX_ROWS, renderOrdersCsv } from '../../server/orders/orderCsvExport.js';
import {
  effectiveFinancialState,
  projectPaymentRefundBalances,
  projectReturnQuantities,
} from '../../server/orders/orderFinancialProjection.js';
import { cairoCalendarDayRange } from '../../server/orders/cairoCalendarDay.js';
import { readAdminSessionToken } from '../../server/session.js';
import { AdminRecentReauthError, requireRecentReauth } from '../../server/reauth.js';
import { AdminSupabaseClient, AdminSupabaseError } from '../../server/supabaseAdmin.js';

const uuidSchema = z.string().uuid();
const commandIdSchema = z.string().trim().min(1).max(160);
const noteSchema = z.string().trim().max(500).nullable();

export const adminReturnLineItemsSchema = z
  .array(
    z
      .object({
        orderItemId: uuidSchema,
        quantity: z.number().int().safe().positive(),
      })
      .strict(),
  )
  .min(1)
  .max(500)
  .superRefine((items, context) => {
    const seen = new Set<string>();
    for (const [index, item] of items.entries()) {
      if (seen.has(item.orderItemId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'orderItemId'],
          message: 'duplicate_return_item',
        });
      }
      seen.add(item.orderItemId);
    }
  });

const commandSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('order.cancel'),
      shopId: uuidSchema,
      orderId: uuidSchema,
      expectedOperationalRevision: z.number().int().nonnegative(),
      reasonCodeId: uuidSchema,
      note: noteSchema,
      commandId: commandIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('order.refund'),
      shopId: uuidSchema,
      orderId: uuidSchema,
      paymentId: uuidSchema,
      amountMinor: z.number().int().safe().positive(),
      reasonCodeId: uuidSchema,
      note: noteSchema,
      commandId: commandIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('order.return'),
      shopId: uuidSchema,
      orderId: uuidSchema,
      items: adminReturnLineItemsSchema,
      reasonCodeId: uuidSchema,
      note: noteSchema,
      commandId: commandIdSchema,
    })
    .strict(),
]);

type BusinessDayRow = {
  id: string;
  shop_id: string;
  status: string;
  started_at: string;
  ended_at: string | null;
};

type DeliveryStateRow = {
  order_id: string;
  state: string;
  rider_id: string | null;
};

type DeliveryEventRow = {
  id: string;
  from_state: string | null;
  to_state: string;
  employee_id: string | null;
  rider_id: string | null;
  note: string | null;
  created_at: string;
};

type DeliveryRiderRow = {
  id: string;
  display_name: string;
};

type OnlineRequestRow = {
  id: string;
  shop_id: string;
  status: 'PENDING' | 'PROCESSING' | 'ACCEPTED' | 'REJECTED';
  customer_name: string;
  normalized_phone: string | null;
  fulfillment_preference: string;
  payment_preference: string;
  trusted_items: unknown;
  items_subtotal_minor: number | string;
  created_at: string;
  resolved_at: string | null;
  accepted_order_id: string | null;
  rejection_reason: string | null;
  source_fingerprint: string | null;
  catalog_revision: string;
};

type OrderRow = {
  id: string;
  shop_id: string;
  status: AdminOrderStatus;
  operational_revision: number | string;
  source: 'POS' | 'ONLINE';
  display_order_no: number | string;
  created_at: string;
  business_day_id: string;
  operator_name_snapshot: string | null;
  items_subtotal_minor: number | string;
  discount_minor: number | string;
  service_charge_minor: number | string;
  tax_minor: number | string;
  total_minor: number | string;
  customer_contact_id: string | null;
  customer_name_snapshot: string | null;
  normalized_phone_snapshot: string | null;
  order_type_label_snapshot: string;
  order_type_behavior_snapshot: string;
  address_snapshot: string | null;
  delivery_zone_label_snapshot: string | null;
  final_delivery_fee_minor: number | string;
};

type PaymentRow = {
  id: string;
  payment_method_label_snapshot: string;
  logic_type_snapshot: string;
  allocated_minor: number | string;
  received_minor: number | string | null;
  change_minor: number | string | null;
  refund_allowed_snapshot: boolean;
};

type ItemRow = {
  id: string;
  product_id: string;
  product_name_snapshot: string;
  unit_price_minor: number | string;
  quantity: number | string;
  item_note: string | null;
  line_position: number | string;
};

type ModifierRow = {
  id: string | null;
  order_item_id: string;
  modifier_label_snapshot: string;
  unit_price_minor: number | string;
  quantity: number | string;
  position: number | string;
};

type BeverageRow = {
  order_item_id: string;
  beverage_product_id: string;
  beverage_label_snapshot: string;
  unit_index: number | string;
};

type StatusRow = {
  id: string;
  event_type: string;
  worker_name_snapshot: string | null;
  admin_employee_id: string | null;
  operational_revision: number | string;
  from_status: AdminOrderStatus | null;
  to_status: AdminOrderStatus | null;
  reason_code_id: string | null;
  reason_code_key: string | null;
  reason_label_snapshot: string | null;
  reason_family_snapshot: 'CANCELLATION' | 'REFUND_RETURN' | 'DISCOUNT_COMP' | null;
  reason_config_version: number | string | null;
  note: string | null;
  created_at: string;
};

type MovementRow = {
  id: string;
  inventory_item_id: string;
  movement_type: string;
  quantity_delta_micros: number | string;
  reserved_delta_micros: number | string;
  created_at: string;
};

type InventoryItemLabelRow = {
  id: string;
  name: string;
  unit_label: string;
};

type AuditRow = {
  id: string;
  action_type: string;
  actor_employee_id: string | null;
  created_at: string;
};

type RefundRow = {
  id: string;
  amount_minor: number | string;
  payment_id: string;
  created_by_employee_id: string;
  reason_code_id: string;
  reason_code_key: string;
  reason_label_snapshot: string;
  reason_family_snapshot: 'REFUND_RETURN';
  reason_config_version: number | string;
  note: string | null;
  state: 'PENDING_APPROVAL' | 'POSTED';
  approval_request_id: string | null;
  created_at: string;
};

type ReturnRow = {
  id: string;
  created_by_employee_id: string;
  reason_code_id: string;
  reason_code_key: string;
  reason_label_snapshot: string;
  reason_family_snapshot: 'REFUND_RETURN';
  reason_config_version: number | string;
  note: string | null;
  state: 'PENDING_APPROVAL' | 'POSTED';
  approval_request_id: string | null;
  created_at: string;
};

type ReturnItemRow = {
  return_id: string;
  order_item_id: string;
  quantity: number | string;
  amount_minor: number | string;
};

type ApprovalRow = {
  id: string;
  status: 'PENDING' | 'APPROVED' | 'EXECUTING' | 'EXECUTED' | 'REJECTED' | 'FAILED';
  requester_employee_id: string;
  approver_employee_id: string | null;
  decided_at: string | null;
  executed_at: string | null;
  decision_reason: string | null;
};

type ReasonCodeRow = {
  id: string;
  shop_id: string | null;
  reason_key: string;
  family: AdminReasonCodeConfiguration['family'];
  label: string;
  active: boolean;
  version: number | string;
};

function safeInteger(value: number | string | null): number {
  if (value === null) return 0;
  const result = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(result)) throw new Error('orders_backend_contract_invalid');
  return result;
}

function encodeCursor(row: Pick<OrderRow, 'created_at' | 'id'>): string {
  return Buffer.from(JSON.stringify([row.created_at, row.id]), 'utf8').toString('base64url');
}

function decodeCursor(value: string | null): readonly [string, string] | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      typeof parsed[0] !== 'string' ||
      typeof parsed[1] !== 'string' ||
      !Number.isFinite(Date.parse(parsed[0])) ||
      !uuidSchema.safeParse(parsed[1]).success
    ) {
      return null;
    }
    return [parsed[0], parsed[1]];
  } catch {
    return null;
  }
}

function normalizedSearchTerm(value: string | null): string {
  return (value ?? '')
    .trim()
    .slice(0, 80)
    .replace(/[,*().%]/g, '');
}

function eventStatus(row: StatusRow): AdminOrderStatus {
  if (row.to_status) return row.to_status;
  switch (row.event_type) {
    case 'MARKED_DONE':
      return 'DONE';
    case 'CANCELLED':
      return 'CANCELLED';
    case 'DELIVERY_RETURNED':
      return 'RETURNED';
    default:
      return 'ACTIVE';
  }
}

async function assertBusinessShop(
  client: AdminSupabaseClient,
  businessId: string,
  shopId: string,
): Promise<void> {
  const rows = await client.select<Array<{ shop_id: string }>>(
    'business_shops',
    new URLSearchParams({
      select: 'shop_id',
      business_id: `eq.${businessId}`,
      shop_id: `eq.${shopId}`,
      limit: '1',
    }),
  );
  if (rows.length !== 1) throw new AdminAuthorizationError('shop_forbidden');
}

export function createOrderStore(client: AdminSupabaseClient): OrderStore {
  return {
    async listBusinessDays(input): Promise<AdminOrderBusinessDaysResult> {
      await assertBusinessShop(client, input.businessId, input.shopId);
      const rows = await client.select<BusinessDayRow[]>(
        'business_days',
        new URLSearchParams({
          select: 'id,shop_id,status,started_at,ended_at',
          shop_id: `eq.${input.shopId}`,
          order: 'started_at.desc,id.desc',
          limit: '100',
        }),
      );
      return {
        shopId: input.shopId,
        days: rows.map((row) => ({
          id: row.id,
          shopId: row.shop_id,
          status: row.status,
          startedAt: row.started_at,
          endedAt: row.ended_at,
        })),
      };
    },

    async listOnlineOrderRequests(input): Promise<AdminOnlineOrderRequestsResult> {
      await assertBusinessShop(client, input.businessId, input.shopId);
      const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
      const cursor = decodeCursor(input.cursor ?? null);
      if (input.cursor && !cursor) throw new Error('invalid_online_request_cursor');
      const query = new URLSearchParams({
        select:
          'id,shop_id,status,customer_name,normalized_phone,fulfillment_preference,payment_preference,trusted_items,items_subtotal_minor,created_at,resolved_at,accepted_order_id,rejection_reason,source_fingerprint,catalog_revision',
        shop_id: `eq.${input.shopId}`,
        // Stable keyset pagination uses the immutable submission timestamp.
        // REJECTED date filtering below still uses resolved_at.
        order: 'created_at.desc,id.desc',
        limit: String(limit + 1),
      });
      if (input.status) query.set('status', `eq.${input.status}`);
      const dateColumn = input.status === 'REJECTED' ? 'resolved_at' : 'created_at';
      if (input.from) query.append(dateColumn, `gte.${input.from}`);
      if (input.to) query.append(dateColumn, `lte.${input.to}`);
      if (cursor) {
        query.set(
          'or',
          `(created_at.lt.${cursor[0]},and(created_at.eq.${cursor[0]},id.lt.${cursor[1]}))`,
        );
      }
      const rows = await client.select<OnlineRequestRow[]>('online_order_requests', query);
      const visible = rows.slice(0, limit);
      const last = rows.length > limit ? (visible.at(-1) ?? null) : null;
      return {
        shopId: input.shopId,
        nextCursor: last ? encodeCursor(last) : null,
        rows: visible.map((row) => ({
          id: row.id,
          shopId: row.shop_id,
          status: row.status,
          customerName: row.customer_name,
          normalizedPhone: row.normalized_phone,
          fulfillmentPreference: row.fulfillment_preference,
          paymentPreference: row.payment_preference,
          trustedItems: row.trusted_items,
          itemsSubtotalMinor: safeInteger(row.items_subtotal_minor),
          createdAt: row.created_at,
          resolvedAt: row.resolved_at,
          acceptedOrderId: row.accepted_order_id,
          rejectionReason: row.rejection_reason,
          sourceFingerprint: row.source_fingerprint,
          catalogRevision: row.catalog_revision,
        })),
      };
    },

    async listActionReasons(input): Promise<readonly AdminReasonCodeConfiguration[]> {
      await assertBusinessShop(client, input.businessId, input.shopId);
      const rows = await client.select<ReasonCodeRow[]>(
        'admin_reason_codes',
        new URLSearchParams({
          select: 'id,shop_id,reason_key,family,label,active,version',
          business_id: `eq.${input.businessId}`,
          or: `(shop_id.is.null,shop_id.eq.${input.shopId})`,
          active: 'eq.true',
          family: 'in.(CANCELLATION,REFUND_RETURN)',
          order: 'family.asc,reason_key.asc,shop_id.desc.nullslast',
        }),
      );
      return rows.map((row) => ({
        id: row.id,
        scope: row.shop_id === null ? 'BUSINESS' : 'SHOP',
        key: row.reason_key,
        family: row.family,
        label: row.label,
        active: row.active,
        version: safeInteger(row.version),
      }));
    },

    async searchOrders(input): Promise<AdminOrderSearchResult> {
      await assertBusinessShop(client, input.businessId, input.shopId);
      const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
      const query = new URLSearchParams({
        select:
          'id,shop_id,status,operational_revision,source,display_order_no,created_at,business_day_id,operator_name_snapshot,items_subtotal_minor,discount_minor,service_charge_minor,tax_minor,total_minor,customer_contact_id,customer_name_snapshot,normalized_phone_snapshot,order_type_label_snapshot,order_type_behavior_snapshot,address_snapshot,delivery_zone_label_snapshot,final_delivery_fee_minor',
        shop_id: `eq.${input.shopId}`,
        order: 'created_at.desc,id.desc',
        limit: String(limit + 1),
      });
      if (input.statuses && input.statuses.length > 0) {
        query.set('status', `in.(${input.statuses.join(',')})`);
      }
      if (input.source) query.set('source', `eq.${input.source}`);
      if (input.businessDayId) query.set('business_day_id', `eq.${input.businessDayId}`);
      if (input.from) query.set('created_at', `gte.${input.from}`);
      if (input.to) query.append('created_at', `lte.${input.to}`);

      const cursor = decodeCursor(input.cursor ?? null);
      if (input.cursor && !cursor) throw new Error('invalid_order_cursor');
      const cursorFilter = cursor
        ? `(created_at.lt.${cursor[0]},and(created_at.eq.${cursor[0]},id.lt.${cursor[1]}))`
        : null;

      // Each PostgREST "or" parameter addresses the same top-level predicate.
      // Combining a cursor and a search requires a single explicit AND logic tree.
      const term = normalizedSearchTerm(input.query ?? null).replace(/^#(?=\d+$)/, '');
      // UUIDs are globally unique order references, not free-text search terms.
      const exactOrderId = uuidSchema.safeParse(term).success ? term : null;
      if (exactOrderId) query.set('id', `eq.${exactOrderId}`);
      const searchFilter =
        exactOrderId || !term
          ? null
          : /^\d+$/.test(term)
            ? `(display_order_no.eq.${term},normalized_phone_snapshot.ilike.*${term}*)`
            : `(customer_name_snapshot.ilike.*${term}*,normalized_phone_snapshot.ilike.*${term}*,operator_name_snapshot.ilike.*${term}*)`;

      if (cursorFilter && searchFilter) {
        query.set('and', `(or${cursorFilter},or${searchFilter})`);
      } else if (cursorFilter) {
        query.set('or', cursorFilter);
      } else if (searchFilter) {
        query.set('or', searchFilter);
      }

      const rows = await client.select<OrderRow[]>('orders', query);
      const visible = rows.slice(0, limit);
      const next = rows.length > limit ? (visible.at(-1) ?? null) : null;
      const paymentLabels = new Map<string, Set<string>>();
      const visibleIds = new Set(
        visible.filter((row) => row.shop_id === input.shopId).map((row) => row.id),
      );
      if (visibleIds.size) {
        const payments = await client.select<
          Array<{ order_id: string; shop_id: string; payment_method_label_snapshot: string }>
        >(
          'payments',
          new URLSearchParams({
            select: 'order_id,shop_id,payment_method_label_snapshot',
            shop_id: `eq.${input.shopId}`,
            order_id: `in.(${[...visibleIds].join(',')})`,
            order: 'order_id.asc,part_index.asc',
          }),
        );
        for (const payment of payments) {
          if (
            payment.shop_id !== input.shopId ||
            !visibleIds.has(payment.order_id) ||
            !payment.payment_method_label_snapshot?.trim()
          )
            continue;
          const labels = paymentLabels.get(payment.order_id) ?? new Set<string>();
          labels.add(payment.payment_method_label_snapshot);
          paymentLabels.set(payment.order_id, labels);
        }
      }
      return {
        shopId: input.shopId,
        rows: visible.map((row) => ({
          id: row.id,
          shopId: row.shop_id,
          status: row.status,
          operationalRevision: safeInteger(row.operational_revision),
          source: row.source,
          displayOrderNo: safeInteger(row.display_order_no),
          displayOrderLabel: `#${safeInteger(row.display_order_no)}`,
          createdAt: row.created_at,
          businessDayId: row.business_day_id,
          operatorName: row.operator_name_snapshot,
          itemsSubtotalMinor: safeInteger(row.items_subtotal_minor),
          discountMinor: safeInteger(row.discount_minor),
          serviceChargeMinor: safeInteger(row.service_charge_minor),
          taxMinor: safeInteger(row.tax_minor),
          totalMinor: safeInteger(row.total_minor),
          customerName: row.customer_name_snapshot,
          normalizedPhone: row.normalized_phone_snapshot,
          orderTypeLabel: row.order_type_label_snapshot,
          paymentMethodLabels: [...(paymentLabels.get(row.id) ?? [])],
        })),
        nextCursor: next ? encodeCursor(next) : null,
      };
    },

    async getOrderDetail(input): Promise<AdminOrderDetail | null> {
      await assertBusinessShop(client, input.businessId, input.shopId);
      const orders = await client.select<OrderRow[]>(
        'orders',
        new URLSearchParams({
          select:
            'id,shop_id,status,operational_revision,source,display_order_no,created_at,business_day_id,operator_name_snapshot,items_subtotal_minor,discount_minor,service_charge_minor,tax_minor,total_minor,customer_contact_id,customer_name_snapshot,normalized_phone_snapshot,order_type_label_snapshot,order_type_behavior_snapshot,address_snapshot,delivery_zone_label_snapshot,final_delivery_fee_minor',
          id: `eq.${input.orderId}`,
          shop_id: `eq.${input.shopId}`,
          limit: '1',
        }),
      );
      const order = orders[0];
      if (!order) return null;

      const [payments, items, statusRows, movementRows, auditRows, refundRows, returnRows] =
        await Promise.all([
          client.select<PaymentRow[]>(
            'payments',
            new URLSearchParams({
              select:
                'id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,received_minor,change_minor,refund_allowed_snapshot',
              order_id: `eq.${input.orderId}`,
              shop_id: `eq.${input.shopId}`,
              order: 'part_index.asc',
            }),
          ),
          client.select<ItemRow[]>(
            'order_items',
            new URLSearchParams({
              select:
                'id,product_id,product_name_snapshot,unit_price_minor,quantity,item_note,line_position',
              order_id: `eq.${input.orderId}`,
              shop_id: `eq.${input.shopId}`,
              order: 'line_position.asc,id.asc',
            }),
          ),
          client.select<StatusRow[]>(
            'order_status_events',
            new URLSearchParams({
              select:
                'id,event_type,worker_name_snapshot,admin_employee_id,operational_revision,from_status,to_status,reason_code_id,reason_code_key,reason_label_snapshot,reason_family_snapshot,reason_config_version,note,created_at',
              order_id: `eq.${input.orderId}`,
              shop_id: `eq.${input.shopId}`,
              order: 'operational_revision.asc,created_at.asc,id.asc',
            }),
          ),
          client.select<MovementRow[]>(
            'inventory_movements',
            new URLSearchParams({
              select:
                'id,inventory_item_id,movement_type,quantity_delta_micros,reserved_delta_micros,created_at',
              order_id: `eq.${input.orderId}`,
              shop_id: `eq.${input.shopId}`,
              order: 'created_at.asc,id.asc',
            }),
          ),
          client.select<AuditRow[]>(
            'admin_audit_events',
            new URLSearchParams({
              select: 'id,action_type,actor_employee_id,created_at',
              business_id: `eq.${input.businessId}`,
              shop_id: `eq.${input.shopId}`,
              entity_type: 'eq.ORDER',
              entity_id: `eq.${input.orderId}`,
              order: 'created_at.asc,id.asc',
            }),
          ),
          client.select<RefundRow[]>(
            'admin_order_refunds',
            new URLSearchParams({
              select:
                'id,payment_id,amount_minor,created_by_employee_id,reason_code_id,reason_code_key,reason_label_snapshot,reason_family_snapshot,reason_config_version,note,state,approval_request_id,created_at',
              business_id: `eq.${input.businessId}`,
              shop_id: `eq.${input.shopId}`,
              order_id: `eq.${input.orderId}`,
              order: 'created_at.asc,id.asc',
            }),
          ),
          client.select<ReturnRow[]>(
            'admin_order_returns',
            new URLSearchParams({
              select:
                'id,created_by_employee_id,reason_code_id,reason_code_key,reason_label_snapshot,reason_family_snapshot,reason_config_version,note,state,approval_request_id,created_at',
              business_id: `eq.${input.businessId}`,
              shop_id: `eq.${input.shopId}`,
              order_id: `eq.${input.orderId}`,
              order: 'created_at.asc,id.asc',
            }),
          ),
        ]);

      const isDelivery = order.order_type_behavior_snapshot === 'DELIVERY';
      const [deliveryStates, deliveryEvents] = isDelivery
        ? await Promise.all([
            client.select<DeliveryStateRow[]>(
              'delivery_order_states',
              new URLSearchParams({
                select: 'order_id,state,rider_id',
                business_id: `eq.${input.businessId}`,
                shop_id: `eq.${input.shopId}`,
                order_id: `eq.${input.orderId}`,
                limit: '1',
              }),
            ),
            client.select<DeliveryEventRow[]>(
              'delivery_order_state_events',
              new URLSearchParams({
                select: 'id,from_state,to_state,employee_id,rider_id,note,created_at',
                business_id: `eq.${input.businessId}`,
                shop_id: `eq.${input.shopId}`,
                order_id: `eq.${input.orderId}`,
                order: 'created_at.asc,id.asc',
              }),
            ),
          ])
        : [[], []];
      const deliveryRiderId = deliveryStates[0]?.rider_id ?? null;
      const riderRows = deliveryRiderId
        ? await client.select<DeliveryRiderRow[]>(
            'delivery_riders',
            new URLSearchParams({
              select: 'id,display_name',
              business_id: `eq.${input.businessId}`,
              shop_id: `eq.${input.shopId}`,
              id: `eq.${deliveryRiderId}`,
              limit: '1',
            }),
          )
        : [];

      const itemIds = items.map((item) => item.id);
      const inventoryItemIds = [
        ...new Set(movementRows.map((movement) => movement.inventory_item_id)),
      ];
      const [modifiers, beverages, inventoryItemLabels] =
        itemIds.length === 0
          ? [
              [],
              [],
              inventoryItemIds.length === 0
                ? []
                : await client.select<InventoryItemLabelRow[]>(
                    'inventory_items',
                    new URLSearchParams({
                      select: 'id,name,unit_label',
                      shop_id: `eq.${input.shopId}`,
                      id: `in.(${inventoryItemIds.join(',')})`,
                    }),
                  ),
            ]
          : await Promise.all([
              client.select<ModifierRow[]>(
                'order_item_modifiers',
                new URLSearchParams({
                  select:
                    'id,order_item_id,modifier_label_snapshot,unit_price_minor,quantity,position',
                  order_item_id: `in.(${itemIds.join(',')})`,
                  shop_id: `eq.${input.shopId}`,
                  order: 'order_item_id.asc,position.asc',
                }),
              ),
              client.select<BeverageRow[]>(
                'order_item_combo_beverages',
                new URLSearchParams({
                  select: 'order_item_id,beverage_product_id,beverage_label_snapshot,unit_index',
                  order_item_id: `in.(${itemIds.join(',')})`,
                  shop_id: `eq.${input.shopId}`,
                  order: 'order_item_id.asc,unit_index.asc',
                }),
              ),
              inventoryItemIds.length === 0
                ? Promise.resolve([])
                : client.select<InventoryItemLabelRow[]>(
                    'inventory_items',
                    new URLSearchParams({
                      select: 'id,name,unit_label',
                      shop_id: `eq.${input.shopId}`,
                      id: `in.(${inventoryItemIds.join(',')})`,
                    }),
                  ),
            ]);

      const inventoryItemLabelsById = new Map(inventoryItemLabels.map((item) => [item.id, item]));

      const returnIds = returnRows.map((row) => row.id);
      const returnItemRows =
        returnIds.length === 0
          ? []
          : await client.select<ReturnItemRow[]>(
              'admin_order_return_items',
              new URLSearchParams({
                select: 'return_id,order_item_id,quantity,amount_minor',
                return_id: `in.(${returnIds.join(',')})`,
                order: 'created_at.asc,id.asc',
              }),
            );

      const approvalIds = [
        ...new Set(
          [...refundRows, ...returnRows]
            .map((row) => row.approval_request_id)
            .filter((id): id is string => id !== null),
        ),
      ];
      const approvalRows =
        approvalIds.length === 0
          ? []
          : await client.select<ApprovalRow[]>(
              'admin_approval_requests',
              new URLSearchParams({
                select:
                  'id,status,requester_employee_id,approver_employee_id,decided_at,executed_at,decision_reason',
                id: `in.(${approvalIds.join(',')})`,
                business_id: `eq.${input.businessId}`,
                shop_id: `eq.${input.shopId}`,
              }),
            );
      const approvalsById = new Map(approvalRows.map((approval) => [approval.id, approval]));
      const approvalFor = (id: string | null) => (id === null ? undefined : approvalsById.get(id));
      const effectiveState = (row: RefundRow | ReturnRow) =>
        effectiveFinancialState(row.state, approvalFor(row.approval_request_id)?.status ?? null);
      const paymentBalances = projectPaymentRefundBalances(
        payments.map((payment) => ({
          id: payment.id,
          allocatedMinor: safeInteger(payment.allocated_minor),
          refundAllowedSnapshot: payment.refund_allowed_snapshot,
        })),
        refundRows.map((refund) => ({
          paymentId: refund.payment_id,
          amountMinor: safeInteger(refund.amount_minor),
          state: effectiveState(refund),
        })),
      );
      const returnQuantities = projectReturnQuantities(
        items.map((item) => ({ id: item.id, quantity: safeInteger(item.quantity) })),
        returnItemRows.flatMap((line) => {
          const parent = returnRows.find((itemReturn) => itemReturn.id === line.return_id);
          return parent
            ? [
                {
                  orderItemId: line.order_item_id,
                  quantity: safeInteger(line.quantity),
                  state: effectiveState(parent),
                },
              ]
            : [];
        }),
      );

      const financialEvents = [
        ...refundRows.map((refund) => ({
          id: refund.id,
          kind: 'REFUND' as const,
          state: effectiveState(refund),
          paymentId: refund.payment_id,
          requestedByEmployeeId: refund.created_by_employee_id,
          approvedByEmployeeId:
            approvalFor(refund.approval_request_id)?.approver_employee_id ?? null,
          decidedAt: approvalFor(refund.approval_request_id)?.decided_at ?? null,
          executedAt: approvalFor(refund.approval_request_id)?.executed_at ?? null,
          decisionReason: approvalFor(refund.approval_request_id)?.decision_reason ?? null,
          amountMinor: safeInteger(refund.amount_minor),
          approvalRequestId: refund.approval_request_id,
          reason: {
            id: refund.reason_code_id,
            key: refund.reason_code_key,
            label: refund.reason_label_snapshot,
            family: refund.reason_family_snapshot,
            configurationVersion: safeInteger(refund.reason_config_version),
          },
          note: refund.note,
          createdAt: refund.created_at,
        })),
        ...returnRows.map((orderReturn) => ({
          id: orderReturn.id,
          kind: 'RETURN' as const,
          state: effectiveState(orderReturn),
          requestedByEmployeeId: orderReturn.created_by_employee_id,
          approvedByEmployeeId:
            approvalFor(orderReturn.approval_request_id)?.approver_employee_id ?? null,
          decidedAt: approvalFor(orderReturn.approval_request_id)?.decided_at ?? null,
          executedAt: approvalFor(orderReturn.approval_request_id)?.executed_at ?? null,
          decisionReason: approvalFor(orderReturn.approval_request_id)?.decision_reason ?? null,
          amountMinor: returnItemRows
            .filter((item) => item.return_id === orderReturn.id)
            .reduce((total, item) => total + safeInteger(item.amount_minor), 0),
          approvalRequestId: orderReturn.approval_request_id,
          returnItems: returnItemRows
            .filter((line) => line.return_id === orderReturn.id)
            .map((line) => ({
              orderItemId: line.order_item_id,
              productName:
                items.find((item) => item.id === line.order_item_id)?.product_name_snapshot ??
                'Historical item',
              quantity: safeInteger(line.quantity),
              valuationMinor: safeInteger(line.amount_minor),
            })),
          reason: {
            id: orderReturn.reason_code_id,
            key: orderReturn.reason_code_key,
            label: orderReturn.reason_label_snapshot,
            family: orderReturn.reason_family_snapshot,
            configurationVersion: safeInteger(orderReturn.reason_config_version),
          },
          note: orderReturn.note,
          createdAt: orderReturn.created_at,
        })),
      ].sort((left, right) => left.createdAt.localeCompare(right.createdAt));

      return {
        id: order.id,
        shopId: order.shop_id,
        status: order.status,
        operationalRevision: safeInteger(order.operational_revision),
        source: order.source,
        displayOrderNo: safeInteger(order.display_order_no),
        displayOrderLabel: `#${safeInteger(order.display_order_no)}`,
        createdAt: order.created_at,
        businessDayId: order.business_day_id,
        operatorName: order.operator_name_snapshot,
        itemsSubtotalMinor: safeInteger(order.items_subtotal_minor),
        discountMinor: safeInteger(order.discount_minor),
        serviceChargeMinor: safeInteger(order.service_charge_minor),
        taxMinor: safeInteger(order.tax_minor),
        totalMinor: safeInteger(order.total_minor),
        customer:
          order.customer_contact_id ||
          order.customer_name_snapshot ||
          order.normalized_phone_snapshot
            ? {
                contactId: order.customer_contact_id,
                name: order.customer_name_snapshot,
                normalizedPhone: order.normalized_phone_snapshot,
              }
            : null,
        fulfillment: {
          orderTypeLabel: order.order_type_label_snapshot,
          behavior: order.order_type_behavior_snapshot,
          address: order.address_snapshot,
          deliveryZoneLabel: order.delivery_zone_label_snapshot,
          finalDeliveryFeeMinor: safeInteger(order.final_delivery_fee_minor),
        },
        delivery: isDelivery
          ? {
              state: deliveryStates[0]?.state ?? null,
              riderName: riderRows[0]?.display_name ?? null,
              timeline: deliveryEvents.map((event) => ({
                id: event.id,
                fromState: event.from_state,
                toState: event.to_state,
                employeeId: event.employee_id,
                riderId: event.rider_id,
                note: event.note,
                createdAt: event.created_at,
              })),
            }
          : null,
        payments: payments.map((payment) => ({
          id: payment.id,
          methodLabel: payment.payment_method_label_snapshot,
          logicType: payment.logic_type_snapshot,
          allocatedMinor: safeInteger(payment.allocated_minor),
          receivedMinor:
            payment.received_minor === null ? null : safeInteger(payment.received_minor),
          changeMinor: payment.change_minor === null ? null : safeInteger(payment.change_minor),
          refundAllowedSnapshot: payment.refund_allowed_snapshot,
          ...paymentBalances.get(payment.id),
        })),
        items: items.map((item) => ({
          id: item.id,
          productId: item.product_id,
          productName: item.product_name_snapshot,
          quantity: safeInteger(item.quantity),
          unitPriceMinor: safeInteger(item.unit_price_minor),
          itemNote: item.item_note,
          ...returnQuantities.get(item.id),
          modifiers: modifiers
            .filter((modifier) => modifier.order_item_id === item.id)
            .map((modifier) => ({
              id: modifier.id,
              label: modifier.modifier_label_snapshot,
              quantity: safeInteger(modifier.quantity),
              unitPriceMinor: safeInteger(modifier.unit_price_minor),
            })),
          comboBeverages: beverages
            .filter((beverage) => beverage.order_item_id === item.id)
            .map((beverage) => ({
              productId: beverage.beverage_product_id,
              label: beverage.beverage_label_snapshot,
            })),
        })),
        statusHistory: statusRows.map((event) => ({
          id: event.id,
          eventType: event.event_type,
          operationalRevision: safeInteger(event.operational_revision),
          fromStatus: event.from_status,
          toStatus: eventStatus(event),
          workerName: event.worker_name_snapshot,
          adminEmployeeId: event.admin_employee_id,
          reason:
            event.reason_code_id &&
            event.reason_code_key &&
            event.reason_label_snapshot &&
            event.reason_family_snapshot &&
            event.reason_config_version !== null
              ? {
                  id: event.reason_code_id,
                  key: event.reason_code_key,
                  label: event.reason_label_snapshot,
                  family: event.reason_family_snapshot,
                  configurationVersion: safeInteger(event.reason_config_version),
                }
              : null,
          note: event.note,
          createdAt: event.created_at,
        })),
        financialEvents,
        inventoryMovements: movementRows.map((movement) => {
          const item = inventoryItemLabelsById.get(movement.inventory_item_id);
          return {
            id: movement.id,
            inventoryItemId: movement.inventory_item_id,
            ...(item ? { inventoryItemName: item.name, unitLabel: item.unit_label } : {}),
            movementType: movement.movement_type,
            quantityDeltaMicros: safeInteger(movement.quantity_delta_micros),
            reservedDeltaMicros: safeInteger(movement.reserved_delta_micros),
            createdAt: movement.created_at,
          };
        }),
        auditEvents: auditRows.map((event) => ({
          id: event.id,
          actionType: event.action_type,
          actorEmployeeId: event.actor_employee_id,
          createdAt: event.created_at,
        })),
      };
    },

    cancelActiveOrder(input) {
      return client.rpc<AdminOrderCancellationResult>('cancel_admin_order_v1', {
        p_employee_id: input.employeeId,
        p_shop_id: input.shopId,
        p_order_id: input.orderId,
        p_reason_code_id: input.reasonCodeId,
        p_expected_operational_revision: input.expectedOperationalRevision,
        p_note: input.note,
        p_command_id: input.commandId,
        p_business_id: input.businessId,
      });
    },

    requestRefund(input) {
      return client.rpc<AdminOrderFinancialMutationResult>('request_admin_order_refund_v1', {
        p_employee_id: input.employeeId,
        p_shop_id: input.shopId,
        p_order_id: input.orderId,
        p_payment_id: input.paymentId,
        p_amount_minor: input.amountMinor,
        p_reason_code_id: input.reasonCodeId,
        p_note: input.note,
        p_command_id: input.commandId,
        p_business_id: input.businessId,
      });
    },

    returnOrderItems(input) {
      return client.rpc<AdminOrderFinancialMutationResult>('return_admin_order_items_v1', {
        p_employee_id: input.employeeId,
        p_shop_id: input.shopId,
        p_order_id: input.orderId,
        p_items: input.items,
        p_reason_code_id: input.reasonCodeId,
        p_note: input.note,
        p_command_id: input.commandId,
        p_business_id: input.businessId,
      });
    },
  };
}

export function requireOrdersWriteReauthentication(
  reauthenticatedAt: string | null,
  now = new Date(),
): void {
  requireRecentReauth({ reauthenticated_at: reauthenticatedAt }, 300, now);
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
    requireOrdersWriteReauthentication(context.session.reauthenticated_at);
  }
  return context;
}

function sendMutationResult(
  response: AdminResponse,
  result: AdminOrderCancellationResult | AdminOrderFinancialMutationResult,
): void {
  if (result.ok) {
    sendJson(response, 200, result);
    return;
  }
  if (
    result.code.includes('conflict') ||
    result.code.includes('stale') ||
    result.code.includes('exceed') ||
    result.code.includes('not_active')
  ) {
    sendJson(response, 409, result);
    return;
  }
  if (result.code.includes('permission') || result.code.includes('forbidden')) {
    sendJson(response, 403, result);
    return;
  }
  if (result.code.includes('not_found')) {
    sendJson(response, 404, result);
    return;
  }
  sendJson(response, 400, result);
}

export function classifyPaidOrderCancellationDatabaseError(
  responseBody: string,
): { status: 409; error: 'paid_active_cancellation_requires_settlement' } | null {
  if (responseBody.includes('TUX_ADMIN_PAID_CANCEL_REQUIRES_SETTLEMENT')) {
    return { status: 409, error: 'paid_active_cancellation_requires_settlement' };
  }
  return null;
}

export function classifyOrderRefundDatabaseError(
  responseBody: string,
): { status: 409; error: 'payment_refund_not_allowed' } | null {
  if (responseBody.includes('TUX_ADMIN_PAYMENT_REFUND_NOT_ALLOWED')) {
    return { status: 409, error: 'payment_refund_not_allowed' };
  }
  return null;
}

export function classifyOrderReadInputError(
  error: unknown,
): { status: 400 | 403 | 502; error: string } | null {
  if (!(error instanceof Error)) return null;
  if (error.message === 'invalid_order_cursor') {
    return { status: 400, error: 'invalid_order_cursor' };
  }
  if (
    error.message === 'invalid_orders_kpi_range' ||
    error.message === 'orders_kpi_range_invalid'
  ) {
    return { status: 400, error: 'invalid_orders_kpi_range' };
  }
  if (error.message === 'permission_forbidden') {
    return { status: 403, error: 'permission_forbidden' };
  }
  if (error.message === 'orders_kpi_overflow' || error.message === 'orders_kpis_invalid') {
    return { status: 502, error: 'admin_backend_unavailable' };
  }
  if (error.message === 'invalid_orders_date_filter') {
    return { status: 400, error: 'invalid_orders_date_filter' };
  }
  return null;
}

function handleFailure(response: AdminResponse, error: unknown): void {
  if (error instanceof AdminAuthError || error instanceof AdminRecentReauthError) {
    sendJson(response, error.status, { error: error.code });
    return;
  }
  if (error instanceof AdminAuthorizationError) {
    sendJson(response, 403, { error: error.code });
    return;
  }
  if (error instanceof z.ZodError) {
    sendJson(response, 400, { error: 'invalid_orders_request' });
    return;
  }
  const invalidReadInput = classifyOrderReadInputError(error);
  if (invalidReadInput) {
    sendJson(response, invalidReadInput.status, { error: invalidReadInput.error });
    return;
  }
  if (error instanceof AdminSupabaseError) {
    const cancellationSafetyFailure = classifyPaidOrderCancellationDatabaseError(
      error.responseBody,
    );
    if (cancellationSafetyFailure) {
      sendJson(response, cancellationSafetyFailure.status, {
        error: cancellationSafetyFailure.error,
      });
      return;
    }
    const refundPolicyFailure = classifyOrderRefundDatabaseError(error.responseBody);
    if (refundPolicyFailure) {
      sendJson(response, refundPolicyFailure.status, { error: refundPolicyFailure.error });
      return;
    }
    if (error.responseBody.includes('TUX_ADMIN_ORDER_PERMISSION_REQUIRED')) {
      sendJson(response, 403, { error: 'permission_forbidden' });
      return;
    }
    const stale = error.responseBody.match(/TUX_ORDER_STALE_OPERATIONAL_REVISION:([A-Z_]+):(\d+)/);
    if (stale) {
      sendJson(response, 409, {
        error: 'stale_operational_revision',
        canonicalStatus: stale[1],
        canonicalOperationalRevision: Number(stale[2]),
      });
      return;
    }
    if (error.responseBody.includes('TUX_ADMIN_ORDER_REASON_INVALID')) {
      sendJson(response, 400, { error: 'invalid_reason_code' });
      return;
    }
    console.error('Admin orders database request failed', { status: error.status });
    sendJson(response, 502, { error: 'admin_backend_unavailable' });
    return;
  }
  console.error('Admin orders request failed');
  sendJson(response, 500, { error: 'admin_request_failed' });
}

export default async function handler(
  request: AdminRequest,
  response: AdminResponse,
): Promise<void> {
  const routedUrl = new URL(request.url ?? '/', 'http://admin.local');
  if (routedUrl.searchParams.get('__adminResource') === 'alerts') {
    routedUrl.searchParams.delete('__adminResource');
    request.url = routedUrl.pathname + (routedUrl.search ? routedUrl.search : '');
    await (await import('../../server/alerts/alertsApi.js')).handleAlertsRequest(request, response);
    return;
  }
  if (routedUrl.searchParams.get('__adminResource') === 'operations-health') {
    routedUrl.searchParams.delete('__adminResource');
    request.url = routedUrl.pathname + (routedUrl.search ? routedUrl.search : '');
    await (
      await import('../../server/operations/operationsHealthApi.js')
    ).handleOperationsHealthRequest(request, response);
    return;
  }
  if (routedUrl.searchParams.get('__adminResource') === 'whatsapp') {
    routedUrl.searchParams.delete('__adminResource');
    request.url = routedUrl.pathname + (routedUrl.search ? routedUrl.search : '');
    await (
      await import('../../server/whatsapp/whatsappAdminApi.js')
    ).handleWhatsAppAdminRequest(request, response);
    return;
  }
  if (routedUrl.searchParams.get('__adminResource') === 'finance') {
    routedUrl.searchParams.delete('__adminResource');
    request.url = routedUrl.pathname + (routedUrl.search ? routedUrl.search : '');
    await (
      await import('../../server/finance/financeApi.js')
    ).handleFinanceRequest(request, response);
    return;
  }
  if (routedUrl.searchParams.get('__adminResource') === 'reports') {
    routedUrl.searchParams.delete('__adminResource');
    request.url = routedUrl.pathname + (routedUrl.search ? routedUrl.search : '');
    await (
      await import('../../server/reports/reportApi.js')
    ).handleReportsRequest(request, response);
    return;
  }
  if (routedUrl.searchParams.get('__adminResource') === 'delivery') {
    routedUrl.searchParams.delete('__adminResource');
    request.url = routedUrl.pathname + (routedUrl.search ? routedUrl.search : '');
    await (
      await import('../../server/delivery/deliveryApi.js')
    ).handleDeliveryRequest(request, response);
    return;
  }

  if (routedUrl.searchParams.get('__adminResource') === 'customers') {
    routedUrl.searchParams.delete('__adminResource');
    request.url = routedUrl.pathname + (routedUrl.search ? routedUrl.search : '');
    if (routedUrl.searchParams.has('view') || routedUrl.searchParams.get('surface') === 'crm') {
      await (await import('../../server/customers/crmApi.js')).handleCrmRequest(request, response);
      return;
    }
    await (
      await import('../../server/customers/customerApi.js')
    ).handleCustomersRequest(request, response);
    return;
  }

  if (routedUrl.searchParams.get('__adminResource') === 'staff') {
    routedUrl.searchParams.delete('__adminResource');
    request.url = routedUrl.pathname + (routedUrl.search ? routedUrl.search : '');
    await (await import('../../server/staff/staffApi.js')).handleStaffRequest(request, response);
    return;
  }

  if (request.method !== 'GET' && request.method !== 'POST') {
    response.setHeader('allow', 'GET, POST');
    sendJson(response, 405, { error: 'method_not_allowed' });
    return;
  }

  try {
    const client = new AdminSupabaseClient(getAdminServerEnv());
    const service = createOrderService(createOrderStore(client));

    if (request.method === 'GET') {
      const url = new URL(request.url ?? '/', 'http://admin.local');
      const shopId = uuidSchema.parse(url.searchParams.get('shopId'));
      const context = await loadContext(request, client, false);
      if (url.searchParams.get('view') === 'kpis') {
        sendJson(
          response,
          200,
          await queryOrdersKpis(
            {
              shopId,
              from: url.searchParams.get('from'),
              to: url.searchParams.get('to'),
            },
            context.principal,
            client,
          ),
        );
        return;
      }
      if (url.searchParams.get('view') === 'business-days') {
        sendJson(response, 200, await service.listBusinessDays({ shopId }, context.principal));
        return;
      }
      if (url.searchParams.get('view') === 'export') {
        requirePermission(context.principal, 'reports.view', shopId);
        const requestedStatuses = url.searchParams
          .getAll('status')
          .filter((value): value is AdminOrderStatus =>
            ['ACTIVE', 'DONE', 'CANCELLED', 'RETURNED'].includes(value),
          );
        const rawSource = url.searchParams.get('source');
        const source = rawSource === 'POS' || rawSource === 'ONLINE' ? rawSource : null;
        let cursor: string | null = null;
        const rows: AdminOrderSummary[] = [];
        do {
          const page = await service.searchOrders(
            {
              shopId,
              query: url.searchParams.get('q'),
              statuses: requestedStatuses,
              source,
              businessDayId: url.searchParams.get('businessDayId')
                ? uuidSchema.parse(url.searchParams.get('businessDayId'))
                : null,
              from: url.searchParams.get('from'),
              to: url.searchParams.get('to'),
              cursor,
              limit: Math.min(100, ORDER_EXPORT_MAX_ROWS - rows.length),
            },
            context.principal,
          );
          rows.push(...page.rows);
          cursor = page.nextCursor;
        } while (cursor && rows.length < ORDER_EXPORT_MAX_ROWS);

        response.statusCode = 200;
        response.setHeader('content-type', 'text/csv; charset=utf-8');
        response.setHeader('content-disposition', 'attachment; filename="tux-orders.csv"');
        response.setHeader('cache-control', 'no-store');
        response.setHeader('x-content-type-options', 'nosniff');
        response.setHeader('x-tux-export-truncated', cursor ? 'true' : 'false');
        response.end(renderOrdersCsv(rows));
        return;
      }
      if (url.searchParams.get('view') === 'online-requests') {
        const rawStatus = url.searchParams.get('status');
        const status =
          rawStatus === 'PENDING' ||
          rawStatus === 'PROCESSING' ||
          rawStatus === 'ACCEPTED' ||
          rawStatus === 'REJECTED'
            ? rawStatus
            : null;
        const day = url.searchParams.get('date');
        const dateRange = day ? cairoCalendarDayRange(day) : null;
        if (day && !dateRange) {
          sendJson(response, 400, { error: 'invalid_orders_date_filter' });
          return;
        }
        const from = dateRange?.from ?? url.searchParams.get('from');
        const to = dateRange?.to ?? url.searchParams.get('to');
        const cursor = url.searchParams.get('cursor');
        if (cursor && !decodeCursor(cursor)) {
          sendJson(response, 400, { error: 'invalid_online_request_cursor' });
          return;
        }
        const rawLimit = Number(url.searchParams.get('limit') ?? '50');
        const limit = Number.isSafeInteger(rawLimit) ? rawLimit : 50;
        const parseOptionalInstant = (value: string | null): string | null => {
          if (!value) return null;
          if (
            !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) ||
            !Number.isFinite(Date.parse(value))
          ) {
            throw new Error('invalid_orders_date_filter');
          }
          return value;
        };
        sendJson(
          response,
          200,
          await service.listOnlineOrderRequests(
            {
              shopId,
              status,
              from: parseOptionalInstant(from),
              to: parseOptionalInstant(to),
              cursor,
              limit,
            },
            context.principal,
          ),
        );
        return;
      }
      if (url.searchParams.get('view') === 'action-reasons') {
        sendJson(response, 200, {
          reasons: await service.listActionReasons({ shopId }, context.principal),
        });
        return;
      }
      const orderId = url.searchParams.get('orderId');
      if (orderId) {
        const detail = await service.getOrderDetail(
          { shopId, orderId: uuidSchema.parse(orderId) },
          context.principal,
        );
        if (!detail) {
          sendJson(response, 404, { error: 'order_not_found' });
          return;
        }
        sendJson(response, 200, detail);
        return;
      }

      const statuses = url.searchParams
        .getAll('status')
        .filter((value): value is AdminOrderStatus =>
          ['ACTIVE', 'DONE', 'CANCELLED', 'RETURNED'].includes(value),
        );
      const sourceValue = url.searchParams.get('source');
      const source = sourceValue === 'POS' || sourceValue === 'ONLINE' ? sourceValue : null;
      const rawLimit = Number(url.searchParams.get('limit') ?? '50');
      const limit = Number.isSafeInteger(rawLimit) ? rawLimit : 50;
      const result = await service.searchOrders(
        {
          shopId,
          query: url.searchParams.get('q'),
          statuses,
          source,
          businessDayId: url.searchParams.get('businessDayId')
            ? uuidSchema.parse(url.searchParams.get('businessDayId'))
            : null,
          from: url.searchParams.get('from'),
          to: url.searchParams.get('to'),
          cursor: url.searchParams.get('cursor'),
          limit,
        },
        context.principal,
      );
      sendJson(response, 200, result);
      return;
    }

    if (!requireSameOrigin(request, response)) return;
    const command = commandSchema.parse(await readJsonObject(request));
    const context = await loadContext(request, client, true);

    switch (command.type) {
      case 'order.cancel':
        sendMutationResult(response, await service.cancelActiveOrder(command, context.principal));
        return;
      case 'order.refund':
        sendMutationResult(response, await service.requestRefund(command, context.principal));
        return;
      case 'order.return':
        sendMutationResult(response, await service.returnOrderItems(command, context.principal));
        return;
    }
  } catch (error) {
    handleFailure(response, error);
  }
}
