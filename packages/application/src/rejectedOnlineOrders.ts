import { instant, parseEntityId, type Instant, type ShopId } from '@tux/domain';
/** A rejected request is not an operational order and has no financial effects. */
export interface RejectedOnlineOrderRequest {
  readonly requestId: string;
  readonly shopId: ShopId;
  readonly onlineOrderNumber: string | null;
  readonly fulfillmentPreference: 'PICKUP' | 'DELIVERY';
  readonly customerName: string;
  readonly normalizedPhone: string | null;
  readonly resolvedAt: Instant;
  readonly customerRejectionReason: string | null;
}
export interface RejectedOnlineOrderSnapshot {
  readonly schemaVersion: 1;
  readonly requests: readonly RejectedOnlineOrderRequest[];
}
export const REJECTED_ONLINE_ORDER_LIMIT = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;
const ROW_KEYS = [
  'requestId',
  'shopId',
  'onlineOrderNumber',
  'fulfillmentPreference',
  'customerName',
  'normalizedPhone',
  'resolvedAt',
  'customerRejectionReason',
];
function invalid(): never {
  throw new TypeError('Invalid rejected online-order history response.');
}
function exactRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some((key) => !Object.hasOwn(row, key)))
    return invalid();
  return row;
}
function boundedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && [...value].length <= max;
}
/** Strict narrow parser for browser, Electron main and preload; no extra private fields or foreign shop records. */
export function parseRejectedOnlineOrderSnapshot(
  value: unknown,
  expectedShopId?: string,
): RejectedOnlineOrderSnapshot {
  const envelope = exactRecord(value, ['schemaVersion', 'requests']);
  if (
    envelope.schemaVersion !== 1 ||
    !Array.isArray(envelope.requests) ||
    envelope.requests.length > REJECTED_ONLINE_ORDER_LIMIT
  )
    return invalid();
  const seen = new Set<string>();
  let shop = expectedShopId;
  const requests = envelope.requests.map((candidate) => {
    const row = exactRecord(candidate, ROW_KEYS);
    if (
      typeof row.requestId !== 'string' ||
      !UUID.test(row.requestId) ||
      seen.has(row.requestId.toLowerCase()) ||
      typeof row.shopId !== 'string' ||
      !UUID.test(row.shopId) ||
      (shop !== undefined && row.shopId !== shop) ||
      (row.onlineOrderNumber !== null &&
        (typeof row.onlineOrderNumber !== 'string' ||
          !/^ON-[1-9][0-9]{0,18}$/.test(row.onlineOrderNumber))) ||
      (row.fulfillmentPreference !== 'PICKUP' && row.fulfillmentPreference !== 'DELIVERY') ||
      !boundedText(row.customerName, 200) ||
      (row.normalizedPhone !== null &&
        (typeof row.normalizedPhone !== 'string' || !/^01[0-9]{9}$/.test(row.normalizedPhone))) ||
      typeof row.resolvedAt !== 'string' ||
      !UTC.test(row.resolvedAt) ||
      (row.customerRejectionReason !== null && !boundedText(row.customerRejectionReason, 240))
    )
      return invalid();
    const resolvedAt = instant(row.resolvedAt);
    if (resolvedAt.slice(0, 19) !== row.resolvedAt.slice(0, 19)) return invalid();
    seen.add(row.requestId.toLowerCase());
    shop = row.shopId;
    return {
      requestId: row.requestId,
      shopId: parseEntityId<ShopId>(row.shopId),
      onlineOrderNumber: row.onlineOrderNumber,
      fulfillmentPreference: row.fulfillmentPreference,
      customerName: row.customerName,
      normalizedPhone: row.normalizedPhone,
      resolvedAt,
      customerRejectionReason: row.customerRejectionReason,
    } as const;
  });
  return { schemaVersion: 1, requests };
}
