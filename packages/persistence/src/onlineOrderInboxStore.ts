import {
  instant,
  parseOnlinePaymentIntent,
  type OnlinePaymentAllocation,
  parseEntityId,
  type DeliveryZoneId,
  type Instant,
  type ShopId,
} from '@tux/domain';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REVISION_PATTERN = /^[0-9a-f]{64}$/i;
const NORMALIZED_PHONE_PATTERN = /^01[0-9]{9}$/;

export type CachedOnlineOrderStatus = 'PENDING' | 'PROCESSING';
export type CachedOnlineOrderFulfillmentPreference = 'PICKUP' | 'DELIVERY';
export type CachedOnlineOrderPaymentPreference = 'CASH' | 'INSTAPAY' | 'MIXED';

export interface CachedOnlineOrderRequest {
  readonly onlineOrderNumber?: string;
  readonly requestId: string;
  readonly shopId: ShopId;
  readonly status: CachedOnlineOrderStatus;
  readonly catalogRevision: string;
  readonly fulfillmentPreference: CachedOnlineOrderFulfillmentPreference;
  readonly paymentPreference: CachedOnlineOrderPaymentPreference;
  readonly requestedTotalMinor?: number;
  readonly paymentAllocations?: readonly OnlinePaymentAllocation[];
  readonly customerName: string;
  readonly normalizedPhone: string | null;
  readonly deliveryAddress: string | null;
  readonly requestedShopId: ShopId;
  readonly deliveryZoneId: DeliveryZoneId | null;
  readonly deliveryZoneName: string | null;
  readonly deliveryFeeMinor: number | null;
  readonly deliveryMinimumOrderMinor: number | null;
  readonly deliveryFallbackUsed: boolean;
  readonly trustedItems: readonly unknown[];
  readonly itemsSubtotalMinor: number;
  readonly orderNote: string | null;
  /** Optional for cached rows written before Plan 5 ONLINE rewards. */
  readonly promotionId?: string | null | undefined;
  /** Optional for cached rows written before Plan 5 ONLINE rewards. */
  readonly loyaltyPointsToRedeem?: number | undefined;
  readonly createdAt: Instant;
  readonly processingOrderId: string | null;
  readonly processingStartedAt: Instant | null;
  readonly processingExpiresAt: Instant | null;
  readonly processingDeviceId?: string | null | undefined;
  readonly reservationOriginDeviceId?: string | null | undefined;
}

export interface OnlineOrderInboxStore {
  initialize(): Promise<void>;
  upsertMany(requests: readonly CachedOnlineOrderRequest[]): Promise<void>;
  list(shopId: ShopId): Promise<readonly CachedOnlineOrderRequest[]>;
  get(shopId: ShopId, requestId: string): Promise<CachedOnlineOrderRequest | null>;
  markAccepted(shopId: ShopId, requestId: string, processingOrderId: string): Promise<void>;
  remove(shopId: ShopId, requestId: string): Promise<void>;
  close(): Promise<void>;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Cached online-order request must be an object.');
  }
  return value as Record<string, unknown>;
}

function uuid(value: unknown, label: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new Error(`Cached online-order ${label} must be a UUID.`);
  }
  return value;
}

function optionalNullableUuid(value: unknown, label: string): string | null | undefined {
  if (value === undefined) return undefined;
  return value === null ? null : uuid(value, label);
}

function optionalNonNegativeInteger(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Cached online-order ${label} is invalid.`);
  }
  return value;
}

function nullableNonNegativeInteger(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Cached online-order ${label} is invalid.`);
  }
  return value;
}

function nullableString(value: unknown, label: string, max: number): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > max) {
    throw new Error(`Cached online-order ${label} is invalid.`);
  }
  return value;
}

function jsonArray(value: unknown): readonly unknown[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('Cached online-order trustedItems must be a non-empty array.');
  }
  try {
    const cloned = JSON.parse(JSON.stringify(value)) as unknown;
    if (!Array.isArray(cloned) || cloned.length === 0) throw new Error('invalid clone');
    return cloned;
  } catch {
    throw new Error('Cached online-order trustedItems must be JSON-safe.');
  }
}

function parseInstant(value: unknown, label: string): Instant {
  if (typeof value !== 'string') {
    throw new Error(`Cached online-order ${label} must be an ISO instant.`);
  }
  try {
    return instant(value);
  } catch {
    throw new Error(`Cached online-order ${label} must be an ISO instant.`);
  }
}

function nullableInstant(value: unknown, label: string): Instant | null {
  return value === null ? null : parseInstant(value, label);
}

