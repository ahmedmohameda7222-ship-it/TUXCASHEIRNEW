import { describe, expect, it } from 'vitest';
import type { PublicOrderingV2 } from '@tux/catalog-contracts';
import {
  calculatePublishedCheckoutEstimate,
  cartTotalMinor,
  checkoutBlockReason,
  projectPublishedCheckoutPolicy,
} from './published-checkout-policy';

function ordering(overrides: Partial<PublicOrderingV2> = {}): PublicOrderingV2 {
  return {
    available: true,
    temporaryClosed: false,
    onlineOrdersPaused: false,
    minimumOrderMinor: 0,
    serviceChargeBps: 0,
    taxBps: 0,
    fulfillmentPreferences: ['PICKUP', 'DELIVERY'],
    paymentPreferences: ['CASH', 'INSTAPAY', 'MIXED'],
    ...overrides,
  };
}

describe('published Menu checkout policy', () => {
  it('allows pickup only even when a stale public policy advertises delivery, preserving payment and financial rules', () => {
    expect(
      projectPublishedCheckoutPolicy(
        ordering({
          serviceChargeBps: 500,
          taxBps: 1400,
          requireCustomerPhone: true,
          fulfillmentPreferences: ['DELIVERY', 'PICKUP'],
          paymentPreferences: ['MIXED', 'INSTAPAY'],
        }),
      ),
    ).toEqual({
      available: true,
      temporaryClosed: false,
      onlineOrdersPaused: false,
      minimumOrderMinor: 0,
      serviceChargeBps: 500,
      taxBps: 1400,
      requireCustomerPhone: true,
      orderTypes: ['Pick up'],
      paymentMethods: ['Mixed Payment', 'InstaPay'],
    });
  });

  it('fails closed when the published shop offers delivery but not pickup', () => {
    const policy = projectPublishedCheckoutPolicy(
      ordering({ fulfillmentPreferences: ['DELIVERY'] }),
    );
    expect(policy.orderTypes).toEqual([]);
    expect(policy.available).toBe(false);
    expect(checkoutBlockReason(policy, 100)).toBe('unavailable');
  });

  it('requires both explicit delivery release capability and published order type', () => {
    expect(projectPublishedCheckoutPolicy(ordering(), true).orderTypes).toEqual([
      'Pick up',
      'Delivery',
    ]);
    expect(
      projectPublishedCheckoutPolicy(ordering({ fulfillmentPreferences: ['PICKUP'] }), true)
        .orderTypes,
    ).toEqual(['Pick up']);
    expect(
      projectPublishedCheckoutPolicy(ordering({ fulfillmentPreferences: ['DELIVERY'] }), true),
    ).toMatchObject({ available: true, orderTypes: ['Delivery'] });
    expect(projectPublishedCheckoutPolicy(ordering({ available: false }), true).available).toBe(
      false,
    );
  });

  it('fails closed when the published shop ordering policy is unavailable', () => {
    const policy = projectPublishedCheckoutPolicy(ordering({ available: false }));

    expect(checkoutBlockReason(policy, 100)).toBe('unavailable');
  });

  it('does not present a paused or temporarily closed shop as accepting orders', () => {
    expect(projectPublishedCheckoutPolicy(ordering({ temporaryClosed: true })).available).toBe(
      false,
    );
    expect(projectPublishedCheckoutPolicy(ordering({ onlineOrdersPaused: true })).available).toBe(
      false,
    );
  });

  it('compares cart totals to the published minimum in integer minor units', () => {
    const policy = projectPublishedCheckoutPolicy(ordering({ minimumOrderMinor: 4500 }));

    expect(cartTotalMinor(44.99)).toBe(4499);
    expect(checkoutBlockReason(policy, 44.99)).toBe('minimum_order');
    expect(cartTotalMinor(45)).toBe(4500);
    expect(checkoutBlockReason(policy, 45)).toBeNull();
  });

  it('rounds floating major-unit totals before enforcing the minor-unit boundary', () => {
    const policy = projectPublishedCheckoutPolicy(ordering({ minimumOrderMinor: 3000 }));

    expect(cartTotalMinor(10.1 + 19.9)).toBe(3000);
    expect(checkoutBlockReason(policy, 10.1 + 19.9)).toBeNull();
  });

  it('calculates the same pre-delivery service charge and tax components from published basis points', () => {
    const policy = projectPublishedCheckoutPolicy(
      ordering({ serviceChargeBps: 500, taxBps: 1400 }),
    );

    expect(calculatePublishedCheckoutEstimate(policy, 100)).toEqual({
      itemsSubtotalMinor: 10_000,
      serviceChargeMinor: 500,
      taxMinor: 1_470,
      totalMinor: 11_970,
    });
  });
});
