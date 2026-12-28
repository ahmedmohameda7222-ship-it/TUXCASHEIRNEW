import type {
  OnlineOrderItemV1,
  OnlineOrderPaymentPreferenceV1,
} from '@tux/order-intake-contracts';
export type DeliveryAddressSelection = { readonly id: string; readonly revision: number };
export type DeliveryQuote = {
  schemaVersion: 1;
  deliveryAddressId: string;
  deliveryAddressRevision: number;
  zoneId: string;
  zoneName: string;
  feeMinor: number;
  itemsSubtotalMinor: number;
  serviceChargeMinor: number;
  taxMinor: number;
  totalMinor: number;
  allowedPaymentPreferences: OnlineOrderPaymentPreferenceV1[];
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const minor = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const preference = (v: unknown): v is OnlineOrderPaymentPreferenceV1 =>
  v === 'CASH' || v === 'INSTAPAY' || v === 'MIXED';
export class DeliveryQuoteError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = 'DeliveryQuoteError';
  }
}
export function parseDeliveryQuote(v: unknown, address: DeliveryAddressSelection): DeliveryQuote {
  if (
    !record(v) ||
    v.schemaVersion !== 1 ||
    !uuid.test(address.id) ||
    !Number.isSafeInteger(address.revision) ||
    address.revision < 1 ||
    v.deliveryAddressId !== address.id ||
    v.deliveryAddressRevision !== address.revision ||
    typeof v.zoneId !== 'string' ||
    !uuid.test(v.zoneId) ||
    typeof v.zoneName !== 'string' ||
    !v.zoneName.trim() ||
    v.zoneName.length > 160 ||
    !minor(v.feeMinor) ||
    !minor(v.itemsSubtotalMinor) ||
    !minor(v.serviceChargeMinor) ||
    !minor(v.taxMinor) ||
    !minor(v.totalMinor) ||
    !Array.isArray(v.allowedPaymentPreferences) ||
    !v.allowedPaymentPreferences.length ||
    !v.allowedPaymentPreferences.every(preference) ||
    new Set(v.allowedPaymentPreferences).size !== v.allowedPaymentPreferences.length ||
    BigInt(v.feeMinor) +
      BigInt(v.itemsSubtotalMinor) +
      BigInt(v.serviceChargeMinor) +
      BigInt(v.taxMinor) !==
      BigInt(v.totalMinor)
  )
    throw new DeliveryQuoteError('delivery_quote_invalid');
  return {
    schemaVersion: 1,
    deliveryAddressId: address.id,
    deliveryAddressRevision: address.revision,
    zoneId: v.zoneId,
    zoneName: v.zoneName,
    feeMinor: v.feeMinor,
    itemsSubtotalMinor: v.itemsSubtotalMinor,
    serviceChargeMinor: v.serviceChargeMinor,
    taxMinor: v.taxMinor,
    totalMinor: v.totalMinor,
    allowedPaymentPreferences: [...v.allowedPaymentPreferences],
  };
}
export function deliveryQuoteKey(
  userId: string,
  shopId: string,
  address: DeliveryAddressSelection,
  items: readonly OnlineOrderItemV1[],
): string {
  return JSON.stringify([userId, shopId, address.id, address.revision, items]);
}
const rejectionCodes = new Set([
  'delivery_unavailable',
  'delivery_closed',
  'delivery_quote_changed',
  'quote_changed',
  'delivery_address_missing',
  'delivery_address_unavailable',
  'delivery_address_changed',
  'delivery_address_required',
  'customer_auth_required',
  'customer_auth_unavailable',
  'public_delivery_temporarily_disabled',
  'minimum_order_not_met',
  'payment_method_unavailable',
  'item_unavailable',
  'invalid_selection',
  'shop_unavailable',
  'online_orders_paused',
  'fulfillment_outside_hours',
  'fulfillment_unavailable',
]);
export async function requestDeliveryQuote(input: {
  url: string;
  shopId: string;
  address: DeliveryAddressSelection;
  items: readonly OnlineOrderItemV1[];
  accessToken: string;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
}): Promise<DeliveryQuote> {
  if (
    !input.accessToken ||
    !uuid.test(input.address.id) ||
    !Number.isSafeInteger(input.address.revision) ||
    input.address.revision < 1 ||
    !uuid.test(input.shopId) ||
    !input.items.length
  )
    throw new DeliveryQuoteError('delivery_quote_invalid');
  const response = await (input.fetcher ?? fetch)(input.url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${input.accessToken}`,
    },
    body: JSON.stringify({
      action: 'QUOTE_DELIVERY',
      schemaVersion: 1,
      shopId: input.shopId,
      deliveryAddressId: input.address.id,
      deliveryAddressRevision: input.address.revision,
      items: input.items,
    }),
    signal: input.signal,
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (
      response.status >= 400 &&
      response.status < 500 &&
      record(body) &&
      body.schemaVersion === 1 &&
      record(body.error) &&
      typeof body.error.code === 'string' &&
      rejectionCodes.has(body.error.code)
    )
      throw new DeliveryQuoteError(body.error.code);
    throw new DeliveryQuoteError('delivery_quote_unavailable');
  }
  return parseDeliveryQuote(body, input.address);
}
