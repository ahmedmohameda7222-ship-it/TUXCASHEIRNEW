import { z } from 'zod';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
const uuidSchema = z.guid();
export type OrderIdentityRow = {
  id: string;
  shop_id?: string;
  source?: 'POS' | 'ONLINE';
  display_order_no: string | number;
  pos_order_number?: string | null;
  snapshot_display_order_label?: string | null;
  snapshot_online_order_number?: string | null;
};
export const identitySelect =
  'id,shop_id,source,display_order_no,pos_order_number:snapshot_json->>posOrderNumber,snapshot_display_order_label:snapshot_json->>displayOrderLabel,snapshot_online_order_number:snapshot_json->>onlineOrderNumber';
export const onlineNumberPattern = /^ON-[1-9]\d{0,15}$/;
export const posNumberPattern = /^POS-[1-9]\d{0,15}$/;
const referenceSchema = z
  .object({
    requestId: uuidSchema,
    acceptedOrderId: uuidSchema.nullable(),
    onlineOrderNumber: z.string().regex(onlineNumberPattern),
    customerRejectionReason: z.string().max(240).nullable(),
  })
  .strict();
export type OnlineReference = z.infer<typeof referenceSchema>;

// Only the trusted BFF calls this service-only RPC, after assertBusinessShop.
// Never obtain or return the tracking capability or the financial snapshot.
export async function readOnlineReferences(
  client: AdminSupabaseClient,
  shopId: string,
  requestIds: string[],
  orderIds: string[],
  number: string | null = null,
): Promise<OnlineReference[]> {
  if (!requestIds.length && !orderIds.length && number === null) return [];
  const refs = z
    .array(referenceSchema)
    .max(200)
    .parse(
      await client.rpc<unknown>('read_tux_admin_online_order_numbers_v1', {
        p_shop_id: shopId,
        p_request_ids: requestIds,
        p_order_ids: orderIds,
        p_order_number: number,
      }),
    );
  const seenRequests = new Set<string>();
  const seenOrders = new Set<string>();
  for (const ref of refs) {
    if (
      !(
        requestIds.includes(ref.requestId) ||
        (ref.acceptedOrderId !== null && orderIds.includes(ref.acceptedOrderId)) ||
        (number !== null && ref.onlineOrderNumber === number)
      ) ||
      seenRequests.has(ref.requestId) ||
      (ref.acceptedOrderId !== null && seenOrders.has(ref.acceptedOrderId))
    )
      throw new Error('orders_backend_contract_invalid');
    seenRequests.add(ref.requestId);
    if (ref.acceptedOrderId !== null) seenOrders.add(ref.acceptedOrderId);
  }
  return refs;
}
/** Exact ON search is a bounded, keyset-paged lookup of accepted UUIDs.
 * Display labels can repeat, identities cannot. */
export async function searchOnlineReferences(
  client: AdminSupabaseClient,
  shopId: string,
  number: string,
  options: {
    statuses?: readonly string[];
    businessDayId?: string | null;
    from?: string | null;
    to?: string | null;
    cursor?: readonly [string, string] | null;
    limit: number;
  },
): Promise<OnlineReference[]> {
  const refs = z
    .array(referenceSchema)
    .max(options.limit)
    .parse(
      await client.rpc<unknown>('search_tux_admin_online_order_references_v2', {
        p_shop_id: shopId,
        p_order_number: number,
        p_statuses: options.statuses ?? null,
        p_business_day_id: options.businessDayId ?? null,
        p_from: options.from ?? null,
        p_to: options.to ?? null,
        p_before_created_at: options.cursor?.[0] ?? null,
        p_before_id: options.cursor?.[1] ?? null,
        p_limit: options.limit,
      }),
    );
  const requests = new Set<string>();
  const orders = new Set<string>();
  for (const ref of refs) {
    if (
      ref.onlineOrderNumber !== number ||
      ref.acceptedOrderId === null ||
      requests.has(ref.requestId) ||
      orders.has(ref.acceptedOrderId)
    )
      throw new Error('orders_backend_contract_invalid');
    requests.add(ref.requestId);
    orders.add(ref.acceptedOrderId);
  }
  return refs;
}

