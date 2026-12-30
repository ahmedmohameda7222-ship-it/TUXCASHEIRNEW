import {
  addMoney,
  calculateCheckoutPricing,
  moneyMinor,
  parseEntityId,
  parseStoredCatalogId,
  preparePaymentParts,
  resolveEffectiveCheckoutPolicy,
  type DeliveryZoneId,
  type DraftLineId,
  type EntityId,
  type MoneyMinor,
  type ModifierId,
  type OrderDraft,
  type OrderId,
  type OrderTypeId,
  type PaymentDraft,
  parseRequestedOnlinePaymentIntent,
  requestedOnlinePaymentMethods,
  type ProductId,
  type IngredientRemoval,
  parseIngredientRemovals,
  resolveIngredientRemovals,
  sameIngredientRemovals,
  assertIngredientRemovalRecipeMapping,
} from '@tux/domain';
import type { CachedOnlineOrderRequest } from '@tux/persistence';
import { onlineOrderMutationLock } from './onlineOrderMutationLock';
import type {
  OperationsOrdersService,
  OrdersRuntime,
  OrdersWorkspace,
  OrderPlacementResult,
  OrdersWorkspaceResult,
} from './orders';

export interface OnlineOrderAcceptanceConfirmation {
  readonly orderTypeId: OrderTypeId;
  readonly deliveryZoneId: DeliveryZoneId | null;
  readonly finalDeliveryFeeMinor: MoneyMinor | null;
  readonly payment: PaymentDraft;
}

export interface OnlineOrderAcceptanceDraftInput {
  readonly request: CachedOnlineOrderRequest;
  readonly workspace: OrdersWorkspace;
  readonly confirmation: OnlineOrderAcceptanceConfirmation;
  readonly runtime: OrdersRuntime;
}

type AcceptanceOrdersAuthority = Pick<OperationsOrdersService, 'loadWorkspace' | 'placeOrder'>;

interface TrustedModifier {
  readonly modifierId: ModifierId;
  readonly label: string;
  readonly unitPriceMinor: MoneyMinor;
  readonly quantity: number;
}

interface TrustedComboBeverage {
  readonly productId: ProductId;
  readonly label: string;
}

interface TrustedItem {
  readonly productId: ProductId;
  readonly productName: string;
  readonly unitPriceMinor: MoneyMinor;
  readonly quantity: number;
  readonly modifiers: readonly TrustedModifier[];
  readonly comboBeverage: TrustedComboBeverage | null;
  readonly note: string | null;
  readonly removedIngredients?: readonly IngredientRemoval[];
}

function fail(message: string): never {
  throw new Error(message);
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return fail(`${label} is invalid.`);
  }
  return value as Record<string, unknown>;
}

function stringValue(value: unknown, label: string, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && value.trim().length === 0)) {
    return fail(`${label} is invalid.`);
  }
  return value;
}

function nullableString(value: unknown, label: string): string | null {
  if (value === null) return null;
  return stringValue(value, label, true);
}

function positiveInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    return fail(`${label} is invalid.`);
  }
  return value;
}

function trustedMoney(value: unknown, label: string): MoneyMinor {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    return fail(`${label} is invalid.`);
  }
  return moneyMinor(value);
}

function entityId<Id extends EntityId>(value: unknown, label: string): Id {
  try {
    return parseEntityId<Id>(stringValue(value, label));
  } catch {
    return fail(`${label} is invalid.`);
  }
}

function storedModifierId(value: unknown, label: string): ModifierId {
  try {
    return parseStoredCatalogId<ModifierId>(stringValue(value, label));
  } catch {
    return fail(`${label} is invalid.`);
  }
}

function parseTrustedModifier(value: unknown, label: string): TrustedModifier {
  const source = record(value, label);
  return {
    modifierId: storedModifierId(source.modifierId, `${label} modifier`),
    label: stringValue(source.label, `${label} label`),
    unitPriceMinor: trustedMoney(source.unitPriceMinor, `${label} price`),
    quantity: positiveInteger(source.quantity, `${label} quantity`),
  };
}

function parseTrustedComboBeverage(value: unknown, label: string): TrustedComboBeverage | null {
  if (value === null) return null;
  const source = record(value, label);
  return {
    productId: entityId<ProductId>(source.productId, `${label} product`),
    label: stringValue(source.label, `${label} label`),
  };
}

