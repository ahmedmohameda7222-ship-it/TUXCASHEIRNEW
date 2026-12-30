import {
  parseOnlineOrderIntakeSuccessV1,
  parseOnlineOrderRequestV1,
  type OnlineOrderIntakeSuccessV1,
  type OnlineOrderRequestV1,
} from '@tux/order-intake-contracts';

export const orderIntakeUrl = (): string => {
  const explicit = import.meta.env.VITE_ORDER_INTAKE_URL?.trim();
  if (explicit) return explicit;

  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
  if (!supabaseUrl) {
    throw new Error('order_intake_not_configured');
  }
  return `${supabaseUrl.replace(/\/$/, '')}/functions/v1/order-intake`;
};

export const configuredOrderShopId = (): string => {
  const shopId = import.meta.env.VITE_TUX_SHOP_ID?.trim();
  if (!shopId) throw new Error('order_intake_shop_not_configured');
  return shopId;
};

// Only a recognized authoritative rejection may retire the idempotency attempt.
// Network errors, malformed replies, conflicts and 5xx remain ambiguous.
export class OnlineOrderRejected extends Error {
  constructor(
    public readonly code: string,
    public readonly currentTotalMinor?: number,
  ) {
    super(code);
  }
}
const definiteRejections = new Set([
  'invalid_request',
  'invalid_phone',
  'invalid_selection',
  'payload_too_large',
  'item_unavailable',
  'shop_unavailable',
  'shop_not_found',
  'shop_temporarily_closed',
  'online_orders_paused',
  'customer_phone_required',
  'fulfillment_outside_hours',
  'online_ordering_outside_hours',
  'checkout_details_required',
  'checkout_configuration_changed',
  'quote_changed',
  'fulfillment_unavailable',
  'minimum_order_not_met',
  'payment_method_unavailable',
  'public_delivery_temporarily_disabled',
  'delivery_address_required',
  'delivery_address_unavailable',
  'delivery_address_not_found',
  'saved_delivery_address_required',
  'delivery_address_changed',
  'delivery_address_incomplete',
  'delivery_quote_changed',
  'delivery_unavailable',
  'delivery_closed',
  'customer_auth_required',
  'request_resolved',
]);

export async function submitOnlineOrder(
  request: OnlineOrderRequestV1,
  signal?: AbortSignal,
  accessToken?: string,
): Promise<OnlineOrderIntakeSuccessV1 & { orderNumber?: string; trackingToken?: string }> {
  const validated = parseOnlineOrderRequestV1(request);
  const response = await fetch(orderIntakeUrl(), {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify(validated),
    signal,
  });

  if (!response.ok) {
    if (response.status >= 400 && response.status < 500) {
      const body: unknown = await response.json().catch(() => null);
      if (
        body &&
        typeof body === 'object' &&
        'schemaVersion' in body &&
        body.schemaVersion === 1 &&
        'error' in body &&
        body.error &&
        typeof body.error === 'object' &&
        'code' in body.error &&
        typeof body.error.code === 'string' &&
        definiteRejections.has(body.error.code)
      ) {
        // Rolling clients/Edge versions used two delivery address aliases and
        // a generic quote_changed without a numeric total. Normalize only
        // recognized, definite 4xx delivery failures; ambiguous network errors
        // must continue to preserve the original idempotency attempt.
        if (validated.fulfillmentPreference === 'DELIVERY') {
          if (body.error.code === 'delivery_address_not_found')
            throw new OnlineOrderRejected('delivery_address_unavailable');
          if (body.error.code === 'saved_delivery_address_required')
            throw new OnlineOrderRejected('delivery_address_required');
          if (body.error.code === 'quote_changed')
            throw new OnlineOrderRejected('delivery_quote_changed');
        }
        if (body.error.code === 'quote_changed') {
          const total =
            'currentTotalMinor' in body.error ? body.error.currentTotalMinor : undefined;
          if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0)
            throw new Error('order_intake_unavailable');
          throw new OnlineOrderRejected(body.error.code, total);
        }
        throw new OnlineOrderRejected(body.error.code);
      }
    }
    throw new Error('order_intake_unavailable');
  }

  const body: unknown = await response.json();
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return parseOnlineOrderIntakeSuccessV1(body);
  const { orderNumber, trackingToken, ...base } = body as Record<string, unknown>;
  const parsed = parseOnlineOrderIntakeSuccessV1(base);
  if (orderNumber === undefined && trackingToken === undefined) return parsed;
  if (
    typeof orderNumber !== 'string' ||
    !/^ON-[1-9]\d{0,15}$/.test(orderNumber) ||
    typeof trackingToken !== 'string' ||
    !/^[0-9a-f]{64}$/.test(trackingToken)
  )
    throw new Error('order_intake_invalid_tracking_response');
  return { ...parsed, orderNumber, trackingToken };
}
