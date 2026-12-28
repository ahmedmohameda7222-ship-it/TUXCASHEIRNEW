import {
  parseOnlinePaymentIntent,
  type OnlinePaymentAllocation,
} from '../../../packages/domain/src/onlinePaymentIntent.ts';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REVISION_PATTERN = /^[0-9a-f]{64}$/i;
const MAX_BODY_BYTES = 16 * 1024;

export type OnlineOrderOperationsStoreErrorCode =
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RESERVATION_OWNED'
  | 'INVALID'
  | 'UNAVAILABLE'
  | 'UPGRADE_REQUIRED';

export class OnlineOrderOperationsStoreError extends Error {
  constructor(readonly code: OnlineOrderOperationsStoreErrorCode) {
    super(code);
    this.name = 'OnlineOrderOperationsStoreError';
  }
}

/** Classify PostgreSQL business fences separately from transport/service outages. */
export function classifyOnlineOrderOperationsStoreError(
  message: string,
): OnlineOrderOperationsStoreError {
  if (message.includes('TUX_DEVICE_NOT_AUTHORIZED')) {
    return new OnlineOrderOperationsStoreError('FORBIDDEN');
  }
  if (message.includes('TUX_ONLINE_ORDER_NOT_FOUND')) {
    return new OnlineOrderOperationsStoreError('NOT_FOUND');
  }
  if (message.includes('TUX_ONLINE_ORDER_CLIENT_UPGRADE_REQUIRED')) {
    return new OnlineOrderOperationsStoreError('UPGRADE_REQUIRED');
  }
  if (message.includes('TUX_ONLINE_ORDER_RESERVATION_OWNED')) {
    return new OnlineOrderOperationsStoreError('RESERVATION_OWNED');
  }
  if (
    message.includes('TUX_ONLINE_ORDER_ALREADY_PROCESSING') ||
    message.includes('TUX_ONLINE_ORDER_ALREADY_RESOLVED') ||
    message.includes('TUX_ONLINE_ORDER_CLAIM_MISMATCH') ||
    message.includes('TUX_ONLINE_ORDER_REJECTION_CONFLICT') ||
    message.includes('TUX_ONLINE_ORDER_REJECTION_FENCED') ||
    message.includes('TUX_ONLINE_ORDER_RESERVATION_TRANSFER_CONFLICT') ||
    message.includes('TUX_ONLINE_ORDER_RESERVATION_RELEASE_CONFLICT') ||
    message.includes('TUX_ONLINE_ORDER_RESERVATION_MISSING')
  ) {
    return new OnlineOrderOperationsStoreError('CONFLICT');
  }
  if (
    message.includes('TUX_ONLINE_ORDER_LIMIT_INVALID') ||
    message.includes('TUX_ONLINE_ORDER_REJECTION_REASON_INVALID')
  ) {
    return new OnlineOrderOperationsStoreError('INVALID');
  }
  return new OnlineOrderOperationsStoreError('UNAVAILABLE');
}

export interface OnlineOrderOperationsStore {
  listRejected?(input: { authUserId: string; deviceId: string; limit: number }): Promise<unknown>;
  list(input: { authUserId: string; deviceId: string; limit: number }): Promise<unknown>;
  claim(input: { authUserId: string; deviceId: string; requestId: string }): Promise<unknown>;
  release(input: {
    authUserId: string;
    deviceId: string;
    requestId: string;
    processingOrderId: string;
  }): Promise<unknown>;
  reject(input: {
    authUserId: string;
    deviceId: string;
    requestId: string;
    processingOrderId: string;
    reason: string;
  }): Promise<unknown>;
}

export interface OnlineOrderOperationsDependencies {
  authenticate(token: string): Promise<string | null>;
  readonly store: OnlineOrderOperationsStore;
}

interface PendingRequest {
  readonly onlineOrderNumber?: string;
  readonly requestId: string;
  readonly shopId: string;
  readonly status: 'PENDING' | 'PROCESSING';
  readonly catalogRevision: string;
  readonly fulfillmentPreference: 'PICKUP' | 'DELIVERY';
  readonly paymentPreference: 'CASH' | 'INSTAPAY' | 'MIXED';
  readonly requestedTotalMinor?: number;
  readonly paymentAllocations?: readonly OnlinePaymentAllocation[];
  readonly customerName: string;
  readonly normalizedPhone: string | null;
  readonly deliveryAddress: string | null;
  readonly requestedShopId: string;
  readonly deliveryZoneId: string | null;
  readonly deliveryZoneName: string | null;
  readonly deliveryFeeMinor: number | null;
  readonly deliveryMinimumOrderMinor: number | null;
  readonly deliveryFallbackUsed: boolean;
  readonly trustedItems: readonly unknown[];
  readonly itemsSubtotalMinor: number;
  readonly orderNote: string | null;
  readonly promotionId: string | null;
  readonly loyaltyPointsToRedeem: number;
  readonly createdAt: string;
  readonly processingOrderId: string | null;
  readonly processingStartedAt: string | null;
  readonly processingExpiresAt: string | null;
  readonly processingDeviceId: string | null;
  readonly reservationOriginDeviceId: string | null;
}