export function parseCachedOnlineOrderRequest(value: unknown): CachedOnlineOrderRequest {
  const source = record(value);
  const onlineOrderNumber = source.onlineOrderNumber;
  if (
    onlineOrderNumber !== undefined &&
    (typeof onlineOrderNumber !== 'string' || !/^ON-[1-9][0-9]{0,18}$/.test(onlineOrderNumber))
  )
    throw new Error('Invalid online order number.');
  const requestId = uuid(source.requestId, 'requestId');
  const shopIdValue = uuid(source.shopId, 'shopId');
  let shopId: ShopId;
  try {
    shopId = parseEntityId<ShopId>(shopIdValue);
  } catch {
    throw new Error('Cached online-order shopId must be a UUID.');
  }

  const status = source.status;
  if (status !== 'PENDING' && status !== 'PROCESSING') {
    throw new Error('Cached online-order status is invalid.');
  }
  const catalogRevision = source.catalogRevision;
  if (typeof catalogRevision !== 'string' || !REVISION_PATTERN.test(catalogRevision)) {
    throw new Error('Cached online-order catalogRevision is invalid.');
  }
  const fulfillmentPreference = source.fulfillmentPreference;
  if (fulfillmentPreference !== 'PICKUP' && fulfillmentPreference !== 'DELIVERY') {
    throw new Error('Cached online-order fulfillment preference is invalid.');
  }
  const paymentPreference = source.paymentPreference;
  if (
    paymentPreference !== 'CASH' &&
    paymentPreference !== 'INSTAPAY' &&
    paymentPreference !== 'MIXED'
  ) {
    throw new Error('Cached online-order payment preference is invalid.');
  }
  const customerName = source.customerName;
  if (
    typeof customerName !== 'string' ||
    customerName.trim().length === 0 ||
    customerName.length > 200
  ) {
    throw new Error('Cached online-order customerName is invalid.');
  }
  const normalizedPhone = nullableString(source.normalizedPhone, 'normalizedPhone', 50);
  if (normalizedPhone !== null && !NORMALIZED_PHONE_PATTERN.test(normalizedPhone)) {
    throw new Error('Cached online-order normalizedPhone is invalid.');
  }
  const intent = parseOnlinePaymentIntent(
    source.requestedTotalMinor,
    source.paymentAllocations,
    paymentPreference,
  );
  if (intent !== null && normalizedPhone === null)
    throw new Error('Online payment intent requires a contact number.');
  const deliveryAddress = nullableString(source.deliveryAddress, 'deliveryAddress', 500);
  const requestedShopIdValue = uuid(source.requestedShopId, 'requestedShopId');
  let requestedShopId: ShopId;
  try {
    requestedShopId = parseEntityId<ShopId>(requestedShopIdValue);
  } catch {
    throw new Error('Cached online-order requestedShopId must be a UUID.');
  }
  const deliveryZoneIdValue =
    source.deliveryZoneId === null ? null : uuid(source.deliveryZoneId, 'deliveryZoneId');
  let deliveryZoneId: DeliveryZoneId | null = null;
  if (deliveryZoneIdValue !== null) {
    try {
      deliveryZoneId = parseEntityId<DeliveryZoneId>(deliveryZoneIdValue);
    } catch {
      throw new Error('Cached online-order deliveryZoneId must be a UUID.');
    }
  }
  const deliveryZoneName = nullableString(source.deliveryZoneName, 'deliveryZoneName', 200);
  const deliveryFeeMinor = nullableNonNegativeInteger(source.deliveryFeeMinor, 'deliveryFeeMinor');
  const deliveryMinimumOrderMinor = nullableNonNegativeInteger(
    source.deliveryMinimumOrderMinor,
    'deliveryMinimumOrderMinor',
  );
  const deliveryFallbackUsed = source.deliveryFallbackUsed;
  if (typeof deliveryFallbackUsed !== 'boolean') {
    throw new Error('Cached online-order deliveryFallbackUsed is invalid.');
  }
  const orderNote = nullableString(source.orderNote, 'orderNote', 1000);
  const itemsSubtotalMinor = source.itemsSubtotalMinor;
  if (
    typeof itemsSubtotalMinor !== 'number' ||
    !Number.isSafeInteger(itemsSubtotalMinor) ||
    itemsSubtotalMinor < 0
  ) {
    throw new Error('Cached online-order itemsSubtotalMinor is invalid.');
  }

  if (fulfillmentPreference === 'DELIVERY') {
    if (
      deliveryAddress === null ||
      deliveryZoneId === null ||
      deliveryZoneName === null ||
      deliveryZoneName.trim().length === 0 ||
      deliveryFeeMinor === null ||
      deliveryMinimumOrderMinor === null ||
      itemsSubtotalMinor < deliveryMinimumOrderMinor ||
      (!deliveryFallbackUsed && requestedShopId !== shopId) ||
      (deliveryFallbackUsed && requestedShopId === shopId)
    ) {
      throw new Error('Cached DELIVERY online order is missing canonical delivery authority.');
    }
  } else if (
    deliveryZoneId !== null ||
    deliveryZoneName !== null ||
    deliveryFeeMinor !== null ||
    deliveryMinimumOrderMinor !== null ||
    deliveryFallbackUsed ||
    requestedShopId !== shopId
  ) {
    throw new Error('Cached PICKUP online order cannot contain delivery authority.');
  }

  const createdAt = parseInstant(source.createdAt, 'createdAt');
  const processingOrderId =
    source.processingOrderId === null ? null : uuid(source.processingOrderId, 'processingOrderId');
  const processingStartedAt = nullableInstant(source.processingStartedAt, 'processingStartedAt');
  const processingExpiresAt = nullableInstant(source.processingExpiresAt, 'processingExpiresAt');
  const processingDeviceId = optionalNullableUuid(source.processingDeviceId, 'processingDeviceId');
  const reservationOriginDeviceId = optionalNullableUuid(
    source.reservationOriginDeviceId,
    'reservationOriginDeviceId',
  );
  const promotionId = optionalNullableUuid(source.promotionId, 'promotionId');
  const loyaltyPointsToRedeem = optionalNonNegativeInteger(
    source.loyaltyPointsToRedeem,
    'loyaltyPointsToRedeem',
  );

  if (
    status === 'PENDING' &&
    (processingOrderId !== null ||
      processingStartedAt !== null ||
      processingExpiresAt !== null ||
      (processingDeviceId !== undefined && processingDeviceId !== null))
  ) {
    throw new Error('Cached PENDING online order cannot contain processing authority.');
  }
  if (
    status === 'PROCESSING' &&
    (processingOrderId === null ||
      processingStartedAt === null ||
      processingExpiresAt === null ||
      processingDeviceId === undefined ||
      processingDeviceId === null ||
      reservationOriginDeviceId === undefined ||
      reservationOriginDeviceId === null)
  ) {
    throw new Error(
      'Cached PROCESSING online order requires processing and reservation authority.',
    );
  }
  if (
    processingStartedAt !== null &&
    processingExpiresAt !== null &&
    processingExpiresAt <= processingStartedAt
  ) {
    throw new Error('Cached online-order processing expiry must be after its start.');
  }

  return {
    requestId,
    ...(onlineOrderNumber === undefined ? {} : { onlineOrderNumber }),
    shopId,
    status,
    catalogRevision,
    fulfillmentPreference,
    paymentPreference,
    ...(intent === null ? {} : intent),
    customerName,
    normalizedPhone,
    deliveryAddress,
    requestedShopId,
    deliveryZoneId,
    deliveryZoneName,
    deliveryFeeMinor,
    deliveryMinimumOrderMinor,
    deliveryFallbackUsed,
    trustedItems: jsonArray(source.trustedItems),
    itemsSubtotalMinor,
    orderNote,
    promotionId,
    loyaltyPointsToRedeem,
    createdAt,
    processingOrderId,
    processingStartedAt,
    processingExpiresAt,
    processingDeviceId,
    reservationOriginDeviceId,
  };
}