function parseTrustedItem(value: unknown, index: number): TrustedItem {
  const label = `Trusted online item ${index + 1}`;
  const source = record(value, label);
  if (!Array.isArray(source.modifiers)) fail(`${label} modifiers are invalid.`);
  const modifiers = source.modifiers.map((modifier, modifierIndex) =>
    parseTrustedModifier(modifier, `${label} modifier ${modifierIndex + 1}`),
  );
  if (new Set(modifiers.map((modifier) => modifier.modifierId)).size !== modifiers.length) {
    fail(`${label} contains duplicate modifiers.`);
  }
  return {
    productId: entityId<ProductId>(source.productId, `${label} product`),
    productName: stringValue(source.productName, `${label} product name`),
    unitPriceMinor: trustedMoney(source.unitPriceMinor, `${label} product price`),
    quantity: positiveInteger(source.quantity, `${label} quantity`),
    modifiers,
    comboBeverage: parseTrustedComboBeverage(source.comboBeverage, `${label} combo beverage`),
    note: nullableString(source.note, `${label} note`),
    ...(source.removedIngredients === undefined
      ? {}
      : { removedIngredients: parseIngredientRemovals(source.removedIngredients) }),
  };
}

function assertLiveClaim(
  request: CachedOnlineOrderRequest,
  workspace: OrdersWorkspace,
  now: ReturnType<OrdersRuntime['now']>,
): asserts request is CachedOnlineOrderRequest & {
  readonly status: 'PROCESSING';
  readonly processingOrderId: string;
  readonly processingStartedAt: NonNullable<CachedOnlineOrderRequest['processingStartedAt']>;
  readonly processingExpiresAt: NonNullable<CachedOnlineOrderRequest['processingExpiresAt']>;
} {
  if (request.shopId !== workspace.shopId) {
    fail('Online-order shop authority does not match the active Operations shop.');
  }
  if (
    request.status !== 'PROCESSING' ||
    request.processingOrderId === null ||
    request.processingStartedAt === null ||
    request.processingExpiresAt === null
  ) {
    fail('A live PROCESSING online-order claim is required before acceptance.');
  }
  if (request.processingExpiresAt <= now) {
    fail('The online-order PROCESSING claim has expired and must be reclaimed.');
  }
}

function assertReservationAcceptanceOwnership(request: CachedOnlineOrderRequest): void {
  if (
    request.processingDeviceId === undefined ||
    request.processingDeviceId === null ||
    request.reservationOriginDeviceId === undefined ||
    request.reservationOriginDeviceId === null
  ) {
    fail('Online-order reservation ownership authority is unavailable; reclaim before acceptance.');
  }
  if (request.processingDeviceId !== request.reservationOriginDeviceId) {
    fail(
      'Online-order takeover claimant cannot accept a reservation owned by another origin device.',
    );
  }
}

function currentProductAvailable(productId: ProductId, workspace: OrdersWorkspace) {
  const product = workspace.configuration.products.find(
    (candidate) => candidate.id === productId && candidate.shopId === workspace.shopId,
  );
  if (product === undefined || !product.active || product.soldOut) return undefined;
  const category = workspace.configuration.categories.find(
    (candidate) =>
      candidate.id === product.categoryId &&
      candidate.shopId === workspace.shopId &&
      candidate.active,
  );
  return category === undefined ? undefined : product;
}

