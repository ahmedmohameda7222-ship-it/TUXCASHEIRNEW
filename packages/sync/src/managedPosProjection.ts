// Trusted server computes immutable POS authority from the published
// configuration and the exact customer/worker draft, never from client totals.
import {
  parseOrderDraft,
  preparePaymentParts,
  validateOrderDraft,
  ZERO_MONEY,
  type OperationsConfigurationSnapshot,
  type ShopId,
} from '@tux/domain';
export function managedPosProjection(
  input: unknown,
  configuration: OperationsConfigurationSnapshot,
  scope: { shopId: ShopId; businessDayId: string; configurationVersion: number },
) {
  const draft = parseOrderDraft(input);
  if (
    draft.shopId !== scope.shopId ||
    draft.businessDayId !== scope.businessDayId ||
    configuration.shopId !== scope.shopId ||
    configuration.version !== scope.configurationVersion
  )
    throw Error('Managed POS authority scope mismatch.');
  if (draft.reward && (draft.reward.promotionId !== null || draft.reward.loyaltyPointsToRedeem > 0))
    throw Error('Managed rewards unavailable.');
  const validated = validateOrderDraft(draft, configuration, 'POS');
  if (!validated.valid) throw Error(validated.issues[0]?.message ?? 'Invalid managed POS cart.');
  const { orderType, pricing, checkoutPolicy } = validated.value;
  if (orderType.behavior === 'DELIVERY') throw Error('Managed delivery placement unavailable.');
  const payments = preparePaymentParts(
    draft.payment,
    configuration.paymentMethods,
    pricing.totalMinor,
    {
      channel: 'POS',
      deliveryZoneId: null,
      paymentMethodZoneRules: configuration.settings?.paymentMethodZoneRules,
    },
  );
  const projection = {
    idempotencyKey: draft.checkoutIntentKey,
    source: 'POS',
    status: 'ACTIVE',
    fulfillment: {
      behavior: orderType.behavior,
      orderTypeId: orderType.id,
      orderTypeLabel: orderType.name,
      delivery: null,
    },
    items: draft.lines.map(
      ({
        productId,
        productName,
        unitPriceMinor,
        quantity,
        modifiers,
        comboBeverages,
        itemNote,
      }) => ({
        productId,
        productName,
        unitPriceMinor,
        quantity,
        modifiers,
        comboBeverages,
        itemNote,
      }),
    ),
    orderNote: draft.orderNote,
    itemsSubtotalMinor: pricing.itemsSubtotalMinor,
    discountMinor: pricing.discountMinor,
    deliveryFeeMinor: pricing.deliveryFeeMinor,
    serviceChargeMinor: pricing.serviceChargeMinor,
    taxMinor: pricing.taxMinor,
    totalMinor: pricing.totalMinor,
    checkoutSnapshot: {
      configurationVersion: configuration.version,
      settingsVersion: checkoutPolicy.settingsVersion,
      channel: 'POS',
      minimumOrderMinor: checkoutPolicy.minimumOrderMinor,
      minimumOrderSatisfied: true,
      allowDiscountStacking: checkoutPolicy.allowDiscountStacking,
      allowDeliveryFeeOverride: checkoutPolicy.allowDeliveryFeeOverride,
      serviceChargeBps: checkoutPolicy.serviceChargeBps,
      serviceChargeMinor: pricing.serviceChargeMinor,
      taxBps: checkoutPolicy.taxBps,
      taxMinor: pricing.taxMinor,
      deliveryFeeMinor: pricing.deliveryFeeMinor,
      discountMinor: pricing.discountMinor,
      manualDiscountMinor: draft.discountMinor,
      rewardDiscountMinor: ZERO_MONEY,
      paymentRules: payments.map((part) => ({
        paymentMethodId: part.method.id,
        channel: part.method.channel ?? 'BOTH',
        deliveryZoneId: null,
        zoneAllowed: true,
      })),
    },
    rewardReservationId: null,
    appliedRewardSnapshot: null,
    payments,
  };
  return { draft, projection };
}