/**
 * Compatibility for local projection rows written before pickup route fields
 * were persisted. The caller must supply the already scoped local row key.
 * A pickup has no route/fallback authority: its requested shop is the identical
 * persisted canonical shop. Do not repair remote wire data, explicit malformed
 * IDs, conflicting routes or DELIVERY; those need canonical server authority.
 * This only returns a normalized read; it never rewrites local evidence.
 */
export function parseStoredOnlineOrderRequest(
  value: unknown,
  expectedShopId: ShopId,
  expectedRequestId?: unknown,
): CachedOnlineOrderRequest {
  const source = record(value);
  if (
    source.shopId !== expectedShopId ||
    (expectedRequestId !== undefined && source.requestId !== expectedRequestId)
  ) {
    throw new Error('Stored online-order authority does not match its scoped row.');
  }
  const absent = (field: unknown) => field === undefined || field === null;
  if (
    source.fulfillmentPreference === 'PICKUP' &&
    absent(source.requestedShopId) &&
    absent(source.deliveryAddress) &&
    absent(source.deliveryZoneId) &&
    absent(source.deliveryZoneName) &&
    absent(source.deliveryFeeMinor) &&
    absent(source.deliveryMinimumOrderMinor) &&
    (absent(source.deliveryFallbackUsed) || source.deliveryFallbackUsed === false)
  ) {
    return parseCachedOnlineOrderRequest({
      ...source,
      requestedShopId: expectedShopId,
      deliveryAddress: null,
      deliveryZoneId: null,
      deliveryZoneName: null,
      deliveryFeeMinor: null,
      deliveryMinimumOrderMinor: null,
      deliveryFallbackUsed: false,
    });
  }
  return parseCachedOnlineOrderRequest(source);
}
