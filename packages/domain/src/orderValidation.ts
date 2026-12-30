import { selectPosDeliveryZone, parseDeliveryLocation } from './posDeliveryLocation.ts';
import {
  assertIngredientRemovalRecipeMapping,
  resolveIngredientRemovals,
  sameIngredientRemovals,
  parseIngredientRemovals,
} from './ingredientRemovals.ts';
import { requestedOnlinePaymentMethods } from './onlinePaymentPlan.js';
import type { RequestedOnlinePaymentIntent } from './onlinePaymentIntent.js';
import {
  isCatalogProductOrderable,
  isCatalogModifierOrderable,
  type OperationsConfigurationSnapshot,
  type OrderType,
} from './catalog.js';
import {
  calculateCheckoutPricing,
  resolveEffectiveCheckoutPolicy,
  type CheckoutChannel,
  type CheckoutPricing,
  type EffectiveCheckoutPolicy,
} from './checkoutPolicy.js';
import { DomainInvariantError } from './errors.js';
import { ZERO_MONEY } from './money.js';
import type { OrderDraft } from './orderDraft.js';
import { preparePaymentParts } from './payment.js';
import { normalizeEgyptianPhone } from './phone.js';

export type OrderValidationPath =
  | 'businessDay'
  | 'operator'
  | 'cart'
  | `line:${string}`
  | 'orderType'
  | 'delivery.phone'
  | 'delivery.name'
  | 'delivery.zone'
  | 'delivery.address'
  | 'delivery.fee'
  | 'discount'
  | 'payment';

export interface OrderValidationIssue {
  readonly path: OrderValidationPath;
  readonly code: string;
  readonly message: string;
}

export interface ValidatedOrderDraft {
  readonly orderType: OrderType;
  readonly pricing: CheckoutPricing;
  readonly checkoutPolicy: EffectiveCheckoutPolicy;
  readonly normalizedDeliveryPhone: string | null;
}

export type OrderDraftValidationResult =
  | { readonly valid: true; readonly value: ValidatedOrderDraft; readonly issues: readonly [] }
  | { readonly valid: false; readonly issues: readonly OrderValidationIssue[] };