function assertCurrentCatalogItem(
  item: TrustedItem,
  workspace: OrdersWorkspace,
): { readonly subtotalMinor: MoneyMinor } {
  const product = currentProductAvailable(item.productId, workspace);
  if (product === undefined) {
    fail('The online-order product or its category is unavailable in the current catalog.');
  }
  if (product.priceMinor <= 0) {
    fail('The online-order base product price is unavailable in the current catalog.');
  }
  if (product.priceMinor !== item.unitPriceMinor) {
    fail('The online-order product price is stale against the current catalog.');
  }

  if (item.removedIngredients?.length) {
    const definitions = product.removableIngredients ?? [];
    assertIngredientRemovalRecipeMapping(
      definitions,
      workspace.configuration.recipeLines
        .filter((line) => line.productId === product.id)
        .map((line) => line.inventoryItemId),
    );
    const current = resolveIngredientRemovals(
      definitions,
      item.removedIngredients.map((entry) => entry.id),
    );
    if (!sameIngredientRemovals(current, item.removedIngredients))
      fail('The online-order ingredient choices are stale.');
  }
  let modifiersUnitMinor = moneyMinor(0);
  for (const modifierSnapshot of item.modifiers) {
    const modifier = workspace.configuration.modifiers.find(
      (candidate) =>
        candidate.id === modifierSnapshot.modifierId && candidate.shopId === workspace.shopId,
    );
    const link = workspace.configuration.productModifierLinks.find(
      (candidate) =>
        candidate.productId === item.productId &&
        candidate.modifierId === modifierSnapshot.modifierId &&
        candidate.shopId === workspace.shopId,
    );
    if (modifier === undefined || !modifier.active || link === undefined) {
      fail('The online-order modifier is unavailable or no longer linked in the current catalog.');
    }
    if (
      modifier.standaloneProductId !== null &&
      currentProductAvailable(modifier.standaloneProductId, workspace) === undefined
    ) {
      fail('The online-order standalone add-on product is unavailable in the current catalog.');
    }
    if (link.maxQuantity !== null && modifierSnapshot.quantity > link.maxQuantity) {
      fail('The online-order modifier quantity is no longer allowed by the current catalog.');
    }
    if (modifier.priceMinor !== modifierSnapshot.unitPriceMinor) {
      fail('The online-order modifier price is stale against the current catalog.');
    }
    modifiersUnitMinor = addMoney(
      modifiersUnitMinor,
      moneyMinor(modifierSnapshot.unitPriceMinor * modifierSnapshot.quantity),
    );
  }

  if (item.comboBeverage !== null) {
    if (!product.isCombo) {
      fail('The online-order combo selection is no longer valid in the current catalog.');
    }
    const beverage = currentProductAvailable(item.comboBeverage.productId, workspace);
    const option = workspace.configuration.comboBeverageOptions.find(
      (candidate) =>
        candidate.comboProductId === item.productId &&
        candidate.beverageProductId === item.comboBeverage!.productId &&
        candidate.shopId === workspace.shopId,
    );
    if (beverage === undefined || option === undefined) {
      fail('The online-order combo beverage is unavailable in the current catalog.');
    }
  } else if (
    product.isCombo &&
    workspace.configuration.comboBeverageOptions.some(
      (candidate) => candidate.comboProductId === item.productId,
    )
  ) {
    fail('The online-order combo beverage authority is missing.');
  }

  const unitMinor = addMoney(item.unitPriceMinor, modifiersUnitMinor);
  const lineMinor = unitMinor * item.quantity;
  if (!Number.isSafeInteger(lineMinor)) fail('The online-order line subtotal overflowed.');
  return { subtotalMinor: moneyMinor(lineMinor) };
}

function assertPaymentAuthority(
  payment: PaymentDraft,
  workspace: OrdersWorkspace,
  totalMinor: MoneyMinor,
  deliveryZoneId: DeliveryZoneId | null,
): void {
  if (payment.mode === 'NONE') fail('Worker-confirmed payment authority is required.');

  if (payment.mode === 'SINGLE') {
    const method = workspace.configuration.paymentMethods.find(
      (candidate) => candidate.id === payment.methodId && candidate.active,
    );
    if (method === undefined) fail('The worker-confirmed payment method is unavailable.');
    if (method.logicType === 'CASH' && payment.cashReceivedMinor === null) {
      fail('Worker-confirmed Cash Received is required for an online order.');
    }
  } else {
    const selected = workspace.configuration.paymentMethods.filter(
      (candidate) =>
        candidate.active &&
        (candidate.id === payment.methodAId || candidate.id === payment.methodBId),
    );
    if (selected.some((method) => method.logicType === 'CASH')) {
      fail('Split online-order cash payment requires explicit Cash Received authority.');
    }
  }

  preparePaymentParts(payment, workspace.configuration.paymentMethods, totalMinor, {
    channel: 'ONLINE',
    deliveryZoneId,
    paymentMethodZoneRules: workspace.configuration.settings?.paymentMethodZoneRules,
  });
}

