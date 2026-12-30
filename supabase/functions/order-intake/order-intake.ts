import {
  resolveIngredientRemovals,
  type IngredientRemoval,
} from '../../../packages/domain/src/ingredientRemovals.ts';
import {
  OnlineOrderIntakeContractError,
  parseOnlineOrderRequestV1,
  parseOnlineDeliveryQuoteRequestV1,
  type OnlineDeliveryQuoteRequestV1,
  isOnlineOrderTrackingToken,
  parseOnlineOrderTrackingV1,
  parseOnlineOrderIntakeSuccessV1,
  type OnlineOrderRequestV1,
  type OnlineOrderPaymentAllocationV1,
} from '../../../packages/order-intake-contracts/src/index.ts';
import { normalizeEgyptianPhone } from '../../../packages/domain/src/phone.ts';

const MAX_BODY_BYTES = 64 * 1024;
const INTAKE_CAPACITY_ERROR = 'TUX_ONLINE_ORDER_INTAKE_CAPACITY_EXCEEDED';
const INTAKE_SOURCE_RATE_ERROR = 'TUX_ONLINE_ORDER_INTAKE_SOURCE_RATE_LIMITED';

export interface OnlineOrderCatalogCategory {
  id: string;
  shopId: string;
  active: boolean;
}

export interface OnlineOrderCatalogProduct {
  id: string;
  shopId: string;
  categoryId: string;
  name: string;
  priceMinor: number;
  active: boolean;
  soldOut: boolean;
  isCombo: boolean;
  removableIngredients?: readonly IngredientRemoval[];
}

export interface OnlineOrderCatalogModifier {
  id: string;
  shopId: string;
  name: string;
  priceMinor: number;
  active: boolean;
  standaloneProductId: string | null;
}

export interface OnlineOrderProductModifierLink {
  productId: string;
  modifierId: string;
  maxQuantity: number | null;
}

export interface OnlineOrderComboBeverageOption {
  comboProductId: string;
  beverageProductId: string;
}

export interface OnlineOrderCatalogAuthority {
  shop: { id: string; active: boolean };
  categories: OnlineOrderCatalogCategory[];
  products: OnlineOrderCatalogProduct[];
  modifiers: OnlineOrderCatalogModifier[];
  productModifierLinks: OnlineOrderProductModifierLink[];
  comboBeverageOptions: OnlineOrderComboBeverageOption[];
}

export interface OnlineOrderStoredRequest {
  id: string;
  shopId: string;
  idempotencyKey: string;
  requestSha256: string;
  customerAuthUserId?: string | null;
  status: 'PENDING' | 'PROCESSING' | 'ACCEPTED' | 'REJECTED';
}

export type OnlineOrderDeliveryRouteResult =
  | {
      ok: true;
      shopId: string;
      zoneId: string;
      zoneName: string;
      zoneVersion?: number;
      feeMinor: number;
      minimumOrderMinor: number;
      fallbackUsed: boolean;
    }
  | {
      ok: false;
      code: 'delivery_unavailable' | 'delivery_closed' | 'minimum_order_not_met';
    };

export interface OnlineOrderPendingInsert {
  id: string;
  requestedShopId: string;
  shopId: string;
  idempotencyKey: string;
  requestSha256: string;
  customerAuthUserId?: string | null;
  sourceFingerprint: string;
  catalogRevision: string;
  status: 'PENDING';
  fulfillmentPreference: 'DELIVERY' | 'PICKUP';
  paymentPreference: 'CASH' | 'INSTAPAY' | 'MIXED';
  requestedTotalMinor?: number | null;
  paymentAllocations?: OnlineOrderPaymentAllocationV1[] | null;
  customerName: string;
  normalizedPhone: string | null;
  deliveryAddress: string | null;
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
  deliveryZoneId: string | null;
  deliveryZoneName: string | null;
  deliveryFeeMinor: number | null;
  deliveryMinimumOrderMinor: number | null;
  deliveryFallbackUsed: boolean;
  deliveryRoutingSnapshot: Record<string, unknown> | null;
  trustedItems: Array<Record<string, unknown>>;
  itemsSubtotalMinor: number;
  orderNote: string | null;
  promotionId: string | null;
  loyaltyPointsToRedeem: number;
  acceptedOrderId: null;
}

export interface OnlineOrderPublishedOrderType {
  behavior: 'TAKE_AWAY' | 'DINE_IN' | 'DELIVERY' | 'OTHER';
  active: boolean;
}

export interface OnlineOrderPublishedPaymentMethod {
  id: string;
  displayName: string;
  logicType: 'CASH' | 'CARD' | 'DIGITAL' | 'OTHER';
  active: boolean;
  channel: 'POS' | 'ONLINE' | 'BOTH';
  integrationReference: string | null;
}

export interface OnlineOrderPublishedWeeklyHours {
  serviceKind: 'OPEN' | 'DELIVERY' | 'ONLINE';
  dayOfWeek: number;
  timezone: 'Africa/Cairo';
  opensLocal: string;
  closesLocal: string;
  active: boolean;
}

export interface OnlineOrderPublishedSpecialHours {
  serviceDate: string;
  serviceKind: 'OPEN' | 'DELIVERY' | 'ONLINE';
  timezone: 'Africa/Cairo';
  closed: boolean;
  opensLocal: string | null;
  closesLocal: string | null;
}

export interface OnlineOrderPublishedCheckoutAuthority {
  shopId: string;
  configurationVersion: number;
  settingsVersion: number | null;
  lifecycleState: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  temporaryClosed: boolean;
  onlineOrdersPaused: boolean;
  minimumOrderMinor: number;
  serviceChargeBps?: number;
  taxBps?: number;
  requireCustomerPhone?: boolean;
  weeklyHours?: readonly OnlineOrderPublishedWeeklyHours[];
  specialHours?: readonly OnlineOrderPublishedSpecialHours[];
  orderTypes: readonly OnlineOrderPublishedOrderType[];
  paymentMethods: readonly OnlineOrderPublishedPaymentMethod[];
  paymentMethodZoneRules?: readonly {
    paymentMethodId: string;
    deliveryZoneId: string;
    allowed: boolean;
  }[];
}