export function validateOrderDraft(
  draft: OrderDraft,
  configuration: OperationsConfigurationSnapshot,
  channel: CheckoutChannel = 'POS',
  pendingOnlineIntent?: RequestedOnlinePaymentIntent,
): OrderDraftValidationResult {
  const issues: OrderValidationIssue[] = [];

  if (draft.lines.length === 0) {
    issues.push({ path: 'cart', code: 'EMPTY_CART', message: 'Choose at least one item.' });
  }

  const orderType = configuration.orderTypes.find(
    (candidate) => candidate.id === draft.orderTypeId && candidate.active,
  );
  if (orderType === undefined) {
    issues.push({
      path: 'orderType',
      code: 'ORDER_TYPE_REQUIRED',
      message: 'Choose an available order type.',
    });
  }

  for (const line of draft.lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
      issues.push({
        path: `line:${line.id}`,
        code: 'INVALID_QUANTITY',
        message: `${line.productName} has an invalid quantity.`,
      });
      continue;
    }

    const product = configuration.products.find((candidate) => candidate.id === line.productId);
    if (
      product === undefined ||
      !product.active ||
      (channel === 'POS' && !isCatalogProductOrderable(configuration, product))
    ) {
      issues.push({
        path: `line:${line.id}`,
        code: 'PRODUCT_UNAVAILABLE',
        message: `${line.productName} is no longer available.`,
      });
      continue;
    }

    if (line.removedIngredients?.length) {
      try {
        const removals = parseIngredientRemovals(line.removedIngredients);
        const definitions = product.removableIngredients ?? [];
        assertIngredientRemovalRecipeMapping(
          definitions,
          configuration.recipeLines
            .filter((recipe) => recipe.productId === product.id)
            .map((recipe) => recipe.inventoryItemId),
        );
        if (
          !sameIngredientRemovals(
            resolveIngredientRemovals(
              definitions,
              removals.map((entry) => entry.id),
            ),
            removals,
          )
        )
          throw new Error('stale');
      } catch {
        issues.push({
          path: `line:${line.id}`,
          code: 'INGREDIENT_REMOVAL_UNAVAILABLE',
          message: `${line.productName}: ingredient choices changed. Review the item.`,
        });
      }
    }

    // POS drafts can survive a catalog revision, but an uncommitted local selection
    // must not acquire the new revision while carrying a forbidden extra. ONLINE
    // already-accepted orders instead retain their authoritative tender/catalog snapshot.
    if (channel === 'POS') {
      const selectedModifiers = new Set<string>();
      for (const selection of line.modifiers) {
        const link = configuration.productModifierLinks.find(
          (candidate) =>
            candidate.productId === line.productId && candidate.modifierId === selection.modifierId,
        );
        const modifier = configuration.modifiers.find(
          (candidate) =>
            candidate.id === selection.modifierId &&
            isCatalogModifierOrderable(configuration, candidate),
        );
        const invalidQuantity =
          !Number.isSafeInteger(selection.quantity) ||
          selection.quantity <= 0 ||
          selectedModifiers.has(selection.modifierId);
        selectedModifiers.add(selection.modifierId);
        if (!link || !modifier || invalidQuantity) {
          issues.push({
            path: `line:${line.id}`,
            code: 'MODIFIER_UNAVAILABLE',
            message: `${line.productName}: ${selection.label} is no longer available. Edit the item to review its extras.`,
          });
        } else if (link.maxQuantity !== null && selection.quantity > link.maxQuantity) {
          issues.push({
            path: `line:${line.id}`,
            code: 'MODIFIER_LIMIT_CHANGED',
            message: `${line.productName}: ${selection.label} is limited to ${link.maxQuantity} per item. Edit the item to review its extras.`,
          });
        }
      }
    }

    if (product.isCombo && line.comboBeverages.length !== line.quantity) {
      issues.push({
        path: `line:${line.id}`,
        code: 'COMBO_BEVERAGE_REQUIRED',
        message: `${line.productName} requires one included beverage for each combo.`,
      });
    }

    for (const beverage of line.comboBeverages) {
      const allowed = configuration.comboBeverageOptions.some(
        (option) =>
          option.comboProductId === product.id && option.beverageProductId === beverage.productId,
      );
      const beverageProduct = configuration.products.find(
        (candidate) => candidate.id === beverage.productId,
      );
      if (
        !allowed ||
        beverageProduct === undefined ||
        !beverageProduct.active ||
        beverageProduct.soldOut ||
        (channel === 'POS' && !isCatalogProductOrderable(configuration, beverageProduct))
      ) {
        issues.push({
          path: `line:${line.id}`,
          code: 'COMBO_BEVERAGE_UNAVAILABLE',
          message: `${line.productName} has an unavailable included beverage.`,
        });
      }
    }
  }

  let normalizedDeliveryPhone: string | null = null;
  const canonicalPendingDelivery =
    channel === 'ONLINE' && pendingOnlineIntent !== undefined && orderType?.behavior === 'DELIVERY';
  const activeDeliveryZone =
    orderType?.behavior === 'DELIVERY' && draft.delivery.zoneId !== null
      ? configuration.deliveryZones.find(
          (candidate) => candidate.id === draft.delivery.zoneId && candidate.active,
        )
      : undefined;
  const isCustomPos =
    channel === 'POS' &&
    activeDeliveryZone?.customFeeAllowed === true &&
    !activeDeliveryZone.boundary;
  if (orderType?.behavior === 'DELIVERY') {
    if (!canonicalPendingDelivery) {
      if (activeDeliveryZone?.customFeeAllowed && !isCustomPos) {
        issues.push({
          path: 'delivery.zone',
          code: 'DELIVERY_CUSTOM_POS_ONLY',
          message: 'Custom delivery is only available for POS orders.',
        });
      }
      if (draft.delivery.location) {
        try {
          const point = parseDeliveryLocation(draft.delivery.location);
          const matched = selectPosDeliveryZone(configuration.deliveryZones, point);
          if (matched ? matched.id !== draft.delivery.zoneId : !isCustomPos) {
            issues.push({
              path: 'delivery.zone',
              code: 'DELIVERY_OUTSIDE_ZONE',
              message: matched
                ? 'Choose the zone matching the confirmed location.'
                : 'Out of delivery area.',
            });
          }
        } catch {
          issues.push({
            path: 'delivery.zone',
            code: 'DELIVERY_LOCATION_INVALID',
            message: 'Confirm a valid delivery location.',
          });
        }
      } else if (isCustomPos) {
        issues.push({
          path: 'delivery.zone',
          code: 'DELIVERY_CUSTOM_LOCATION_REQUIRED',
          message: 'Confirm an outside-area location first.',
        });
      }
      if (
        isCustomPos &&
        (draft.delivery.finalFeeMinor <= 0 ||
          !Number.isSafeInteger(draft.delivery.finalFeeMinor) ||
          draft.delivery.finalFeeMinor > activeDeliveryZone!.feeMinor)
      ) {
        issues.push({
          path: 'delivery.fee',
          code: 'DELIVERY_CUSTOM_FEE_INVALID',
          message: 'Enter a positive custom fee within the permitted maximum.',
        });
      }
    }
    const normalized = normalizeEgyptianPhone(draft.delivery.displayPhone);
    if (!normalized.valid) {
      issues.push({
        path: 'delivery.phone',
        code: 'DELIVERY_PHONE_INVALID',
        message: 'Enter a valid Egyptian mobile number.',
      });
    } else {
      normalizedDeliveryPhone = normalized.normalizedPhone;
    }
    if (draft.delivery.customerName.trim().length === 0) {
      issues.push({
        path: 'delivery.name',
        code: 'DELIVERY_NAME_REQUIRED',
        message: 'Customer Name is required.',
      });
    }
    if (draft.delivery.zoneId === null) {
      issues.push({
        path: 'delivery.zone',
        code: 'DELIVERY_ZONE_REQUIRED',
        message: 'Delivery Zone is required.',
      });
    } else if (!canonicalPendingDelivery && activeDeliveryZone === undefined) {
      issues.push({
        path: 'delivery.zone',
        code: 'DELIVERY_ZONE_UNAVAILABLE',
        message: 'Choose an available delivery zone.',
      });
    } else if (
      !canonicalPendingDelivery &&
      activeDeliveryZone &&
      draft.delivery.configuredFeeMinor !== activeDeliveryZone.feeMinor
    ) {
      issues.push({
        path: 'delivery.fee',
        code: 'DELIVERY_ZONE_FEE_STALE',
        message: 'The delivery zone fee changed. Re-select the delivery zone.',
      });
    }
    if (
      canonicalPendingDelivery &&
      (!draft.delivery.zoneLabel.trim() ||
        !Number.isSafeInteger(draft.delivery.configuredFeeMinor) ||
        draft.delivery.configuredFeeMinor < 0 ||
        draft.delivery.finalFeeMinor !== draft.delivery.configuredFeeMinor)
    ) {
      issues.push({
        path: 'delivery.fee',
        code: 'ONLINE_DELIVERY_QUOTE_INVALID',
        message: 'The original delivery zone and fee are required for an online request.',
      });
    }
    if (draft.delivery.address.trim().length === 0) {
      issues.push({
        path: 'delivery.address',
        code: 'DELIVERY_ADDRESS_REQUIRED',
        message: 'Full address is required.',
      });
    }
  }

  const deliveryFeeMinor =
    orderType?.behavior === 'DELIVERY' ? draft.delivery.finalFeeMinor : ZERO_MONEY;
  let pricing: CheckoutPricing | null = null;
  let checkoutPolicy: EffectiveCheckoutPolicy | null = null;
  try {
    checkoutPolicy = resolveEffectiveCheckoutPolicy(configuration);
    // New delivery orders always use the selected zone price, even with a stale legacy policy.
    checkoutPolicy = { ...checkoutPolicy, allowDeliveryFeeOverride: isCustomPos };
    if (
      orderType?.behavior !== 'DELIVERY' &&
      (checkoutPolicy.requireCustomerPhone || draft.delivery.displayPhone.trim().length > 0)
    ) {
      const normalized = normalizeEgyptianPhone(draft.delivery.displayPhone);
      if (normalized.valid) {
        normalizedDeliveryPhone = normalized.normalizedPhone;
      } else if (checkoutPolicy.requireCustomerPhone || channel === 'ONLINE') {
        issues.push({
          path: 'delivery.phone',
          code: 'CUSTOMER_PHONE_REQUIRED',
          message: 'Enter a valid Egyptian mobile number.',
        });
      }
      // Optional POS pickup phone is not a visible field. An invalid stale delivery draft
      // must not block pickup after the cashier switches order type.
    }
    if (
      orderType?.behavior === 'DELIVERY' &&
      !canonicalPendingDelivery &&
      activeDeliveryZone !== undefined &&
      !checkoutPolicy.allowDeliveryFeeOverride &&
      draft.delivery.finalFeeMinor !== activeDeliveryZone.feeMinor
    ) {
      issues.push({
        path: 'delivery.fee',
        code: 'DELIVERY_FEE_OVERRIDE_NOT_ALLOWED',
        message: 'The published checkout policy requires the configured delivery zone fee.',
      });
    }
    pricing = calculateCheckoutPricing({
      lines: draft.lines,
      discountMinor: draft.discountMinor,
      deliveryFeeMinor,
      policy: checkoutPolicy,
    });
  } catch (error) {
    issues.push({
      path: 'discount',
      code: 'INVALID_PRICING',
      message: error instanceof DomainInvariantError ? error.message : 'Order pricing is invalid.',
    });
  }

  if (
    pricing !== null &&
    checkoutPolicy !== null &&
    pricing.itemsSubtotalMinor < checkoutPolicy.minimumOrderMinor
  ) {
    issues.push({
      path: 'cart',
      code: 'MINIMUM_ORDER_NOT_MET',
      message: 'The order does not meet the published minimum order amount.',
    });
  }

  if (pricing !== null) {
    try {
      if (pendingOnlineIntent !== undefined) {
        if (
          channel !== 'ONLINE' ||
          (orderType?.behavior !== 'TAKE_AWAY' && orderType?.behavior !== 'DELIVERY') ||
          draft.payment.mode !== 'NONE'
        )
          throw new DomainInvariantError(
            'Pending collection is only authorized for online pickup or delivery.',
          );
        requestedOnlinePaymentMethods(
          pendingOnlineIntent,
          configuration.paymentMethods,
          pricing.totalMinor,
          {
            deliveryZoneId: orderType?.behavior === 'DELIVERY' ? draft.delivery.zoneId : null,
            paymentMethodZoneRules: configuration.settings?.paymentMethodZoneRules,
          },
        );
      } else
        preparePaymentParts(draft.payment, configuration.paymentMethods, pricing.totalMinor, {
          channel,
          deliveryZoneId: orderType?.behavior === 'DELIVERY' ? draft.delivery.zoneId : null,
          ...(configuration.settings?.paymentMethodZoneRules === undefined
            ? {}
            : { paymentMethodZoneRules: configuration.settings.paymentMethodZoneRules }),
        });
    } catch (error) {
      issues.push({
        path: 'payment',
        code: 'INVALID_PAYMENT',
        message: error instanceof DomainInvariantError ? error.message : 'Payment is invalid.',
      });
    }
  }

  if (issues.length > 0 || orderType === undefined || pricing === null || checkoutPolicy === null) {
    return { valid: false, issues };
  }

  return {
    valid: true,
    value: { orderType, pricing, checkoutPolicy, normalizedDeliveryPhone },
    issues: [],
  };
}