export function prepareOnlineOrderAcceptanceDraft(
  input: OnlineOrderAcceptanceDraftInput,
): OrderDraft {
  const { request, workspace, confirmation, runtime } = input;
  assertLiveClaim(request, workspace, runtime.now());

  const orderType = workspace.configuration.orderTypes.find(
    (candidate) =>
      candidate.id === confirmation.orderTypeId &&
      candidate.shopId === workspace.shopId &&
      candidate.active,
  );
  if (orderType === undefined) fail('The worker-confirmed fulfillment type is unavailable.');
  if (request.fulfillmentPreference === 'DELIVERY' && orderType.behavior !== 'DELIVERY') {
    fail('Delivery fulfillment must be explicitly confirmed as Delivery.');
  }
  if (request.fulfillmentPreference === 'PICKUP' && orderType.behavior !== 'TAKE_AWAY') {
    fail('Pickup fulfillment must be explicitly confirmed as Take Away.');
  }

  const trustedItems = request.trustedItems.map(parseTrustedItem);
  let reconstructedSubtotalMinor = moneyMinor(0);
  const lines = trustedItems.map((item, index) => {
    const current = assertCurrentCatalogItem(item, workspace);
    reconstructedSubtotalMinor = addMoney(reconstructedSubtotalMinor, current.subtotalMinor);
    return {
      id: entityId<DraftLineId>(runtime.createUuid(), `Online-order line ${index + 1} id`),
      productId: item.productId,
      productName: item.productName,
      unitPriceMinor: item.unitPriceMinor,
      quantity: item.quantity,
      modifiers: item.modifiers,
      comboBeverages:
        item.comboBeverage === null
          ? []
          : Array.from({ length: item.quantity }, () => item.comboBeverage!),
      itemNote: item.note,
      ...(item.removedIngredients?.length ? { removedIngredients: item.removedIngredients } : {}),
      addedSequence: index + 1,
    };
  });
  if (reconstructedSubtotalMinor !== request.itemsSubtotalMinor) {
    fail('The online-order trusted subtotal does not match current canonical item prices.');
  }

  const checkoutPolicy = resolveEffectiveCheckoutPolicy(workspace.configuration);
  let delivery: OrderDraft['delivery'];
  let deliveryFeeMinor = moneyMinor(0);
  if (request.fulfillmentPreference === 'DELIVERY') {
    if (
      request.normalizedPhone === null ||
      request.normalizedPhone.trim().length === 0 ||
      request.deliveryAddress === null ||
      request.deliveryAddress.trim().length === 0 ||
      request.deliveryZoneId === null ||
      request.deliveryZoneName === null ||
      request.deliveryZoneName.trim().length === 0 ||
      request.deliveryFeeMinor === null ||
      request.deliveryMinimumOrderMinor === null ||
      confirmation.deliveryZoneId === null ||
      confirmation.finalDeliveryFeeMinor === null
    ) {
      fail('Canonical delivery authority and worker confirmation are required.');
    }
    if (
      (!request.deliveryFallbackUsed && request.requestedShopId !== request.shopId) ||
      (request.deliveryFallbackUsed && request.requestedShopId === request.shopId)
    ) {
      fail('The canonical delivery fallback authority is invalid.');
    }

    const canonicalDeliveryFeeMinor = moneyMinor(request.deliveryFeeMinor);
    if (
      confirmation.deliveryZoneId !== request.deliveryZoneId ||
      confirmation.finalDeliveryFeeMinor !== canonicalDeliveryFeeMinor
    ) {
      fail('Worker-confirmed delivery authority does not match the canonical delivery route.');
    }
    if (reconstructedSubtotalMinor < request.deliveryMinimumOrderMinor) {
      fail('The online order does not meet the canonical delivery minimum order amount.');
    }

    // Modern pending requests carry immutable customer-selected tender and
    // canonical route authority. A later Admin zone edit only affects NEW
    // requests. Legacy requests still require live-zone confirmation.
    if (request.requestedTotalMinor === undefined) {
      const zone = workspace.configuration.deliveryZones.find(
        (candidate) =>
          candidate.id === request.deliveryZoneId &&
          candidate.shopId === workspace.shopId &&
          candidate.active,
      );
      if (zone === undefined) fail('The canonical delivery zone is unavailable.');
      if (zone.feeMinor !== canonicalDeliveryFeeMinor) {
        fail('The canonical delivery route is stale against the current delivery configuration.');
      }
    }

    deliveryFeeMinor = canonicalDeliveryFeeMinor;
    delivery = {
      displayPhone: request.normalizedPhone,
      normalizedPhone: request.normalizedPhone,
      customerName: request.customerName.trim(),
      address: request.deliveryAddress.trim(),
      zoneId: request.deliveryZoneId,
      zoneLabel: request.deliveryZoneName,
      configuredFeeMinor: canonicalDeliveryFeeMinor,
      finalFeeMinor: canonicalDeliveryFeeMinor,
    };
  } else {
    if (confirmation.deliveryZoneId !== null || confirmation.finalDeliveryFeeMinor !== null) {
      fail('Pickup fulfillment cannot invent Delivery authority.');
    }
    delivery = {
      displayPhone: request.normalizedPhone ?? '',
      normalizedPhone: request.normalizedPhone ?? '',
      customerName: request.customerName.trim(),
      address: '',
      zoneId: null,
      zoneLabel: '',
      configuredFeeMinor: moneyMinor(0),
      finalFeeMinor: moneyMinor(0),
    };
  }

  const pricing = calculateCheckoutPricing({
    lines,
    discountMinor: moneyMinor(0),
    deliveryFeeMinor,
    policy: checkoutPolicy,
  });
  if (pricing.itemsSubtotalMinor < checkoutPolicy.minimumOrderMinor) {
    fail('The online order does not meet the published minimum order amount.');
  }
  const intent =
    request.requestedTotalMinor === undefined
      ? null
      : parseRequestedOnlinePaymentIntent({
          requestedTotalMinor: request.requestedTotalMinor,
          paymentPreference: request.paymentPreference,
          paymentAllocations: request.paymentAllocations,
        });
  if (intent !== null) {
    if (request.normalizedPhone === null)
      fail('Pending online payment requires valid customer contact authority.');
    requestedOnlinePaymentMethods(
      intent,
      workspace.configuration.paymentMethods,
      pricing.totalMinor,
      {
        deliveryZoneId:
          request.fulfillmentPreference === 'DELIVERY' ? request.deliveryZoneId : null,
        paymentMethodZoneRules: workspace.configuration.settings?.paymentMethodZoneRules,
      },
    );
  } else
    assertPaymentAuthority(
      confirmation.payment,
      workspace,
      pricing.totalMinor,
      request.fulfillmentPreference === 'DELIVERY' ? request.deliveryZoneId : null,
    );

  return {
    shopId: workspace.shopId,
    businessDayId: workspace.businessDayId,
    draftScopeId: `online-order:${request.requestId}`,
    revision: 0,
    updatedAt: runtime.now(),
    checkoutIntentKey: request.requestId,
    orderTypeId: orderType.id,
    lines,
    orderNote: request.orderNote,
    discountMinor: moneyMinor(0),
    ...((request.promotionId ?? null) === null && (request.loyaltyPointsToRedeem ?? 0) === 0
      ? {}
      : {
          reward: {
            promotionId: request.promotionId ?? null,
            loyaltyPointsToRedeem: request.loyaltyPointsToRedeem ?? 0,
          },
        }),
    delivery,
    payment: intent === null ? confirmation.payment : { mode: 'NONE' },
  };
}

