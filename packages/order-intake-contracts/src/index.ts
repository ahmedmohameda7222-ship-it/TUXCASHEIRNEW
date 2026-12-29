export class OnlineOrderIntakeContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OnlineOrderIntakeContractError';
  }
}

export type OnlineOrderFulfillmentPreferenceV1 = 'DELIVERY' | 'PICKUP';
export type OnlineOrderPaymentPreferenceV1 = 'CASH' | 'INSTAPAY' | 'MIXED';

export type OnlineOrderRequestedPaymentMethodV1 = 'CASH' | 'INSTAPAY';

export interface OnlineOrderPaymentAllocationV1 {
  method: OnlineOrderRequestedPaymentMethodV1;
  amountMinor: number;
}

export interface OnlineOrderModifierSelectionV1 {
  modifierId: string;
  quantity: number;
}

export interface OnlineOrderItemV1 {
  productId: string;
  quantity: number;
  addonProductIds: string[];
  modifierSelections: OnlineOrderModifierSelectionV1[];
  removedIngredientIds?: string[];
  comboBeverageProductId: string | null;
  note: string | null;
}

export interface OnlineOrderCustomerV1 {
  name: string;
  phone: string | null;
  address: string | null;
}

export interface OnlineOrderRewardIntentV1 {
  promotionId: string | null;
  loyaltyPointsToRedeem: number;
}

export interface OnlineOrderDeliveryLocationV1 {
  latitude: number;
  longitude: number;
}

export interface OnlineOrderRequestV1 {
  schemaVersion: 1;
  shopId: string;
  idempotencyKey: string;
  customer: OnlineOrderCustomerV1;
  fulfillmentPreference: OnlineOrderFulfillmentPreferenceV1;
  paymentPreference: OnlineOrderPaymentPreferenceV1;
  /** Optional only to recover receipts from clients predating exact requested payment. */
  quotedTotalMinor?: number;
  paymentAllocations?: OnlineOrderPaymentAllocationV1[];
  items: OnlineOrderItemV1[];
  orderNote: string | null;
  reward?: OnlineOrderRewardIntentV1;
  deliveryLocation?: OnlineOrderDeliveryLocationV1;
  deliveryAddressId?: string;
  deliveryAddressRevision?: number;
  deliveryQuote?: {
    zoneId: string;
    feeMinor: number;
    zoneVersion?: number;
    configurationVersion?: number;
  };
}

export interface OnlineOrderIntakeSuccessV1 {
  schemaVersion: 1;
  requestId: string;
  status: 'PENDING';
  /** Optional for compatibility during the public Menu/Edge rolling deployment. */
  orderNumber?: string;
  trackingToken?: string;
}

export type OnlineOrderTrackingStatus =
  | 'SUBMITTED'
  | 'PREPARING'
  | 'READY_FOR_PICKUP'
  | 'COLLECTED'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'RETURNED'
  | 'REJECTED'
  | 'CANCELLED';
export interface OnlineOrderTrackingV1 {
  schemaVersion: 1;
  orderNumber: string;
  status: OnlineOrderTrackingStatus;
  updatedAt: string;
  rejectionReason?: string | null;
  fulfillmentPreference?: OnlineOrderFulfillmentPreferenceV1;
}

const ROOT_KEYS = [
  'schemaVersion',
  'shopId',
  'idempotencyKey',
  'customer',
  'fulfillmentPreference',
  'paymentPreference',
  'items',
  'orderNote',
] as const;
const ROOT_OPTIONAL_KEYS = [
  'reward',
  'deliveryLocation',
  'deliveryAddressId',
  'deliveryAddressRevision',
  'deliveryQuote',
  'quotedTotalMinor',
  'paymentAllocations',
] as const;
const CUSTOMER_KEYS = ['name', 'phone', 'address'] as const;
const ITEM_KEYS = [
  'productId',
  'quantity',
  'addonProductIds',
  'modifierSelections',
  'comboBeverageProductId',
  'note',
] as const;
const MODIFIER_KEYS = ['modifierId', 'quantity'] as const;
const REWARD_KEYS = ['promotionId', 'loyaltyPointsToRedeem'] as const;
const DELIVERY_LOCATION_KEYS = ['latitude', 'longitude'] as const;
const SUCCESS_KEYS = ['schemaVersion', 'requestId', 'status'] as const;
const TRACKING_KEYS = ['orderNumber', 'trackingToken'] as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(message: string): never {
  throw new OnlineOrderIntakeContractError(message);
}

