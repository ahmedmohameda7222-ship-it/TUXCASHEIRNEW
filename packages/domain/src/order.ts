import { parseRequestedOnlinePaymentIntent } from './onlinePaymentIntent.js';
import { DomainInvariantError } from './errors';
import type { OrderSnapshot } from './models';
import { addMoney, assertNonNegativeMoney, subtractMoney, ZERO_MONEY } from './money';
import { calculateDraftLineTotal } from './pricing';

export function assertOrderSnapshotIntegrity(order: OrderSnapshot): void {
  if (!Number.isSafeInteger(order.displayOrderNo) || order.displayOrderNo <= 0) {
    throw new DomainInvariantError('Order display number must be a positive safe integer.');
  }
  if (
    order.posOrderNumber !== undefined &&
    (order.source !== 'POS' ||
      !Number.isSafeInteger(order.posOrderNumber) ||
      order.posOrderNumber <= 0 ||
      order.displayOrderLabel !== `POS-${order.posOrderNumber}`)
  )
    throw new DomainInvariantError('Invalid visible POS order identity.');
  if (
    order.onlineOrderNumber !== undefined &&
    (order.source !== 'ONLINE' || !/^ON-[1-9][0-9]{0,18}$/.test(order.onlineOrderNumber))
  )
    throw new DomainInvariantError('Invalid customer-facing online order number.');
  if (order.idempotencyKey.trim().length === 0) {
    throw new DomainInvariantError('Order idempotency key is required.');
  }
  if (order.items.length === 0) {
    throw new DomainInvariantError('A placed order must contain at least one item.');
  }
  if (new Set(order.items.map((item) => item.id)).size !== order.items.length) {
    throw new DomainInvariantError('Order snapshot contains a duplicate item identity.');
  }
  if (new Set(order.payments.map((payment) => payment.id)).size !== order.payments.length) {
    throw new DomainInvariantError('Order snapshot contains a duplicate payment identity.');
  }
  if (new Set(order.payments.map((payment) => payment.method.id)).size !== order.payments.length) {
    throw new DomainInvariantError('Order snapshot contains a duplicate payment method.');
  }

  const serviceChargeMinor = order.serviceChargeMinor ?? ZERO_MONEY;
  const taxMinor = order.taxMinor ?? ZERO_MONEY;

  assertNonNegativeMoney(order.itemsSubtotalMinor, 'Items subtotal');
  assertNonNegativeMoney(order.discountMinor, 'Discount');
  assertNonNegativeMoney(order.deliveryFeeMinor, 'Delivery fee');
  assertNonNegativeMoney(serviceChargeMinor, 'Service charge');
  assertNonNegativeMoney(taxMinor, 'Tax');
  assertNonNegativeMoney(order.totalMinor, 'Order total');

  // Validate immutable item + modifier facts, not merely a total and
  // payment allocation that happen to agree after stale local data.
  const lineSubtotal = addMoney(...order.items.map(calculateDraftLineTotal));
  if (lineSubtotal !== order.itemsSubtotalMinor) {
    throw new DomainInvariantError('Order subtotal does not match item line totals.');
  }

  if (order.discountMinor > order.itemsSubtotalMinor) {
    throw new DomainInvariantError('Discount cannot exceed items subtotal.');
  }

  const expectedTotal = addMoney(
    subtractMoney(order.itemsSubtotalMinor, order.discountMinor),
    serviceChargeMinor,
    order.deliveryFeeMinor,
    taxMinor,
  );
  if (expectedTotal !== order.totalMinor) {
    throw new DomainInvariantError(
      'Order total does not match subtotal, discount, service charge, delivery fee, and tax.',
    );
  }

  if (order.checkoutSnapshot !== undefined) {
    const snapshot = order.checkoutSnapshot;
    if (
      !Number.isSafeInteger(snapshot.configurationVersion) ||
      snapshot.configurationVersion <= 0
    ) {
      throw new DomainInvariantError('Checkout configuration version must be positive.');
    }
    if (
      snapshot.settingsVersion !== null &&
      (!Number.isSafeInteger(snapshot.settingsVersion) || snapshot.settingsVersion <= 0)
    ) {
      throw new DomainInvariantError('Checkout settings version must be positive when present.');
    }
    if (snapshot.channel !== order.source) {
      throw new DomainInvariantError('Checkout channel snapshot must match the order source.');
    }
    if (snapshot.serviceChargeMinor !== serviceChargeMinor || snapshot.taxMinor !== taxMinor) {
      throw new DomainInvariantError('Checkout charge snapshot must match the order totals.');
    }
    if (
      snapshot.deliveryFeeMinor !== order.deliveryFeeMinor ||
      snapshot.discountMinor !== order.discountMinor
    ) {
      throw new DomainInvariantError('Checkout fee and discount snapshot must match the order.');
    }
    if (
      (snapshot.manualDiscountMinor === undefined) !==
      (snapshot.rewardDiscountMinor === undefined)
    ) {
      throw new DomainInvariantError(
        'Checkout manual/reward discount classification must be complete when present.',
      );
    }
    if (snapshot.manualDiscountMinor !== undefined && snapshot.rewardDiscountMinor !== undefined) {
      assertNonNegativeMoney(snapshot.manualDiscountMinor, 'Manual discount');
      assertNonNegativeMoney(snapshot.rewardDiscountMinor, 'Reward discount');
      if (
        addMoney(snapshot.manualDiscountMinor, snapshot.rewardDiscountMinor) !== order.discountMinor
      ) {
        throw new DomainInvariantError(
          'Checkout manual and reward discounts must sum to the order discount.',
        );
      }
    }
    if (
      snapshot.allowDeliveryFeeOverride === false &&
      order.fulfillment.behavior === 'DELIVERY' &&
      order.fulfillment.delivery.finalFeeMinor !== order.fulfillment.delivery.configuredFeeMinor
    ) {
      throw new DomainInvariantError(
        'Checkout delivery fee override conflicts with the immutable checkout policy.',
      );
    }
    if (snapshot.minimumOrderSatisfied !== order.itemsSubtotalMinor >= snapshot.minimumOrderMinor) {
      throw new DomainInvariantError('Checkout minimum-order snapshot is inconsistent.');
    }
  }

  const rewardReservationId = order.rewardReservationId ?? null;
  const appliedRewardSnapshot = order.appliedRewardSnapshot ?? null;
  if ((rewardReservationId === null) !== (appliedRewardSnapshot === null)) {
    throw new DomainInvariantError(
      'Reward reservation identity and applied reward snapshot must be persisted together.',
    );
  }
  if (rewardReservationId !== null && rewardReservationId.trim().length === 0) {
    throw new DomainInvariantError('Reward reservation identity cannot be blank.');
  }
  if (appliedRewardSnapshot !== null) {
    assertNonNegativeMoney(appliedRewardSnapshot.rewardDiscountMinor, 'Reward discount');
    if (
      order.checkoutSnapshot?.rewardDiscountMinor !== undefined &&
      order.checkoutSnapshot.rewardDiscountMinor !== appliedRewardSnapshot.rewardDiscountMinor
    ) {
      throw new DomainInvariantError(
        'Applied reward snapshot discount must match the checkout reward discount.',
      );
    }
  }

  const intent = order.onlinePaymentIntent,
    settlement = order.onlinePaymentSettlement;
  if (intent !== undefined) {
    const parsed = parseRequestedOnlinePaymentIntent(intent);
    if (
      order.source !== 'ONLINE' ||
      (order.fulfillment.behavior !== 'TAKE_AWAY' && order.fulfillment.behavior !== 'DELIVERY') ||
      parsed.requestedTotalMinor !== order.totalMinor ||
      !order.onlineCustomer ||
      !order.onlineCustomer.name.trim() ||
      !/^01[0-9]{9}$/.test(order.onlineCustomer.normalizedPhone)
    )
      throw new DomainInvariantError('Invalid pending online payment intent.');
    if (
      order.fulfillment.behavior === 'DELIVERY' &&
      (!order.fulfillment.delivery ||
        order.fulfillment.delivery.customerName !== order.onlineCustomer.name ||
        order.fulfillment.delivery.normalizedPhone !== order.onlineCustomer.normalizedPhone)
    )
      throw new DomainInvariantError('Online delivery contact must match the immutable request.');
    const failedBeforeCollection =
      order.fulfillment.behavior === 'DELIVERY' &&
      order.lifecycle?.dispatchedAt != null &&
      order.lifecycle?.returned != null &&
      order.lifecycle?.doneAt == null;
    if (
      settlement === undefined &&
      (order.payments.length !== 0 ||
        order.status === 'DONE' ||
        (order.status === 'RETURNED' && !failedBeforeCollection))
    )
      throw new DomainInvariantError('Online payment must be settled exactly at first collection.');
    if (
      settlement !== undefined &&
      (order.payments.some(
        (p) =>
          p.allocatedMinor <= 0 ||
          (p.method.logicType !== 'CASH' && p.method.logicType !== 'DIGITAL'),
      ) ||
        new Set(order.payments.map((p) => p.method.logicType)).size !== order.payments.length)
    )
      throw new DomainInvariantError('Invalid actual online payment allocation.');
    if (
      settlement !== undefined &&
      (!settlement.workerId ||
        settlement.settledAt < order.createdAt ||
        order.payments.length === 0)
    )
      throw new DomainInvariantError('Invalid online payment settlement evidence.');
  } else if (settlement !== undefined || order.onlineCustomer !== undefined)
    throw new DomainInvariantError('Missing original online payment intent.');
  const allocated = addMoney(...order.payments.map((payment) => payment.allocatedMinor));
  if (!(intent !== undefined && settlement === undefined) && allocated !== order.totalMinor) {
    throw new DomainInvariantError('Payment allocation must exactly equal order total.');
  }

  for (const payment of order.payments) {
    assertNonNegativeMoney(payment.allocatedMinor, 'Payment allocation');

    if (payment.reference !== undefined) {
      if (payment.reference !== null) {
        if (payment.reference.trim().length === 0) {
          throw new DomainInvariantError('Payment reference cannot be blank when present.');
        }
        if (payment.reference.length > 200) {
          throw new DomainInvariantError('Payment reference cannot exceed 200 characters.');
        }
      }
      if ((payment.method.requiresReference ?? false) && payment.reference === null) {
        throw new DomainInvariantError('Required payment reference is missing from the snapshot.');
      }
    }

    if (payment.method.logicType === 'CASH') {
      const receivedMinor = payment.receivedMinor;
      const changeMinor = payment.changeMinor;

      if (receivedMinor === null || changeMinor === null) {
        throw new DomainInvariantError('Cash payment requires received and change amounts.');
      }
      if (receivedMinor < payment.allocatedMinor) {
        throw new DomainInvariantError(
          'Cash received cannot be less than its allocated payment amount.',
        );
      }
      if (subtractMoney(receivedMinor, payment.allocatedMinor) !== changeMinor) {
        throw new DomainInvariantError(
          'Cash change does not match received minus allocated amount.',
        );
      }
    }
  }

  const isDelivery = order.fulfillment.behavior === 'DELIVERY';
  if (isDelivery !== (order.fulfillment.delivery !== null)) {
    throw new DomainInvariantError('Delivery snapshot must exist only for Delivery orders.');
  }
}