export class OperationsOnlineOrderAcceptanceService {
  readonly #orders: AcceptanceOrdersAuthority;
  readonly #runtime: OrdersRuntime;

  constructor(orders: AcceptanceOrdersAuthority, runtime: OrdersRuntime) {
    this.#orders = orders;
    this.#runtime = runtime;
  }

  async accept(
    request: CachedOnlineOrderRequest,
    confirmation: OnlineOrderAcceptanceConfirmation,
  ): Promise<OrderPlacementResult> {
    return onlineOrderMutationLock.run(request.requestId, async () => {
      if (
        request.status !== 'PROCESSING' ||
        request.processingOrderId === null ||
        request.processingStartedAt === null ||
        request.processingExpiresAt === null
      ) {
        fail('A live PROCESSING online-order claim is required before acceptance.');
      }
      if (request.processingExpiresAt <= this.#runtime.now()) {
        fail('The online-order PROCESSING claim has expired and must be reclaimed.');
      }

      const workspaceResult: OrdersWorkspaceResult = await this.#orders.loadWorkspace(
        `online-order:${request.requestId}`,
      );
      if (!workspaceResult.ok) return workspaceResult;

      const draft = prepareOnlineOrderAcceptanceDraft({
        request,
        workspace: workspaceResult.value,
        confirmation,
        runtime: this.#runtime,
      });
      assertReservationAcceptanceOwnership(request);
      const orderId = entityId<OrderId>(request.processingOrderId, 'Reserved processing order id');
      const intent =
        request.requestedTotalMinor === undefined
          ? undefined
          : parseRequestedOnlinePaymentIntent({
              requestedTotalMinor: request.requestedTotalMinor,
              paymentPreference: request.paymentPreference,
              paymentAllocations: request.paymentAllocations,
            });
      return this.#orders.placeOrder(draft, {
        source: 'ONLINE',
        ...(intent === undefined
          ? {}
          : {
              onlinePaymentIntent: intent,
              onlineCustomer: {
                name: request.customerName.trim(),
                normalizedPhone: request.normalizedPhone!,
              },
            }),
        orderId,
        ...(request.onlineOrderNumber === undefined
          ? {}
          : { onlineOrderNumber: request.onlineOrderNumber }),
      });
    });
  }
}
