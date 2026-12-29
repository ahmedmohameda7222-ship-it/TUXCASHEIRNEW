import {
  parseOnlineDeliveryQuoteRequestV1,
  parseOnlineDeliveryQuoteV1,
  type OnlineDeliveryQuoteV1,
  type OnlineOrderItemV1,
} from '@tux/order-intake-contracts';
export type DeliveryAddressSelection = { readonly id: string; readonly revision: number };
export type DeliveryQuote = OnlineDeliveryQuoteV1;
const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export class DeliveryQuoteError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = 'DeliveryQuoteError';
  }
}
export function parseDeliveryQuote(v: unknown, address: DeliveryAddressSelection): DeliveryQuote {
  try {
    const quote = parseOnlineDeliveryQuoteV1(v);
    if (
      quote.deliveryAddressId !== address.id ||
      quote.deliveryAddressRevision !== address.revision
    )
      throw Error('wrong address or revision');
    return quote;
  } catch {
    throw new DeliveryQuoteError('delivery_quote_invalid');
  }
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
  'delivery_address_not_found',
  'saved_delivery_address_required',
  'delivery_address_unavailable',
  'delivery_address_changed',
  'delivery_address_incomplete',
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
  if (!input.accessToken) throw new DeliveryQuoteError('delivery_quote_invalid');
  const request = parseOnlineDeliveryQuoteRequestV1({
    action: 'QUOTE_DELIVERY',
    schemaVersion: 1,
    shopId: input.shopId,
    deliveryAddressId: input.address.id,
    deliveryAddressRevision: input.address.revision,
    items: input.items,
  });
  const response = await (input.fetcher ?? fetch)(input.url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${input.accessToken}`,
    },
    body: JSON.stringify(request),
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
      throw new DeliveryQuoteError(
        body.error.code === 'delivery_address_not_found' ||
          body.error.code === 'delivery_address_missing'
          ? 'delivery_address_unavailable'
          : body.error.code === 'saved_delivery_address_required'
            ? 'delivery_address_required'
            : body.error.code === 'quote_changed'
              ? 'delivery_quote_changed'
              : body.error.code,
      );
    throw new DeliveryQuoteError('delivery_quote_unavailable');
  }
  return parseDeliveryQuote(body, input.address);
}