function jsonResponse(status: number, body: Readonly<Record<string, unknown>>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function exactKeys(source: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(source).sort();
  const wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

function uuid(value: unknown): string | null {
  return typeof value === 'string' && UUID_PATTERN.test(value) ? value : null;
}

function nullableString(value: unknown, max: number): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > max) return undefined;
  return value;
}

function nullableUuid(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  return uuid(value) ?? undefined;
}

function isoInstant(value: unknown): string | null {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null;
}

function nullableNonNegativeInteger(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return undefined;
  return value;
}

function parseRejectedRequest(value: unknown) {
  const source = object(value);
  if (source === null) return null;
  const requestId = uuid(source.requestId),
    shopId = uuid(source.shopId),
    ref = source.onlineOrderNumber,
    fulfillmentPreference = source.fulfillmentPreference,
    customerName = source.customerName,
    normalizedPhone = source.normalizedPhone,
    reason = source.customerRejectionReason,
    resolvedAt = isoInstant(source.resolvedAt);
  if (
    requestId === null ||
    shopId === null ||
    (ref !== null && (typeof ref !== 'string' || !/^ON-[1-9][0-9]{0,18}$/.test(ref))) ||
    (fulfillmentPreference !== 'PICKUP' && fulfillmentPreference !== 'DELIVERY') ||
    typeof customerName !== 'string' ||
    customerName.trim().length === 0 ||
    customerName.length > 200 ||
    (normalizedPhone !== null &&
      (typeof normalizedPhone !== 'string' || !/^01[0-9]{9}$/.test(normalizedPhone))) ||
    resolvedAt === null ||
    (reason !== null &&
      (typeof reason !== 'string' ||
        reason.length < 1 ||
        reason.length > 240 ||
        /[\u0000-\u001f\u007f<>]/.test(reason)))
  )
    return null;
  return {
    requestId,
    shopId,
    onlineOrderNumber: ref,
    fulfillmentPreference,
    customerName,
    normalizedPhone,
    resolvedAt,
    customerRejectionReason: reason,
  };
}
function parsePendingRequest(value: unknown): PendingRequest | null {
  const source = object(value);
  if (source === null) return null;
  const onlineOrderNumber = source.onlineOrderNumber;
  if (
    onlineOrderNumber !== undefined &&
    (typeof onlineOrderNumber !== 'string' || !/^ON-[1-9][0-9]{0,18}$/.test(onlineOrderNumber))
  )
    return null;
  const requestId = uuid(source.requestId);
  const shopId = uuid(source.shopId);
  const status = source.status;
  const catalogRevision = source.catalogRevision;
  const fulfillmentPreference = source.fulfillmentPreference;
  const paymentPreference = source.paymentPreference;
  const customerName = source.customerName;
  const normalizedPhone = nullableString(source.normalizedPhone, 50);
  const deliveryAddress = nullableString(source.deliveryAddress, 500);
  const requestedShopId = uuid(source.requestedShopId);
  const deliveryZoneId = nullableUuid(source.deliveryZoneId);
  const deliveryZoneName = nullableString(source.deliveryZoneName, 200);
  const deliveryFeeMinor = nullableNonNegativeInteger(source.deliveryFeeMinor);
  const deliveryMinimumOrderMinor = nullableNonNegativeInteger(source.deliveryMinimumOrderMinor);
  const deliveryFallbackUsed = source.deliveryFallbackUsed;
  const orderNote = nullableString(source.orderNote, 1000);
  const promotionId = source.promotionId === undefined ? null : nullableUuid(source.promotionId);
  const loyaltyPointsToRedeem =
    source.loyaltyPointsToRedeem === undefined ? 0 : source.loyaltyPointsToRedeem;
  const createdAt = isoInstant(source.createdAt);
  const processingOrderId =
    source.processingOrderId === null ? null : uuid(source.processingOrderId);
  const processingStartedAt =
    source.processingStartedAt === null ? null : isoInstant(source.processingStartedAt);
  const processingExpiresAt =
    source.processingExpiresAt === null ? null : isoInstant(source.processingExpiresAt);
  const processingDeviceId = nullableUuid(source.processingDeviceId);
  const reservationOriginDeviceId = nullableUuid(source.reservationOriginDeviceId);
  const subtotal = source.itemsSubtotalMinor;
  if (
    requestId === null ||
    shopId === null ||
    (status !== 'PENDING' && status !== 'PROCESSING') ||
    typeof catalogRevision !== 'string' ||
    !REVISION_PATTERN.test(catalogRevision) ||
    (fulfillmentPreference !== 'PICKUP' && fulfillmentPreference !== 'DELIVERY') ||
    (paymentPreference !== 'CASH' &&
      paymentPreference !== 'INSTAPAY' &&
      paymentPreference !== 'MIXED') ||
    typeof customerName !== 'string' ||
    customerName.trim().length === 0 ||
    customerName.length > 200 ||
    normalizedPhone === undefined ||
    deliveryAddress === undefined ||
    requestedShopId === null ||
    deliveryZoneId === undefined ||
    deliveryZoneName === undefined ||
    deliveryFeeMinor === undefined ||
    deliveryMinimumOrderMinor === undefined ||
    typeof deliveryFallbackUsed !== 'boolean' ||
    orderNote === undefined ||
    promotionId === undefined ||
    typeof loyaltyPointsToRedeem !== 'number' ||
    !Number.isSafeInteger(loyaltyPointsToRedeem) ||
    loyaltyPointsToRedeem < 0 ||
    processingDeviceId === undefined ||
    reservationOriginDeviceId === undefined ||
    !Array.isArray(source.trustedItems) ||
    typeof subtotal !== 'number' ||
    !Number.isSafeInteger(subtotal) ||
    subtotal < 0 ||
    createdAt === null
  ) {
    return null;
  }
  if (
    (fulfillmentPreference === 'DELIVERY' &&
      (deliveryAddress === null ||
        deliveryZoneId === null ||
        deliveryZoneName === null ||
        deliveryZoneName.trim().length === 0 ||
        deliveryFeeMinor === null ||
        deliveryMinimumOrderMinor === null ||
        subtotal < deliveryMinimumOrderMinor ||
        (!deliveryFallbackUsed && requestedShopId !== shopId) ||
        (deliveryFallbackUsed && requestedShopId === shopId))) ||
    (fulfillmentPreference === 'PICKUP' &&
      (deliveryZoneId !== null ||
        deliveryZoneName !== null ||
        deliveryFeeMinor !== null ||
        deliveryMinimumOrderMinor !== null ||
        deliveryFallbackUsed ||
        requestedShopId !== shopId)) ||
    (status === 'PENDING' &&
      (processingOrderId !== null ||
        processingStartedAt !== null ||
        processingExpiresAt !== null ||
        processingDeviceId !== null)) ||
    (status === 'PROCESSING' &&
      (processingOrderId === null ||
        processingStartedAt === null ||
        processingExpiresAt === null ||
        processingDeviceId === null ||
        reservationOriginDeviceId === null))
  ) {
    return null;
  }
  let intent;
  try {
    intent = parseOnlinePaymentIntent(
      source.requestedTotalMinor,
      source.paymentAllocations,
      paymentPreference,
    );
  } catch {
    return null;
  }
  if (intent !== null && (normalizedPhone === null || !/^01[0-9]{9}$/.test(normalizedPhone)))
    return null;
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
    trustedItems: source.trustedItems,
    itemsSubtotalMinor: subtotal,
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

function parseResolution(
  value: unknown,
  expectedStatus: 'PENDING' | 'REJECTED',
): { requestId: string; status: 'PENDING' | 'REJECTED' } | null {
  const source = object(value);
  if (source === null || !exactKeys(source, ['requestId', 'status'])) return null;
  const requestId = uuid(source.requestId);
  if (requestId === null || source.status !== expectedStatus) return null;
  return { requestId, status: expectedStatus };
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization')?.trim() ?? '';
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

function mapStoreError(error: unknown): Response {
  if (!(error instanceof OnlineOrderOperationsStoreError)) {
    return jsonResponse(502, { error: 'online_order_remote_failed' });
  }
  switch (error.code) {
    case 'FORBIDDEN':
      return jsonResponse(403, { error: 'device_not_authorized' });
    case 'NOT_FOUND':
      return jsonResponse(404, { error: 'online_order_not_found' });
    case 'UPGRADE_REQUIRED':
      return jsonResponse(409, { error: 'online_order_client_upgrade_required' });
    case 'CONFLICT':
      return jsonResponse(409, { error: 'online_order_conflict' });
    case 'RESERVATION_OWNED':
      return jsonResponse(409, { error: 'online_order_reservation_owned' });
    case 'INVALID':
      return jsonResponse(400, { error: 'invalid_online_order_operation' });
    case 'UNAVAILABLE':
      return jsonResponse(503, { error: 'online_order_remote_unavailable' });
  }
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return null;
    return object(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function handleOnlineOrderOperationsRequest(
  request: Request,
  dependencies: OnlineOrderOperationsDependencies,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'POST') {
    return jsonResponse(405, { error: 'method_not_allowed' });
  }

  const token = bearerToken(request);
  const deviceId = uuid(request.headers.get('x-tux-device-id'));
  if (token === null || deviceId === null) {
    return jsonResponse(401, { error: 'device_authentication_required' });
  }

  let authUserId: string | null;
  try {
    authUserId = await dependencies.authenticate(token);
  } catch {
    return jsonResponse(503, { error: 'device_authentication_unavailable' });
  }
  if (authUserId === null || uuid(authUserId) === null) {
    return jsonResponse(401, { error: 'invalid_access_token' });
  }

  try {
    if (request.method === 'GET') {
      const url = new URL(request.url);
      if ([...url.searchParams.keys()].some((key) => key !== 'limit' && key !== 'status')) {
        return jsonResponse(400, { error: 'invalid_online_order_operation' });
      }
      const status = url.searchParams.get('status');
      if (status !== null && status !== 'REJECTED')
        return jsonResponse(400, { error: 'invalid_online_order_operation' });
      const rawLimit = url.searchParams.get('limit');
      const limit = rawLimit === null ? 100 : Number(rawLimit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
        return jsonResponse(400, { error: 'invalid_online_order_operation' });
      }
      if (status === 'REJECTED') {
        if (limit > 100 || dependencies.store.listRejected === undefined)
          return jsonResponse(400, { error: 'invalid_online_order_operation' });
        const raw = await dependencies.store.listRejected({ authUserId, deviceId, limit });
        if (!Array.isArray(raw)) return jsonResponse(502, { error: 'invalid_remote_response' });
        const requests = raw.map(parseRejectedRequest);
        if (requests.some((item) => item === null))
          return jsonResponse(502, { error: 'invalid_remote_response' });
        return jsonResponse(200, { schemaVersion: 1, requests });
      }
      const raw = await dependencies.store.list({ authUserId, deviceId, limit });
      if (!Array.isArray(raw)) return jsonResponse(502, { error: 'invalid_remote_response' });
      const requests = raw.map(parsePendingRequest);
      if (requests.some((item) => item === null)) {
        return jsonResponse(502, { error: 'invalid_remote_response' });
      }
      return jsonResponse(200, { schemaVersion: 1, requests });
    }

    const body = await readBody(request);
    if (body === null || typeof body.action !== 'string') {
      return jsonResponse(400, { error: 'invalid_online_order_operation' });
    }

    if (body.action === 'CLAIM') {
      if (!exactKeys(body, ['action', 'requestId'])) {
        return jsonResponse(400, { error: 'invalid_online_order_operation' });
      }
      const requestId = uuid(body.requestId);
      if (requestId === null) return jsonResponse(400, { error: 'invalid_online_order_operation' });
      const claimed = parsePendingRequest(
        await dependencies.store.claim({ authUserId, deviceId, requestId }),
      );
      if (claimed === null || claimed.status !== 'PROCESSING') {
        return jsonResponse(502, { error: 'invalid_remote_response' });
      }
      return jsonResponse(200, { schemaVersion: 1, ...claimed });
    }

    if (body.action === 'RELEASE') {
      if (!exactKeys(body, ['action', 'requestId', 'processingOrderId'])) {
        return jsonResponse(400, { error: 'invalid_online_order_operation' });
      }
      const requestId = uuid(body.requestId);
      const processingOrderId = uuid(body.processingOrderId);
      if (requestId === null || processingOrderId === null) {
        return jsonResponse(400, { error: 'invalid_online_order_operation' });
      }
      const released = parseResolution(
        await dependencies.store.release({ authUserId, deviceId, requestId, processingOrderId }),
        'PENDING',
      );
      if (released === null) return jsonResponse(502, { error: 'invalid_remote_response' });
      return jsonResponse(200, { schemaVersion: 1, ...released });
    }

    if (body.action === 'REJECT') {
      if (!exactKeys(body, ['action', 'requestId', 'processingOrderId', 'reason'])) {
        return jsonResponse(400, { error: 'invalid_online_order_operation' });
      }
      const requestId = uuid(body.requestId);
      const processingOrderId = uuid(body.processingOrderId);
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (
        requestId === null ||
        processingOrderId === null ||
        reason.length === 0 ||
        reason.length > 500
      ) {
        return jsonResponse(400, { error: 'invalid_online_order_operation' });
      }
      const rejected = parseResolution(
        await dependencies.store.reject({
          authUserId,
          deviceId,
          requestId,
          processingOrderId,
          reason,
        }),
        'REJECTED',
      );
      if (rejected === null) return jsonResponse(502, { error: 'invalid_remote_response' });
      return jsonResponse(200, { schemaVersion: 1, ...rejected });
    }

    return jsonResponse(400, { error: 'invalid_online_order_operation' });
  } catch (error) {
    return mapStoreError(error);
  }
}