export interface OnlineOrderIntakeStore {
  loadCatalog(shopId: string): Promise<OnlineOrderCatalogAuthority | null>;
  readPublicDeliveryRelease?(shopId: string): Promise<boolean>;
  /** Production uses a service-only, installation-wide admission budget. */
  claimPublicWorkBudget?(
    kind: 'INTAKE' | 'QUOTE',
  ): Promise<{ allowed: boolean; retryAfterSeconds: number }>;
  loadPublishedCheckoutAuthority?(
    shopId: string,
  ): Promise<OnlineOrderPublishedCheckoutAuthority | null>;
  loadOwnedDeliveryAddress?(
    userId: string,
    addressId: string,
  ): Promise<{
    revision: number;
    address: string;
    apartmentNumber: string | null;
    latitude: number;
    longitude: number;
  } | null>;
  resolveDeliveryRoute?(input: {
    requestedShopId: string;
    latitude: number;
    longitude: number;
    subtotalMinor: number;
    at: string;
  }): Promise<OnlineOrderDeliveryRouteResult>;
  translateRequestToShop?(input: {
    requestedShopId: string;
    targetShopId: string;
    request: OnlineOrderRequestV1;
  }): Promise<OnlineOrderRequestV1 | null>;
  findByIdempotency(
    requestedShopId: string,
    idempotencyKey: string,
  ): Promise<OnlineOrderStoredRequest | null>;
  insertPending(record: OnlineOrderPendingInsert): Promise<void>;
  /** Actual production store supplies both. Legacy test/rolling transports may omit. */
  readTrackingReceipt?(identity: {
    requestId: string;
    requestedShopId: string;
    idempotencyKey: string;
    requestSha256: string;
    customerAuthUserId: string | null;
  }): Promise<unknown>;
  authenticateCustomer?(token: string): Promise<{ userId: string } | { status: 401 | 403 }>;
  trackOnlineOrder?(token: string, sourceFingerprint: string): Promise<unknown>;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type, authorization, apikey',
    },
  });
}

function errorResponse(status: number, code: string, currentTotalMinor?: number): Response {
  return jsonResponse(status, {
    schemaVersion: 1,
    error: { code, ...(currentTotalMinor === undefined ? {} : { currentTotalMinor }) },
  });
}

// Accumulate at most the accepted byte limit rather than calling text() on
// the unrestricted incoming stream. A transport-supplied oversized single
// chunk is rejected without copying or decoding it.
async function boundedRequestText(
  request: Request,
): Promise<{ text: string } | { error: 400 | 413 }> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return { error: 413 };
  if (!request.body) return { text: '' };
  const reader = request.body.getReader();
  let count = 0;
  const buffer = new Uint8Array(MAX_BODY_BYTES);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > MAX_BODY_BYTES - count) {
        void reader.cancel().catch(() => undefined);
        return { error: 413 };
      }
      buffer.set(value, count);
      count += value.byteLength;
    }
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, count)) };
  } catch {
    return { error: 400 };
  } finally {
    reader.releaseLock();
  }
}

async function admitPublicWork(
  store: OnlineOrderIntakeStore,
  kind: 'INTAKE' | 'QUOTE',
  required: boolean,
): Promise<Response | null> {
  if (!store.claimPublicWorkBudget)
    return required ? errorResponse(503, 'intake_unavailable') : null;
  try {
    const result = await store.claimPublicWorkBudget(kind);
    if (result.allowed === true && result.retryAfterSeconds === 0) return null;
    if (
      result.allowed !== false ||
      !Number.isSafeInteger(result.retryAfterSeconds) ||
      result.retryAfterSeconds < 1 ||
      result.retryAfterSeconds > 60
    )
      return errorResponse(503, 'intake_unavailable');
    const response = errorResponse(429, 'intake_rate_limited');
    response.headers.set('retry-after', String(result.retryAfterSeconds));
    return response;
  } catch {
    return errorResponse(503, 'intake_unavailable');
  }
}

async function successResponse(
  status: number,
  requestId: string,
  store: OnlineOrderIntakeStore,
  requestedShopId: string,
  idempotencyKey: string,
  requestSha256: string,
  customerAuthUserId: string | null,
): Promise<Response> {
  const base = { schemaVersion: 1, requestId, status: 'PENDING' };
  if (!store.readTrackingReceipt) return jsonResponse(status, base);
  const proof = await store.readTrackingReceipt({
    requestId,
    requestedShopId,
    idempotencyKey,
    requestSha256,
    customerAuthUserId,
  });
  if (!proof || typeof proof !== 'object' || Array.isArray(proof))
    throw new Error('tracking receipt unavailable');
  const result = parseOnlineOrderIntakeSuccessV1({ ...base, ...proof });
  if (result.requestId !== requestId || !result.orderNumber || !result.trackingToken)
    throw new Error('tracking receipt mismatch');
  return jsonResponse(status, result);
}
async function trackRequest(
  value: Record<string, unknown>,
  request: Request,
  store: OnlineOrderIntakeStore,
): Promise<Response> {
  if (
    Object.keys(value).length !== 2 ||
    value.action !== 'TRACK_ORDER' ||
    !isOnlineOrderTrackingToken(value.trackingToken)
  )
    return errorResponse(400, 'invalid_request');
  if (!store.trackOnlineOrder) return errorResponse(503, 'tracking_unavailable');
  try {
    const row = await store.trackOnlineOrder(value.trackingToken, await sourceFingerprint(request));
    if (row === null) return errorResponse(404, 'tracking_not_found');
    return jsonResponse(200, parseOnlineOrderTrackingV1(row));
  } catch (error) {
    if (errorMessage(error).includes('TUX_ONLINE_TRACKING_RATE_LIMITED'))
      return errorResponse(429, 'tracking_rate_limited');
    return errorResponse(503, 'tracking_unavailable');
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null) {
    const message = Reflect.get(error, 'message');
    if (typeof message === 'string') return message;
  }
  return '';
}

function isIntakeRateLimitError(error: unknown): boolean {
  const message = errorMessage(error);
  return message.includes(INTAKE_CAPACITY_ERROR) || message.includes(INTAKE_SOURCE_RATE_ERROR);
}