export function displayLabel(row: OrderIdentityRow, reference?: OnlineReference): string {
  if (row.source === 'ONLINE') {
    if (reference) return reference.onlineOrderNumber;
    if (
      row.snapshot_online_order_number &&
      onlineNumberPattern.test(row.snapshot_online_order_number)
    )
      return row.snapshot_online_order_number;
  }
  if (
    row.source === 'POS' &&
    row.pos_order_number &&
    /^[1-9]\d{0,15}$/.test(row.pos_order_number)
  ) {
    const expected = `POS-${row.pos_order_number}`;
    if (row.snapshot_display_order_label === expected) return expected;
    throw new Error('orders_backend_contract_invalid');
  }
  // Legacy orders retain their persisted label or original number. Do not
  // invent a new POS-N/ON-N label from the historical operational counter.
  const legacy = row.snapshot_display_order_label?.trim();
  const number = Number(row.display_order_no);
  if (!Number.isSafeInteger(number)) throw new Error('orders_backend_contract_invalid');
  return legacy || `#${number}`;
}

/** Decorate only rows already authorized for this shop. Bound all RPC requests;
 * a rejected request never contributes an order row. */
export async function labelsForAuthorizedRows(
  client: AdminSupabaseClient,
  shopId: string,
  rows: readonly OrderIdentityRow[],
): Promise<Map<string, string>> {
  if (rows.some((row) => row.shop_id !== undefined && row.shop_id !== shopId))
    throw new Error('orders_backend_contract_invalid');
  const references = new Map<string, OnlineReference>();
  const onlineIds = [
    ...new Set(rows.filter((row) => row.source === 'ONLINE').map((row) => row.id)),
  ];
  for (let offset = 0; offset < onlineIds.length; offset += 100) {
    for (const ref of await readOnlineReferences(
      client,
      shopId,
      [],
      onlineIds.slice(offset, offset + 100),
    )) {
      if (ref.acceptedOrderId) references.set(ref.acceptedOrderId, ref);
    }
  }
  return new Map(rows.map((row) => [row.id, displayLabel(row, references.get(row.id))]));
}
/** Read just identity metadata for exact UUIDs from the authorized report or
 * reconciliation query, never payment/financial values. */
export async function readOrderDisplayLabels(
  client: AdminSupabaseClient,
  shopId: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(ids.map((id) => uuidSchema.parse(id)))];
  const result = new Map<string, string>();
  for (let offset = 0; offset < unique.length; offset += 100) {
    const batch = unique.slice(offset, offset + 100);
    const rows = await client.select<OrderIdentityRow[]>(
      'orders',
      new URLSearchParams({
        select: identitySelect,
        shop_id: `eq.${shopId}`,
        id: `in.(${batch.join(',')})`,
        limit: String(batch.length),
      }),
    );
    if (
      rows.length > batch.length ||
      rows.some((row) => row.shop_id !== shopId || !batch.includes(row.id)) ||
      new Set(rows.map((row) => row.id)).size !== rows.length
    )
      throw new Error('orders_backend_contract_invalid');
    for (const [id, label] of await labelsForAuthorizedRows(client, shopId, rows))
      result.set(id, label);
  }
  return result;
}
export async function attachOrderDisplayLabels(
  client: AdminSupabaseClient,
  shopId: string,
  result: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (result['ok'] !== true) return result;
  const rows = z
    .array(z.object({ orderId: uuidSchema }).passthrough())
    .max(100)
    .parse(result['orders']);
  const labels = await readOrderDisplayLabels(
    client,
    shopId,
    rows.map((row) => row.orderId),
  );
  return {
    ...result,
    orders: rows.map((row) => ({ ...row, displayOrderLabel: labels.get(row.orderId) ?? null })),
  };
}