function asRecord(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function assertExactKeys(
  value: Record<string, unknown>,
  requiredKeys: readonly string[],
  path: string,
  optionalKeys: readonly string[] = [],
): void {
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  const unexpected = Object.keys(value).filter((key) => !allowed.has(key));
  if (unexpected.length > 0) {
    fail(`${path} contains unexpected field ${unexpected[0]}`);
  }

  for (const key of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      fail(`${path}.${key} is required`);
    }
  }
}

function asUuid(value: unknown, path: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    fail(`${path} must be a UUID`);
  }
  return value;
}

function asBoundedString(value: unknown, path: string, maxLength: number): string {
  if (typeof value !== 'string') {
    fail(`${path} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || value.length > maxLength) {
    fail(`${path} must contain 1-${maxLength} characters`);
  }
  return value;
}

function asNullableBoundedString(value: unknown, path: string, maxLength: number): string | null {
  if (value === null) return null;
  return asBoundedString(value, path, maxLength);
}

function asPositiveInteger(value: unknown, path: string, max: number): number {
  if (!Number.isInteger(value) || typeof value !== 'number' || value < 1 || value > max) {
    fail(`${path} must be an integer between 1 and ${max}`);
  }
  return value;
}

function asNonNegativeInteger(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail(`${path} must be a non-negative safe integer`);
  }
  return value;
}

export function parseOnlineOrderPaymentAllocationsV1(
  quotedTotalMinor: unknown,
  paymentAllocations: unknown,
  preference: OnlineOrderPaymentPreferenceV1,
): { quotedTotalMinor: number; paymentAllocations: OnlineOrderPaymentAllocationV1[] } {
  const total = asNonNegativeInteger(quotedTotalMinor, 'request.quotedTotalMinor');
  if (
    total === 0 ||
    !Array.isArray(paymentAllocations) ||
    paymentAllocations.length < 1 ||
    paymentAllocations.length > 2
  )
    fail('request.paymentAllocations must contain one or two positive allocations');
  const allocations = paymentAllocations.map((value, i): OnlineOrderPaymentAllocationV1 => {
    const path = `request.paymentAllocations[${i}]`;
    const row = asRecord(value, path);
    assertExactKeys(row, ['method', 'amountMinor'], path);
    if (row.method !== 'CASH' && row.method !== 'INSTAPAY') fail(`${path}.method is unsupported`);
    const amountMinor = asNonNegativeInteger(row.amountMinor, `${path}.amountMinor`);
    if (amountMinor === 0) fail(`${path}.amountMinor must be positive`);
    return { method: row.method, amountMinor };
  });
  const expectedMethods = preference === 'MIXED' ? ['CASH', 'INSTAPAY'] : [preference];
  if (
    allocations.length !== expectedMethods.length ||
    new Set(allocations.map((entry) => entry.method)).size !== expectedMethods.length ||
    !expectedMethods.every((method) => allocations.some((entry) => entry.method === method))
  )
    fail('request.paymentAllocations do not match payment preference');
  if (allocations.reduce((sum, entry) => sum + BigInt(entry.amountMinor), 0n) !== BigInt(total))
    fail('request.paymentAllocations must sum to the quoted total');
  return {
    quotedTotalMinor: total,
    paymentAllocations: allocations.sort((a, b) => a.method.localeCompare(b.method)),
  };
}

function parseModifierSelection(value: unknown, path: string): OnlineOrderModifierSelectionV1 {
  const record = asRecord(value, path);
  assertExactKeys(record, MODIFIER_KEYS, path);
  return {
    modifierId: asUuid(record.modifierId, `${path}.modifierId`),
    quantity: asPositiveInteger(record.quantity, `${path}.quantity`, 100),
  };
}

function parseItem(value: unknown, path: string): OnlineOrderItemV1 {
  const record = asRecord(value, path);
  assertExactKeys(record, ITEM_KEYS, path, ['removedIngredientIds']);
  let removedIngredientIds: string[] = [];
  if (record.removedIngredientIds !== undefined) {
    if (!Array.isArray(record.removedIngredientIds) || record.removedIngredientIds.length > 12)
      fail(`${path}.removedIngredientIds invalid`);
    removedIngredientIds = record.removedIngredientIds
      .map((id, i) => asUuid(id, `${path}.removedIngredientIds[${i}]`).toLowerCase())
      .sort();
    if (new Set(removedIngredientIds).size !== removedIngredientIds.length)
      fail(`${path}.removedIngredientIds duplicate`);
  }

  if (!Array.isArray(record.addonProductIds) || record.addonProductIds.length > 20) {
    fail(`${path}.addonProductIds must contain at most 20 entries`);
  }
  const addonProductIds = record.addonProductIds.map((entry, index) =>
    asUuid(entry, `${path}.addonProductIds[${index}]`),
  );
  if (new Set(addonProductIds).size !== addonProductIds.length) {
    fail(`${path}.addonProductIds must not contain duplicates`);
  }

  if (!Array.isArray(record.modifierSelections) || record.modifierSelections.length > 20) {
    fail(`${path}.modifierSelections must contain at most 20 entries`);
  }
  const modifierSelections = record.modifierSelections.map((entry, index) =>
    parseModifierSelection(entry, `${path}.modifierSelections[${index}]`),
  );
  const modifierIds = modifierSelections.map((selection) => selection.modifierId);
  if (new Set(modifierIds).size !== modifierIds.length) {
    fail(`${path}.modifierSelections must not contain duplicate modifier IDs`);
  }

  return {
    productId: asUuid(record.productId, `${path}.productId`),
    quantity: asPositiveInteger(record.quantity, `${path}.quantity`, 100),
    addonProductIds,
    modifierSelections,
    ...(removedIngredientIds.length ? { removedIngredientIds } : {}),
    comboBeverageProductId:
      record.comboBeverageProductId === null
        ? null
        : asUuid(record.comboBeverageProductId, `${path}.comboBeverageProductId`),
    note: asNullableBoundedString(record.note, `${path}.note`, 500),
  };
}

function asCoordinate(value: unknown, path: string, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    fail(`${path} must be a finite number between ${minimum} and ${maximum}`);
  }
  return value;
}

function parseDeliveryLocation(value: unknown): OnlineOrderDeliveryLocationV1 {
  const record = asRecord(value, 'request.deliveryLocation');
  assertExactKeys(record, DELIVERY_LOCATION_KEYS, 'request.deliveryLocation');
  return {
    latitude: asCoordinate(record.latitude, 'request.deliveryLocation.latitude', -90, 90),
    longitude: asCoordinate(record.longitude, 'request.deliveryLocation.longitude', -180, 180),
  };
}

function parseRewardIntent(value: unknown): OnlineOrderRewardIntentV1 {
  const record = asRecord(value, 'request.reward');
  assertExactKeys(record, REWARD_KEYS, 'request.reward');
  return {
    promotionId:
      record.promotionId === null ? null : asUuid(record.promotionId, 'request.reward.promotionId'),
    loyaltyPointsToRedeem: asNonNegativeInteger(
      record.loyaltyPointsToRedeem,
      'request.reward.loyaltyPointsToRedeem',
    ),
  };
}

export function parseOnlineOrderRequestV1(value: unknown): OnlineOrderRequestV1 {
  const record = asRecord(value, 'request');
  assertExactKeys(record, ROOT_KEYS, 'request', ROOT_OPTIONAL_KEYS);

  if (record.schemaVersion !== 1) {
    fail('request.schemaVersion must equal 1');
  }

  const customerRecord = asRecord(record.customer, 'request.customer');
  assertExactKeys(customerRecord, CUSTOMER_KEYS, 'request.customer');

  if (record.fulfillmentPreference !== 'DELIVERY' && record.fulfillmentPreference !== 'PICKUP') {
    fail('request.fulfillmentPreference is unsupported');
  }
  const fulfillmentPreference = record.fulfillmentPreference;

  if (
    record.paymentPreference !== 'CASH' &&
    record.paymentPreference !== 'INSTAPAY' &&
    record.paymentPreference !== 'MIXED'
  ) {
    fail('request.paymentPreference is unsupported');
  }
  const paymentPreference = record.paymentPreference;
  const hasAllocation =
    record.quotedTotalMinor !== undefined || record.paymentAllocations !== undefined;
  const allocation = hasAllocation
    ? parseOnlineOrderPaymentAllocationsV1(
        record.quotedTotalMinor,
        record.paymentAllocations,
        paymentPreference,
      )
    : {};

  if (!Array.isArray(record.items) || record.items.length < 1 || record.items.length > 50) {
    fail('request.items must contain 1-50 entries');
  }

  const phone = asNullableBoundedString(customerRecord.phone, 'request.customer.phone', 50);
  const address = asNullableBoundedString(customerRecord.address, 'request.customer.address', 500);
  if (fulfillmentPreference === 'DELIVERY' && phone === null) {
    fail('request.customer.phone is required for delivery');
  }
  const hasSaved =
    record.deliveryAddressId !== undefined ||
    record.deliveryAddressRevision !== undefined ||
    record.deliveryQuote !== undefined;
  let saved: Pick<
    OnlineOrderRequestV1,
    'deliveryAddressId' | 'deliveryAddressRevision' | 'deliveryQuote'
  > = {};
  if (hasSaved) {
    if (
      fulfillmentPreference !== 'DELIVERY' ||
      address !== null ||
      record.deliveryLocation !== undefined ||
      !hasAllocation
    )
      fail('invalid saved delivery checkout');
    const revision = asNonNegativeInteger(
      record.deliveryAddressRevision,
      'request.deliveryAddressRevision',
    );
    if (revision < 1) fail('invalid saved address revision');
    const quote = asRecord(record.deliveryQuote, 'request.deliveryQuote');
    assertExactKeys(quote, ['zoneId', 'feeMinor'], 'request.deliveryQuote', [
      'zoneVersion',
      'configurationVersion',
    ]);
    const versions = parseDeliveryQuoteVersions(quote, 'request.deliveryQuote');
    saved = {
      deliveryAddressId: asUuid(record.deliveryAddressId, 'request.deliveryAddressId'),
      deliveryAddressRevision: revision,
      deliveryQuote: {
        zoneId: asUuid(quote.zoneId, 'request.deliveryQuote.zoneId'),
        feeMinor: asNonNegativeInteger(quote.feeMinor, 'request.deliveryQuote.feeMinor'),
        ...versions,
      },
    };
  }
  if (fulfillmentPreference === 'DELIVERY' && address === null && !hasSaved) {
    fail('request.customer.address is required for delivery');
  }

  return {
    schemaVersion: 1,
    shopId: asUuid(record.shopId, 'request.shopId'),
    idempotencyKey: asUuid(record.idempotencyKey, 'request.idempotencyKey'),
    customer: {
      name: asBoundedString(customerRecord.name, 'request.customer.name', 200),
      phone,
      address,
    },
    fulfillmentPreference,
    paymentPreference,
    ...allocation,
    ...saved,
    items: record.items.map((entry, index) => parseItem(entry, `request.items[${index}]`)),
    orderNote: asNullableBoundedString(record.orderNote, 'request.orderNote', 1000),
    ...(record.reward === undefined ? {} : { reward: parseRewardIntent(record.reward) }),
    ...(record.deliveryLocation === undefined
      ? {}
      : { deliveryLocation: parseDeliveryLocation(record.deliveryLocation) }),
  };
}

export function parseOnlineOrderIntakeSuccessV1(value: unknown): OnlineOrderIntakeSuccessV1 {
  const record = asRecord(value, 'response');
  assertExactKeys(record, SUCCESS_KEYS, 'response', TRACKING_KEYS);

  if (record.schemaVersion !== 1) {
    fail('response.schemaVersion must equal 1');
  }
  if (record.status !== 'PENDING') {
    fail('response.status must equal PENDING');
  }

  const hasProof = record.orderNumber !== undefined || record.trackingToken !== undefined;
  if (
    hasProof &&
    (!isOnlineOrderNumber(record.orderNumber) || !isOnlineOrderTrackingToken(record.trackingToken))
  )
    fail('response tracking proof is invalid');
  return {
    schemaVersion: 1,
    requestId: asUuid(record.requestId, 'response.requestId'),
    status: 'PENDING',
    ...(hasProof
      ? { orderNumber: record.orderNumber as string, trackingToken: record.trackingToken as string }
      : {}),
  };
}

export function isOnlineOrderNumber(value: unknown): value is string {
  return typeof value === 'string' && /^ON-[1-9][0-9]{0,18}$/.test(value);
}
export function isOnlineOrderTrackingToken(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}
export function parseOnlineOrderPublicRejectionReason(
  value: unknown,
  status: OnlineOrderTrackingStatus,
): string | null {
  if (value === undefined || value === null) return null;
  if (
    status !== 'REJECTED' ||
    typeof value !== 'string' ||
    value.length > 240 ||
    value.trim().length === 0 ||
    /[<>]/.test(value) ||
    Array.from(value).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    fail('tracking rejection reason is invalid');
  return value.trim();
}

export function parseOnlineOrderTrackingV1(value: unknown): OnlineOrderTrackingV1 {
  const record = asRecord(value, 'tracking response');
  assertExactKeys(
    record,
    ['schemaVersion', 'orderNumber', 'status', 'updatedAt'],
    'tracking response',
    ['rejectionReason', 'fulfillmentPreference'],
  );
  const statuses: readonly string[] = [
    'SUBMITTED',
    'PREPARING',
    'READY_FOR_PICKUP',
    'COLLECTED',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'RETURNED',
    'REJECTED',
    'CANCELLED',
  ];
  if (
    record.schemaVersion !== 1 ||
    !isOnlineOrderNumber(record.orderNumber) ||
    typeof record.status !== 'string' ||
    !statuses.includes(record.status) ||
    typeof record.updatedAt !== 'string' ||
    !Number.isFinite(Date.parse(record.updatedAt))
  )
    fail('tracking response is invalid');
  const fulfillment = record.fulfillmentPreference;
  if (fulfillment !== undefined && fulfillment !== 'PICKUP' && fulfillment !== 'DELIVERY')
    fail('tracking fulfillment preference is invalid');
  if (fulfillment === 'DELIVERY' && ['READY_FOR_PICKUP', 'COLLECTED'].includes(record.status))
    fail('tracking status does not match delivery');
  if (
    fulfillment !== 'DELIVERY' &&
    ['OUT_FOR_DELIVERY', 'DELIVERED', 'RETURNED'].includes(record.status)
  )
    fail('tracking status does not match pickup');
  return {
    schemaVersion: 1,
    orderNumber: record.orderNumber,
    status: record.status as OnlineOrderTrackingStatus,
    updatedAt: record.updatedAt,
    ...(fulfillment === undefined ? {} : { fulfillmentPreference: fulfillment }),
    ...(record.rejectionReason === undefined
      ? {}
      : {
          rejectionReason: parseOnlineOrderPublicRejectionReason(
            record.rejectionReason,
            record.status as OnlineOrderTrackingStatus,
          ),
        }),
  };
}

export interface OnlineDeliveryQuoteRequestV1 {
  action: 'QUOTE_DELIVERY';
  schemaVersion: 1;
  shopId: string;
  deliveryAddressId: string;
  deliveryAddressRevision: number;
  items: OnlineOrderItemV1[];
}
function parseDeliveryQuoteVersions(
  record: Record<string, unknown>,
  path: string,
): { zoneVersion?: number; configurationVersion?: number } {
  if (record.zoneVersion === undefined && record.configurationVersion === undefined) return {};
  const zoneVersion = asNonNegativeInteger(record.zoneVersion, `${path}.zoneVersion`);
  const configurationVersion = asNonNegativeInteger(
    record.configurationVersion,
    `${path}.configurationVersion`,
  );
  if (zoneVersion < 1 || configurationVersion < 1) fail('invalid delivery quote version');
  return { zoneVersion, configurationVersion };
}
export interface OnlineDeliveryQuoteV1 {
  zoneVersion?: number;
  configurationVersion?: number;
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
}
export function parseOnlineDeliveryQuoteRequestV1(value: unknown): OnlineDeliveryQuoteRequestV1 {
  const record = asRecord(value, 'quote');
  assertExactKeys(
    record,
    ['action', 'schemaVersion', 'shopId', 'deliveryAddressId', 'deliveryAddressRevision', 'items'],
    'quote',
  );
  if (record.action !== 'QUOTE_DELIVERY' || record.schemaVersion !== 1)
    fail('invalid quote action');
  const revision = asNonNegativeInteger(
    record.deliveryAddressRevision,
    'quote.deliveryAddressRevision',
  );
  if (revision < 1) fail('invalid address revision');
  if (!Array.isArray(record.items) || record.items.length < 1 || record.items.length > 50)
    fail('invalid quote items');
  return {
    action: 'QUOTE_DELIVERY',
    schemaVersion: 1,
    shopId: asUuid(record.shopId, 'quote.shopId'),
    deliveryAddressId: asUuid(record.deliveryAddressId, 'quote.deliveryAddressId'),
    deliveryAddressRevision: revision,
    items: record.items.map((entry, index) => parseItem(entry, `quote.items[${index}]`)),
  };
}

export function parseOnlineDeliveryQuoteV1(value: unknown): OnlineDeliveryQuoteV1 {
  const r = asRecord(value, 'quoteResponse');
  assertExactKeys(
    r,
    [
      'schemaVersion',
      'deliveryAddressId',
      'deliveryAddressRevision',
      'zoneId',
      'zoneName',
      'feeMinor',
      'itemsSubtotalMinor',
      'serviceChargeMinor',
      'taxMinor',
      'totalMinor',
      'allowedPaymentPreferences',
    ],
    'quoteResponse',
    ['zoneVersion', 'configurationVersion'],
  );
  if (r.schemaVersion !== 1) fail('invalid quote response version');
  const deliveryAddressRevision = asNonNegativeInteger(
    r.deliveryAddressRevision,
    'quoteResponse.deliveryAddressRevision',
  );
  if (deliveryAddressRevision < 1) fail('invalid address revision');
  const feeMinor = asNonNegativeInteger(r.feeMinor, 'quoteResponse.feeMinor');
  const itemsSubtotalMinor = asNonNegativeInteger(
    r.itemsSubtotalMinor,
    'quoteResponse.itemsSubtotalMinor',
  );
  const serviceChargeMinor = asNonNegativeInteger(
    r.serviceChargeMinor,
    'quoteResponse.serviceChargeMinor',
  );
  const taxMinor = asNonNegativeInteger(r.taxMinor, 'quoteResponse.taxMinor');
  const totalMinor = asNonNegativeInteger(r.totalMinor, 'quoteResponse.totalMinor');
  const sum = feeMinor + itemsSubtotalMinor + serviceChargeMinor + taxMinor;
  if (!Number.isSafeInteger(sum) || totalMinor !== sum || totalMinor < 1)
    fail('invalid quote total');
  const prefs = r.allowedPaymentPreferences;
  if (
    !Array.isArray(prefs) ||
    prefs.length < 1 ||
    prefs.length > 3 ||
    new Set(prefs).size !== prefs.length ||
    prefs.some((p) => p !== 'CASH' && p !== 'INSTAPAY' && p !== 'MIXED') ||
    (prefs.includes('MIXED') && (!prefs.includes('CASH') || !prefs.includes('INSTAPAY')))
  )
    fail('invalid quote payment preferences');
  return {
    schemaVersion: 1,
    deliveryAddressId: asUuid(r.deliveryAddressId, 'quoteResponse.deliveryAddressId'),
    deliveryAddressRevision,
    zoneId: asUuid(r.zoneId, 'quoteResponse.zoneId'),
    zoneName: asBoundedString(r.zoneName, 'quoteResponse.zoneName', 160),
    ...parseDeliveryQuoteVersions(r, 'quoteResponse'),
    feeMinor,
    itemsSubtotalMinor,
    serviceChargeMinor,
    taxMinor,
    totalMinor,
    allowedPaymentPreferences: prefs as OnlineOrderPaymentPreferenceV1[],
  };
}