async function sha256Hex(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function sourceFingerprint(httpRequest: Request): Promise<string> {
  const forwardedFor = httpRequest.headers.get('x-forwarded-for');
  const forwardedChain = (forwardedFor ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const gatewayAddress =
    forwardedChain.at(-1) ??
    httpRequest.headers.get('cf-connecting-ip')?.trim() ??
    httpRequest.headers.get('x-real-ip')?.trim() ??
    'gateway-address-unavailable';
  return sha256Hex({ gatewayAddress });
}

function assertTrustedMoney(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} is not a trusted non-negative safe integer`);
  }
}

function assertBasisPoints(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > 10_000)
    throw new Error(`${label} is not a trusted basis-point rate`);
}

function applyPublishedBasisPoints(baseMinor: number, basisPoints: number): number {
  assertTrustedMoney(baseMinor, 'published checkout base');
  assertBasisPoints(basisPoints, 'published checkout rate');
  const rounded = (BigInt(baseMinor) * BigInt(basisPoints) + 5_000n) / 10_000n;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('published checkout overflow');
  return Number(rounded);
}

export function calculatePublishedCheckoutPricing(
  itemsSubtotalMinor: number,
  authority: Pick<OnlineOrderPublishedCheckoutAuthority, 'serviceChargeBps' | 'taxBps'>,
): {
  itemsSubtotalMinor: number;
  serviceChargeMinor: number;
  taxMinor: number;
  totalMinor: number;
} {
  assertTrustedMoney(itemsSubtotalMinor, 'published checkout items subtotal');
  const serviceChargeMinor = applyPublishedBasisPoints(
    itemsSubtotalMinor,
    authority.serviceChargeBps ?? 0,
  );
  const preTaxMinor = itemsSubtotalMinor + serviceChargeMinor;
  if (!Number.isSafeInteger(preTaxMinor)) throw new Error('published checkout overflow');
  const taxMinor = applyPublishedBasisPoints(preTaxMinor, authority.taxBps ?? 0);
  const totalMinor = preTaxMinor + taxMinor;
  if (!Number.isSafeInteger(totalMinor)) throw new Error('published checkout overflow');
  return { itemsSubtotalMinor, serviceChargeMinor, taxMinor, totalMinor };
}

function canonicalRequest(request: OnlineOrderRequestV1, normalizedPhone: string | null): unknown {
  return {
    schemaVersion: 1,
    shopId: request.shopId,
    idempotencyKey: request.idempotencyKey,
    customer: {
      name: request.customer.name,
      phone: normalizedPhone,
      address: request.customer.address,
    },
    fulfillmentPreference: request.fulfillmentPreference,
    paymentPreference: request.paymentPreference,
    ...(request.quotedTotalMinor === undefined
      ? {}
      : {
          quotedTotalMinor: request.quotedTotalMinor,
          paymentAllocations: request.paymentAllocations,
        }),
    items: request.items.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
      addonProductIds: [...item.addonProductIds],
      modifierSelections: item.modifierSelections.map((selection) => ({
        modifierId: selection.modifierId,
        quantity: selection.quantity,
      })),
      ...(item.removedIngredientIds?.length
        ? { removedIngredientIds: item.removedIngredientIds }
        : {}),
      comboBeverageProductId: item.comboBeverageProductId,
      note: item.note,
    })),
    orderNote: request.orderNote,
    ...(request.reward === undefined ? {} : { reward: request.reward }),
    ...(request.deliveryAddressId === undefined
      ? {}
      : {
          deliveryAddressId: request.deliveryAddressId,
          deliveryAddressRevision: request.deliveryAddressRevision,
          deliveryQuote: request.deliveryQuote,
        }),
    ...(request.deliveryLocation === undefined
      ? {}
      : {
          deliveryLocation: {
            latitude: request.deliveryLocation.latitude,
            longitude: request.deliveryLocation.longitude,
          },
        }),
  };
}

function canonicalCatalogForRevision(catalog: OnlineOrderCatalogAuthority): unknown {
  const byId = <T extends { id: string }>(rows: T[]): T[] =>
    [...rows].sort((a, b) => a.id.localeCompare(b.id));
  return {
    shop: catalog.shop,
    categories: byId(catalog.categories),
    products: byId(catalog.products),
    modifiers: byId(catalog.modifiers),
    productModifierLinks: [...catalog.productModifierLinks].sort((a, b) =>
      `${a.productId}:${a.modifierId}`.localeCompare(`${b.productId}:${b.modifierId}`),
    ),
    comboBeverageOptions: [...catalog.comboBeverageOptions].sort((a, b) =>
      `${a.comboProductId}:${a.beverageProductId}`.localeCompare(
        `${b.comboProductId}:${b.beverageProductId}`,
      ),
    ),
  };
}

function validateCatalogTenant(catalog: OnlineOrderCatalogAuthority, shopId: string): void {
  if (catalog.shop.id !== shopId) throw new Error('catalog shop mismatch');
  if (catalog.categories.some((category) => category.shopId !== shopId)) {
    throw new Error('cross-shop category authority');
  }
  if (catalog.products.some((product) => product.shopId !== shopId)) {
    throw new Error('cross-shop product authority');
  }
  if (catalog.modifiers.some((modifier) => modifier.shopId !== shopId)) {
    throw new Error('cross-shop modifier authority');
  }
  const categoryIds = new Set(catalog.categories.map((category) => category.id));
  const productIds = new Set(catalog.products.map((product) => product.id));
  const modifierIds = new Set(catalog.modifiers.map((modifier) => modifier.id));
  if (
    catalog.products.some((product) => !categoryIds.has(product.categoryId)) ||
    catalog.productModifierLinks.some(
      (link) => !productIds.has(link.productId) || !modifierIds.has(link.modifierId),
    ) ||
    catalog.comboBeverageOptions.some(
      (option) =>
        !productIds.has(option.comboProductId) || !productIds.has(option.beverageProductId),
    )
  ) {
    throw new Error('catalog relationship authority mismatch');
  }
}

function buildTrustedItems(
  request: OnlineOrderRequestV1,
  catalog: OnlineOrderCatalogAuthority,
): { trustedItems: Array<Record<string, unknown>>; itemsSubtotalMinor: number } | Response {
  const categories = new Map(catalog.categories.map((category) => [category.id, category]));
  const products = new Map(catalog.products.map((product) => [product.id, product]));
  const modifiers = new Map(catalog.modifiers.map((modifier) => [modifier.id, modifier]));
  const links = new Map(
    catalog.productModifierLinks.map((link) => [`${link.productId}:${link.modifierId}`, link]),
  );
  const comboOptions = new Set(
    catalog.comboBeverageOptions.map(
      (option) => `${option.comboProductId}:${option.beverageProductId}`,
    ),
  );
  const standaloneModifiers = new Map<string, OnlineOrderCatalogModifier>();
  for (const modifier of catalog.modifiers) {
    if (modifier.standaloneProductId !== null) {
      if (standaloneModifiers.has(modifier.standaloneProductId)) {
        throw new Error('ambiguous standalone modifier authority');
      }
      standaloneModifiers.set(modifier.standaloneProductId, modifier);
    }
  }

  const productAvailable = (product: OnlineOrderCatalogProduct | undefined): boolean =>
    product !== undefined &&
    product.active &&
    !product.soldOut &&
    categories.get(product.categoryId)?.active === true;

  let itemsSubtotalMinor = 0;
  const trustedItems: Array<Record<string, unknown>> = [];

  for (const item of request.items) {
    const product = products.get(item.productId);
    // Match public Menu base-product availability; zero-price options may
    // still be legitimately included in paid modifiers and combos.
    if (!productAvailable(product) || product!.priceMinor <= 0) {
      return errorResponse(409, 'item_unavailable');
    }
    assertTrustedMoney(product!.priceMinor, 'product price');

    let removedIngredients: readonly IngredientRemoval[];
    try {
      removedIngredients = resolveIngredientRemovals(
        product!.removableIngredients ?? [],
        item.removedIngredientIds ?? [],
      );
    } catch {
      return errorResponse(400, 'invalid_selection');
    }
    const trustedModifiers: Array<Record<string, unknown>> = [];
    const selectedModifierIds = new Set<string>();
    let modifiersUnitMinor = 0;

    for (const selection of item.modifierSelections) {
      const modifier = modifiers.get(selection.modifierId);
      const link = links.get(`${item.productId}:${selection.modifierId}`);
      if (!modifier || !modifier.active || !link) return errorResponse(400, 'invalid_selection');
      if (
        modifier.standaloneProductId !== null &&
        !productAvailable(products.get(modifier.standaloneProductId))
      ) {
        return errorResponse(409, 'item_unavailable');
      }
      if (link.maxQuantity !== null && selection.quantity > link.maxQuantity) {
        return errorResponse(400, 'invalid_selection');
      }
      if (selectedModifierIds.has(modifier.id)) return errorResponse(400, 'invalid_selection');
      selectedModifierIds.add(modifier.id);
      assertTrustedMoney(modifier.priceMinor, 'modifier price');
      const modifierMinor = modifier.priceMinor * selection.quantity;
      if (!Number.isSafeInteger(modifierMinor)) throw new Error('modifier subtotal overflow');
      modifiersUnitMinor += modifierMinor;
      if (!Number.isSafeInteger(modifiersUnitMinor)) throw new Error('modifier subtotal overflow');
      trustedModifiers.push({
        modifierId: modifier.id,
        label: modifier.name,
        unitPriceMinor: modifier.priceMinor,
        quantity: selection.quantity,
      });
    }

    for (const addonProductId of item.addonProductIds) {
      const addonProduct = products.get(addonProductId);
      if (!productAvailable(addonProduct)) {
        return errorResponse(409, 'item_unavailable');
      }
      const modifier = standaloneModifiers.get(addonProductId);
      if (!modifier || !modifier.active) return errorResponse(400, 'invalid_selection');
      const link = links.get(`${item.productId}:${modifier.id}`);
      if (!link || selectedModifierIds.has(modifier.id)) {
        return errorResponse(400, 'invalid_selection');
      }
      selectedModifierIds.add(modifier.id);
      assertTrustedMoney(modifier.priceMinor, 'addon modifier price');
      modifiersUnitMinor += modifier.priceMinor;
      if (!Number.isSafeInteger(modifiersUnitMinor)) throw new Error('addon subtotal overflow');
      trustedModifiers.push({
        modifierId: modifier.id,
        label: modifier.name,
        unitPriceMinor: modifier.priceMinor,
        quantity: 1,
      });
    }

    let comboBeverage: Record<string, unknown> | null = null;
    if (item.comboBeverageProductId !== null) {
      if (!product!.isCombo) return errorResponse(400, 'invalid_selection');
      const beverage = products.get(item.comboBeverageProductId);
      if (
        !productAvailable(beverage) ||
        !comboOptions.has(`${item.productId}:${item.comboBeverageProductId}`)
      ) {
        return errorResponse(400, 'invalid_selection');
      }
      comboBeverage = { productId: beverage!.id, label: beverage!.name };
    } else if (product!.isCombo) {
      return errorResponse(400, 'invalid_selection');
    }

    const unitConfiguredMinor = product!.priceMinor + modifiersUnitMinor;
    const lineMinor = unitConfiguredMinor * item.quantity;
    if (!Number.isSafeInteger(unitConfiguredMinor) || !Number.isSafeInteger(lineMinor)) {
      throw new Error('line subtotal overflow');
    }
    itemsSubtotalMinor += lineMinor;
    if (!Number.isSafeInteger(itemsSubtotalMinor)) throw new Error('order subtotal overflow');

    trustedItems.push({
      productId: product!.id,
      productName: product!.name,
      unitPriceMinor: product!.priceMinor,
      quantity: item.quantity,
      modifiers: trustedModifiers,
      ...(removedIngredients.length ? { removedIngredients } : {}),
      comboBeverage,
      note: item.note,
    });
  }

  return { trustedItems, itemsSubtotalMinor };
}

function isOnlinePaymentMethod(method: OnlineOrderPublishedPaymentMethod): boolean {
  return method.active && (method.channel === 'ONLINE' || method.channel === 'BOTH');
}

function isPublishedInstaPayMethod(method: OnlineOrderPublishedPaymentMethod): boolean {
  if (method.logicType !== 'DIGITAL') return false;
  const integration = method.integrationReference?.trim().toUpperCase() ?? null;
  if (integration !== null) return integration === 'INSTAPAY';
  return method.displayName.replace(/\s+/g, '').toUpperCase() === 'INSTAPAY';
}

const ONLINE_ORDERING_OUTSIDE_HOURS = 'online_ordering_outside_hours';
const ONLINE_ORDERING_TIMEZONE = 'Africa/Cairo';
const CAIRO_WEEKDAY: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

interface CairoLocalClock {
  serviceDate: string;
  dayOfWeek: number;
  secondOfDay: number;
}

function cairoLocalClock(now: Date): CairoLocalClock {
  const parts = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
    timeZone: ONLINE_ORDERING_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  const dayOfWeek = CAIRO_WEEKDAY[value('weekday')];
  const hour = Number(value('hour'));
  const minute = Number(value('minute'));
  const second = Number(value('second'));
  if (
    dayOfWeek === undefined ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    !Number.isInteger(second)
  ) {
    throw new Error('failed to resolve Africa/Cairo online-order clock');
  }
  return {
    serviceDate: `${value('year')}-${value('month')}-${value('day')}`,
    dayOfWeek,
    secondOfDay: hour * 3600 + minute * 60 + second + now.getUTCMilliseconds() / 1000,
  };
}

function adjacentServiceDate(serviceDate: string, deltaDays: number): string {
  const [year, month, day] = serviceDate.split('-').map(Number);
  const value = new Date(Date.UTC(year!, month! - 1, day! + deltaDays));
  return `${value.getUTCFullYear().toString().padStart(4, '0')}-${(value.getUTCMonth() + 1)
    .toString()
    .padStart(2, '0')}-${value.getUTCDate().toString().padStart(2, '0')}`;
}

function localTimeSecond(value: string): number {
  const match = /^(\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/.exec(value);
  if (!match) throw new Error('published online ordering hour is invalid');
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? '0');
  if (hour > 23 || minute > 59 || second < 0 || second >= 60) {
    throw new Error('published online ordering hour is invalid');
  }
  return hour * 3600 + minute * 60 + second;
}

function startsOnServiceDate(
  opensLocal: string,
  closesLocal: string,
  secondOfDay: number,
): boolean {
  const opens = localTimeSecond(opensLocal);
  const closes = localTimeSecond(closesLocal);
  return opens === closes
    ? false
    : opens < closes
      ? secondOfDay >= opens && secondOfDay < closes
      : secondOfDay >= opens;
}

function carriesIntoNextDate(
  opensLocal: string,
  closesLocal: string,
  secondOfDay: number,
): boolean {
  const opens = localTimeSecond(opensLocal);
  const closes = localTimeSecond(closesLocal);
  return closes < opens && secondOfDay < closes;
}

function isPublishedServiceKindOpenAt(
  authority: OnlineOrderPublishedCheckoutAuthority,
  serviceKind: OnlineOrderPublishedWeeklyHours['serviceKind'],
  now: Date,
): boolean {
  const configuredWeeklyHours = (authority.weeklyHours ?? []).filter(
    (hours) => hours.serviceKind === serviceKind,
  );
  const weeklyHours = configuredWeeklyHours.filter((hours) => hours.active);
  const specialHours = (authority.specialHours ?? []).filter(
    (hours) => hours.serviceKind === serviceKind,
  );
  // Legacy no-row settings are unrestricted, but an explicitly inactive
  // schedule is closed, including its last disabled row.
  if (configuredWeeklyHours.length === 0 && specialHours.length === 0) return true;

  const clock = cairoLocalClock(now);
  const currentSpecial = specialHours.find((hours) => hours.serviceDate === clock.serviceDate);
  if (currentSpecial) {
    if (currentSpecial.closed || !currentSpecial.opensLocal || !currentSpecial.closesLocal) {
      return false;
    }
    return startsOnServiceDate(
      currentSpecial.opensLocal,
      currentSpecial.closesLocal,
      clock.secondOfDay,
    );
  }

  const previousDate = adjacentServiceDate(clock.serviceDate, -1);
  const previousSpecial = specialHours.find((hours) => hours.serviceDate === previousDate);
  if (previousSpecial) {
    if (
      !previousSpecial.closed &&
      previousSpecial.opensLocal &&
      previousSpecial.closesLocal &&
      carriesIntoNextDate(
        previousSpecial.opensLocal,
        previousSpecial.closesLocal,
        clock.secondOfDay,
      )
    ) {
      return true;
    }
  } else {
    const previousDay = (clock.dayOfWeek + 6) % 7;
    if (
      weeklyHours.some(
        (hours) =>
          hours.dayOfWeek === previousDay &&
          carriesIntoNextDate(hours.opensLocal, hours.closesLocal, clock.secondOfDay),
      )
    ) {
      return true;
    }
  }

  return weeklyHours.some(
    (hours) =>
      hours.dayOfWeek === clock.dayOfWeek &&
      startsOnServiceDate(hours.opensLocal, hours.closesLocal, clock.secondOfDay),
  );
}

export function isPublishedOnlineOrderingOpenAt(
  authority: OnlineOrderPublishedCheckoutAuthority,
  now: Date,
): boolean {
  return isPublishedServiceKindOpenAt(authority, 'ONLINE', now);
}

function publishedCheckoutPolicyError(
  request: OnlineOrderRequestV1,
  itemsSubtotalMinor: number,
  normalizedPhone: string | null,
  authority: OnlineOrderPublishedCheckoutAuthority,
  deliveryZoneId: string | null = null,
): Response | null {
  if (authority.shopId !== request.shopId) {
    throw new Error('published checkout authority shop mismatch');
  }
  assertTrustedMoney(authority.minimumOrderMinor, 'published minimum order');
  calculatePublishedCheckoutPricing(itemsSubtotalMinor, authority);

  if (authority.lifecycleState !== 'ACTIVE') return errorResponse(409, 'shop_unavailable');
  if (authority.temporaryClosed) return errorResponse(409, 'shop_temporarily_closed');
  if (authority.onlineOrdersPaused) return errorResponse(409, 'online_orders_paused');
  const now = new Date();
  if (!isPublishedOnlineOrderingOpenAt(authority, now)) {
    return errorResponse(409, ONLINE_ORDERING_OUTSIDE_HOURS);
  }
  if (
    !isPublishedServiceKindOpenAt(authority, 'OPEN', now) ||
    (request.fulfillmentPreference === 'DELIVERY' &&
      !isPublishedServiceKindOpenAt(authority, 'DELIVERY', now))
  ) {
    return errorResponse(409, 'fulfillment_outside_hours');
  }
  if (authority.requireCustomerPhone === true && normalizedPhone === null) {
    return errorResponse(409, 'customer_phone_required');
  }

  const requiredBehavior = request.fulfillmentPreference === 'DELIVERY' ? 'DELIVERY' : 'TAKE_AWAY';
  if (
    !authority.orderTypes.some(
      (orderType) => orderType.active && orderType.behavior === requiredBehavior,
    )
  ) {
    return errorResponse(409, 'fulfillment_unavailable');
  }

  if (itemsSubtotalMinor < authority.minimumOrderMinor) {
    return errorResponse(409, 'minimum_order_not_met');
  }

  const onlineMethods = authority.paymentMethods.filter((method) => {
    if (!isOnlinePaymentMethod(method)) return false;
    if (deliveryZoneId === null) return true;
    return !authority.paymentMethodZoneRules?.some(
      (rule) =>
        rule.paymentMethodId === method.id &&
        rule.deliveryZoneId === deliveryZoneId &&
        rule.allowed === false,
    );
  });
  const cashAvailable = onlineMethods.some((method) => method.logicType === 'CASH');
  const instaPayAvailable = onlineMethods.some(isPublishedInstaPayMethod);
  const paymentAvailable =
    request.paymentPreference === 'CASH'
      ? cashAvailable
      : request.paymentPreference === 'INSTAPAY'
        ? instaPayAvailable
        : cashAvailable && instaPayAvailable;

  return paymentAvailable ? null : errorResponse(409, 'payment_method_unavailable');
}

async function publicDeliveryReleased(
  store: OnlineOrderIntakeStore,
  shopId: string,
  required: boolean,
): Promise<boolean> {
  if (!required) return true;
  try {
    return (await store.readPublicDeliveryRelease?.(shopId)) === true;
  } catch {
    return false;
  }
}

async function quoteDelivery(
  raw: unknown,
  httpRequest: Request,
  store: OnlineOrderIntakeStore,
  enabled: boolean,
  requireWorkBudget: boolean,
  requirePublicDeliveryRelease: boolean,
): Promise<Response> {
  if (!enabled) return errorResponse(409, 'public_delivery_temporarily_disabled');
  const request: OnlineDeliveryQuoteRequestV1 = parseOnlineDeliveryQuoteRequestV1(raw);
  const token = /^Bearer ([^\s]+)$/i.exec(httpRequest.headers.get('authorization') ?? '')?.[1];
  if (!token || !store.authenticateCustomer) return errorResponse(401, 'customer_auth_required');
  const budget = await admitPublicWork(store, 'QUOTE', requireWorkBudget);
  if (budget) return budget;
  const auth = await store.authenticateCustomer(token);
  if ('status' in auth) return errorResponse(auth.status, 'customer_auth_required');
  if (!(await publicDeliveryReleased(store, request.shopId, requirePublicDeliveryRelease)))
    return errorResponse(409, 'public_delivery_temporarily_disabled');
  if (
    !store.loadOwnedDeliveryAddress ||
    !store.resolveDeliveryRoute ||
    !store.loadPublishedCheckoutAuthority
  )
    return errorResponse(503, 'delivery_configuration_unavailable');
  const address = await store.loadOwnedDeliveryAddress(auth.userId, request.deliveryAddressId);
  if (!address) return errorResponse(404, 'delivery_address_unavailable');
  if (address.revision !== request.deliveryAddressRevision)
    return errorResponse(409, 'delivery_address_changed');
  if (!address.apartmentNumber?.trim()) return errorResponse(409, 'delivery_address_incomplete');
  const before = await store.loadPublishedCheckoutAuthority(request.shopId);
  const catalog = await store.loadCatalog(request.shopId);
  if (!catalog?.shop.active) return errorResponse(404, 'shop_not_found');
  validateCatalogTenant(catalog, request.shopId);
  const base: OnlineOrderRequestV1 = {
    schemaVersion: 1,
    shopId: request.shopId,
    idempotencyKey: request.deliveryAddressId,
    customer: { name: 'Customer', phone: null, address: null },
    fulfillmentPreference: 'DELIVERY',
    paymentPreference: 'CASH',
    items: request.items,
    orderNote: null,
  };
  const items = buildTrustedItems(base, catalog);
  if (items instanceof Response) return items;
  const authority = await store.loadPublishedCheckoutAuthority(request.shopId);
  if (!authority || !before) return errorResponse(503, 'published_configuration_unavailable');
  if (before.configurationVersion !== authority.configurationVersion)
    return errorResponse(409, 'delivery_quote_changed');
  const route = await store.resolveDeliveryRoute({
    requestedShopId: request.shopId,
    latitude: address.latitude,
    longitude: address.longitude,
    subtotalMinor: items.itemsSubtotalMinor,
    at: new Date().toISOString(),
  });
  if (!route.ok) return errorResponse(409, route.code);
  if (route.shopId !== request.shopId || route.fallbackUsed)
    return errorResponse(409, 'delivery_unavailable');
  if (requirePublicDeliveryRelease && (!route.zoneVersion || !authority.configurationVersion))
    return errorResponse(503, 'delivery_configuration_unavailable');
  const preferences = ['CASH', 'INSTAPAY', 'MIXED'] as const;
  const allowedPaymentPreferences = preferences.filter(
    (paymentPreference) =>
      !publishedCheckoutPolicyError(
        { ...base, paymentPreference },
        items.itemsSubtotalMinor,
        'verified-contact',
        authority,
        route.zoneId,
      ),
  );
  if (!allowedPaymentPreferences.length)
    return (
      publishedCheckoutPolicyError(
        base,
        items.itemsSubtotalMinor,
        'verified-contact',
        authority,
        route.zoneId,
      ) ?? errorResponse(409, 'payment_method_unavailable')
    );
  const pricing = calculatePublishedCheckoutPricing(items.itemsSubtotalMinor, authority);
  const totalMinor = pricing.totalMinor + route.feeMinor;
  assertTrustedMoney(totalMinor, 'delivery total');
  return jsonResponse(200, {
    schemaVersion: 1,
    deliveryAddressId: request.deliveryAddressId,
    deliveryAddressRevision: address.revision,
    zoneId: route.zoneId,
    zoneName: route.zoneName,
    feeMinor: route.feeMinor,
    ...(route.zoneVersion
      ? { zoneVersion: route.zoneVersion, configurationVersion: authority.configurationVersion }
      : {}),
    ...pricing,
    totalMinor,
    allowedPaymentPreferences,
  });
}

export async function handleOrderIntakeRequest(
  httpRequest: Request,
  store: OnlineOrderIntakeStore,
  options: {
    readonly publicDeliveryEnabled?: boolean;
    readonly requirePublicDeliveryRelease?: boolean;
    readonly requireRequestedPaymentAllocation?: boolean;
    readonly requireWorkBudget?: boolean;
  } = {},
): Promise<Response> {
  if (httpRequest.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'POST, OPTIONS',
        'access-control-allow-headers': 'content-type, authorization, apikey',
      },
    });
  }
  if (httpRequest.method !== 'POST') return errorResponse(405, 'method_not_allowed');

  let parsed: OnlineOrderRequestV1;
  try {
    const body = await boundedRequestText(httpRequest);
    if ('error' in body)
      return body.error === 413
        ? errorResponse(413, 'payload_too_large')
        : errorResponse(400, 'invalid_request');
    const rawBody = body.text;
    const raw: unknown = JSON.parse(rawBody);
    if (
      raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      (raw as Record<string, unknown>).action === 'TRACK_ORDER'
    )
      return trackRequest(raw as Record<string, unknown>, httpRequest, store);
    if (
      raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      (raw as Record<string, unknown>).action === 'QUOTE_DELIVERY'
    )
      return await quoteDelivery(
        raw,
        httpRequest,
        store,
        options.publicDeliveryEnabled === true,
        options.requireWorkBudget === true,
        options.requirePublicDeliveryRelease === true,
      );
    parsed = parseOnlineOrderRequestV1(raw);
  } catch (error) {
    if (error instanceof OnlineOrderIntakeContractError || error instanceof SyntaxError) {
      return errorResponse(400, 'invalid_request');
    }
    console.error(
      'order-intake request parse failed',
      error instanceof Error ? error.name : 'Error',
    );
    return errorResponse(500, 'intake_failed');
  }

  let normalizedPhone: string | null = null;
  if (parsed.customer.phone !== null) {
    const phone = normalizeEgyptianPhone(parsed.customer.phone);
    if (!phone.valid) return errorResponse(400, 'invalid_phone');
    normalizedPhone = phone.normalizedPhone;
  }

  const requestSha256 = await sha256Hex(canonicalRequest(parsed, normalizedPhone));
  try {
    // The indexed lookup is intentionally before admission: a lost response
    // must remain recoverable even while the new-work budget is exhausted.
    let existing = await store.findByIdempotency(parsed.shopId, parsed.idempotencyKey);
    if (!existing) {
      const budget = await admitPublicWork(store, 'INTAKE', options.requireWorkBudget === true);
      if (budget) {
        // A concurrent already-committed submission can race the first lookup.
        existing = await store.findByIdempotency(parsed.shopId, parsed.idempotencyKey);
        if (!existing) return budget;
      }
    }
    // Changed payloads are never replays and cannot justify Auth/catalog work.
    // This generic conflict contains no order data or tracking capability.
    if (existing && existing.requestSha256 !== requestSha256)
      return errorResponse(409, 'idempotency_conflict');
    let customerAuthUserId: string | null = null;
    const authorization = httpRequest.headers.get('authorization');
    if (authorization !== null) {
      const token = /^Bearer ([^\s]+)$/i.exec(authorization)?.[1];
      if (!token || !store.authenticateCustomer)
        return errorResponse(401, 'customer_auth_required');
      const auth = await store.authenticateCustomer(token);
      if ('status' in auth) return errorResponse(auth.status, 'customer_auth_required');
      customerAuthUserId = auth.userId;
    }
    if (existing) {
      if (
        existing.requestSha256 !== requestSha256 ||
        (existing.customerAuthUserId ?? null) !== customerAuthUserId
      ) {
        return errorResponse(409, 'idempotency_conflict');
      }
      if (existing.status === 'ACCEPTED') {
        return await successResponse(
          200,
          existing.id,
          store,
          parsed.shopId,
          parsed.idempotencyKey,
          requestSha256,
          customerAuthUserId,
        );
      }
      if (existing.status === 'REJECTED' && !store.readTrackingReceipt) {
        return errorResponse(409, 'request_resolved');
      }
      return await successResponse(
        200,
        existing.id,
        store,
        parsed.shopId,
        parsed.idempotencyKey,
        requestSha256,
        customerAuthUserId,
      );
    }

    if (
      parsed.fulfillmentPreference === 'DELIVERY' &&
      (options.publicDeliveryEnabled !== true ||
        !(await publicDeliveryReleased(
          store,
          parsed.shopId,
          options.requirePublicDeliveryRelease === true,
        )))
    ) {
      return errorResponse(409, 'public_delivery_temporarily_disabled');
    }

    // Old requests remain exactly replayable, even if the shop's current
    // policy changed. Fresh public pickup must contain customer contact and
    // explicit payment intent; a stale client must reload before creating one.
    if (
      parsed.fulfillmentPreference === 'PICKUP' &&
      options.requireRequestedPaymentAllocation === true
    ) {
      if (normalizedPhone === null) return errorResponse(400, 'customer_phone_required');
      if (parsed.quotedTotalMinor === undefined && parsed.paymentAllocations === undefined) {
        // Pre-intent Menu releases only understand the definite invalid_request
        // rejection. Do not leave their first failed checkout uncertain, and
        // never infer customer approval from a server price or split amount.
        // Existing exact idempotent retries are resolved above this guard.
        return jsonResponse(409, {
          schemaVersion: 1,
          error: {
            code: 'invalid_request',
            message: 'Reload the menu to review your order total and payment before submitting.',
          },
        });
      }
      if (parsed.quotedTotalMinor === undefined || parsed.paymentAllocations === undefined)
        return errorResponse(409, 'checkout_details_required');
    }
    if (
      parsed.quotedTotalMinor !== undefined &&
      (normalizedPhone === null ||
        (parsed.fulfillmentPreference !== 'PICKUP' && parsed.deliveryAddressId === undefined) ||
        (parsed.reward &&
          (parsed.reward.promotionId !== null || parsed.reward.loyaltyPointsToRedeem !== 0)))
    ) {
      return errorResponse(
        normalizedPhone === null ? 400 : 409,
        normalizedPhone === null ? 'customer_phone_required' : 'checkout_details_required',
      );
    }

    const requestedShopId = parsed.shopId;
    const finalShopId = requestedShopId;
    const finalRequest = parsed;
    const before =
      parsed.fulfillmentPreference === 'DELIVERY'
        ? await store.loadPublishedCheckoutAuthority?.(requestedShopId)
        : null;
    const finalCatalog = await store.loadCatalog(requestedShopId);
    if (!finalCatalog) return errorResponse(404, 'shop_not_found');
    if (!finalCatalog.shop.active) {
      return errorResponse(404, 'shop_not_found');
    }
    validateCatalogTenant(finalCatalog, requestedShopId);

    const finalTrusted = buildTrustedItems(finalRequest, finalCatalog);
    if (finalTrusted instanceof Response) return finalTrusted;

    const loadPublishedCheckoutAuthority = store.loadPublishedCheckoutAuthority;
    if (!loadPublishedCheckoutAuthority) {
      return errorResponse(503, 'published_configuration_unavailable');
    }
    const checkoutAuthority = await loadPublishedCheckoutAuthority.call(store, requestedShopId);
    if (!checkoutAuthority) return errorResponse(503, 'published_configuration_unavailable');
    if (
      parsed.fulfillmentPreference === 'DELIVERY' &&
      (!before || before.configurationVersion !== checkoutAuthority.configurationVersion)
    )
      return errorResponse(409, 'delivery_quote_changed');

    let ownedAddress: Awaited<
      ReturnType<NonNullable<OnlineOrderIntakeStore['loadOwnedDeliveryAddress']>>
    > = null;
    let deliveryRoute: Extract<OnlineOrderDeliveryRouteResult, { ok: true }> | null = null;
    if (parsed.fulfillmentPreference === 'DELIVERY') {
      if (!customerAuthUserId) return errorResponse(401, 'customer_auth_required');
      if (!parsed.deliveryAddressId || !parsed.deliveryAddressRevision || !parsed.deliveryQuote)
        return errorResponse(409, 'delivery_address_required');
      if (!store.loadOwnedDeliveryAddress)
        return errorResponse(503, 'delivery_configuration_unavailable');
      ownedAddress = await store.loadOwnedDeliveryAddress(
        customerAuthUserId,
        parsed.deliveryAddressId,
      );
      if (!ownedAddress) return errorResponse(404, 'delivery_address_unavailable');
      if (ownedAddress.revision !== parsed.deliveryAddressRevision)
        return errorResponse(409, 'delivery_address_changed');
      if (!ownedAddress.apartmentNumber?.trim())
        return errorResponse(409, 'delivery_address_incomplete');
      const coordinates = ownedAddress;
      const resolveDeliveryRoute = store.resolveDeliveryRoute;
      if (!resolveDeliveryRoute) {
        return errorResponse(503, 'delivery_configuration_unavailable');
      }
      const routingAt = new Date().toISOString();
      const resolve = (subtotalMinor: number) =>
        resolveDeliveryRoute.call(store, {
          requestedShopId,
          latitude: coordinates.latitude,
          longitude: coordinates.longitude,
          subtotalMinor,
          at: routingAt,
        });
      const resolved = await resolve(finalTrusted.itemsSubtotalMinor);
      if (!resolved.ok) return errorResponse(409, resolved.code);

      if (resolved.shopId !== requestedShopId || resolved.fallbackUsed)
        return errorResponse(409, 'delivery_unavailable');
      if (
        resolved.zoneId !== parsed.deliveryQuote.zoneId ||
        resolved.feeMinor !== parsed.deliveryQuote.feeMinor ||
        (options.requirePublicDeliveryRelease === true &&
          (!resolved.zoneVersion ||
            parsed.deliveryQuote.zoneVersion !== resolved.zoneVersion ||
            parsed.deliveryQuote.configurationVersion !== checkoutAuthority.configurationVersion))
      )
        return errorResponse(409, 'delivery_quote_changed');
      const policyError = publishedCheckoutPolicyError(
        finalRequest,
        finalTrusted.itemsSubtotalMinor,
        normalizedPhone,
        checkoutAuthority,
        resolved.zoneId,
      );
      if (policyError) return policyError;
      deliveryRoute = resolved;
    } else {
      const policyError = publishedCheckoutPolicyError(
        finalRequest,
        finalTrusted.itemsSubtotalMinor,
        normalizedPhone,
        checkoutAuthority,
      );
      if (policyError) return policyError;
    }

    // Price and tender are a requested allocation, never evidence of payment.
    // Validate exact server-calculated total (including published tax/service
    // charge) and reject stale displayed quotes instead of silently repricing.
    if (parsed.quotedTotalMinor !== undefined) {
      const currentTotalMinor =
        calculatePublishedCheckoutPricing(finalTrusted.itemsSubtotalMinor, checkoutAuthority)
          .totalMinor + (deliveryRoute?.feeMinor ?? 0);
      assertTrustedMoney(currentTotalMinor, 'delivery total');
      if (parsed.quotedTotalMinor !== currentTotalMinor)
        return parsed.fulfillmentPreference === 'DELIVERY'
          ? errorResponse(409, 'delivery_quote_changed')
          : errorResponse(409, 'quote_changed', currentTotalMinor);
    }

    const catalogRevision = await sha256Hex(canonicalCatalogForRevision(finalCatalog));
    const record: OnlineOrderPendingInsert = {
      id: crypto.randomUUID(),
      requestedShopId,
      shopId: finalShopId,
      idempotencyKey: parsed.idempotencyKey,
      requestSha256,
      customerAuthUserId,
      sourceFingerprint: await sourceFingerprint(httpRequest),
      catalogRevision,
      status: 'PENDING',
      fulfillmentPreference: parsed.fulfillmentPreference,
      paymentPreference: parsed.paymentPreference,
      requestedTotalMinor: parsed.quotedTotalMinor ?? null,
      paymentAllocations: parsed.paymentAllocations ?? null,
      customerName: parsed.customer.name,
      normalizedPhone,
      deliveryAddress: ownedAddress?.address ?? parsed.customer.address,
      deliveryLatitude: ownedAddress?.latitude ?? null,
      deliveryLongitude: ownedAddress?.longitude ?? null,
      deliveryZoneId: deliveryRoute?.zoneId ?? null,
      deliveryZoneName: deliveryRoute?.zoneName ?? null,
      deliveryFeeMinor: deliveryRoute?.feeMinor ?? null,
      deliveryMinimumOrderMinor: deliveryRoute?.minimumOrderMinor ?? null,
      deliveryFallbackUsed: deliveryRoute?.fallbackUsed ?? false,
      deliveryRoutingSnapshot:
        deliveryRoute === null
          ? null
          : {
              deliveryAddressId: parsed.deliveryAddressId,
              deliveryAddressRevision: parsed.deliveryAddressRevision,
              zoneVersion: deliveryRoute.zoneVersion,
              configurationVersion: checkoutAuthority.configurationVersion,
              requestedShopId: parsed.shopId,
              resolvedShopId: deliveryRoute.shopId,
              zoneId: deliveryRoute.zoneId,
              zoneName: deliveryRoute.zoneName,
              feeMinor: deliveryRoute.feeMinor,
              minimumOrderMinor: deliveryRoute.minimumOrderMinor,
              fallbackUsed: deliveryRoute.fallbackUsed,
            },
      trustedItems: finalTrusted.trustedItems,
      itemsSubtotalMinor: finalTrusted.itemsSubtotalMinor,
      orderNote: parsed.orderNote,
      promotionId: parsed.reward?.promotionId ?? null,
      loyaltyPointsToRedeem: parsed.reward?.loyaltyPointsToRedeem ?? 0,
      acceptedOrderId: null,
    };

    try {
      await store.insertPending(record);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'message' in error &&
        String(error.message).includes('TUX_PUBLIC_DELIVERY_TEMPORARILY_DISABLED')
      ) {
        return errorResponse(409, 'public_delivery_temporarily_disabled');
      }
      if (
        typeof error === 'object' &&
        error !== null &&
        'message' in error &&
        String(error.message).includes('TUX_DELIVERY_QUOTE_CHANGED')
      )
        return errorResponse(409, 'delivery_quote_changed');
      if (isIntakeRateLimitError(error)) {
        return errorResponse(429, 'intake_rate_limited');
      }
      const raced = await store.findByIdempotency(parsed.shopId, parsed.idempotencyKey);
      if (
        raced?.requestSha256 === requestSha256 &&
        (raced.customerAuthUserId ?? null) === customerAuthUserId &&
        (raced.status !== 'REJECTED' || !!store.readTrackingReceipt)
      ) {
        return await successResponse(
          200,
          raced.id,
          store,
          parsed.shopId,
          parsed.idempotencyKey,
          requestSha256,
          customerAuthUserId,
        );
      }
      if (
        raced?.requestSha256 === requestSha256 &&
        (raced.customerAuthUserId ?? null) === customerAuthUserId &&
        raced.status === 'REJECTED'
      ) {
        return errorResponse(409, 'request_resolved');
      }
      if (raced) return errorResponse(409, 'idempotency_conflict');
      // A publication may invalidate an otherwise valid selected ingredient
      // between the Edge catalog read and the authoritative insert. The exact
      // SQL denial means no row was inserted here; check raced receipts first
      // so an already-committed identical request remains recoverable.
      if (errorMessage(error) === 'TUX_INVALID_REMOVABLE_INGREDIENT')
        return errorResponse(409, 'invalid_selection');
      throw new Error('pending insert failed', { cause: error });
    }
    return await successResponse(
      202,
      record.id,
      store,
      parsed.shopId,
      parsed.idempotencyKey,
      requestSha256,
      customerAuthUserId,
    );
  } catch (error) {
    console.error('order-intake failed', error instanceof Error ? error.name : 'Error');
    return errorResponse(500, 'intake_failed');
  }
}
