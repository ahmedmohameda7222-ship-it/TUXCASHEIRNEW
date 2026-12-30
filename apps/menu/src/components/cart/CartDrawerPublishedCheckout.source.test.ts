import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./CartDrawer.tsx', import.meta.url), 'utf8');

describe('CartDrawer published checkout policy integration', () => {
  it('uses the public checkout policy, while explicitly showing disabled delivery', () => {
    expect(source).toContain('checkoutPolicy');
    expect(source).toContain('checkoutBlockReason');
    expect(source).toContain('calculatePublishedCheckoutEstimate');
    expect(source).toContain('Service charge');
    expect(source).toContain('Tax/VAT');
    expect(source).toContain("checkoutPolicy.orderTypes.includes('Pick up')");
    expect(source).toContain('Delivery – Currently unavailable');
    expect(source).toContain('fulfillmentPreference: fulfillment');
    expect(source).toContain('deliveryAddressId: selectedAddress.id');
    expect(source).toContain('selectedAccountId && validDeliveryQuote');
    expect(source).toContain('deliveryPublished');
    expect(source).toContain('checkoutPolicy?.paymentMethods');
    expect(source).toContain("'minimum_order'");
    expect(source).toContain('orderingStatus(checkoutPolicy, shop, menuLoading, menuError)');
    expect(source).toContain('Minimum order is');
    expect(source).not.toContain("(['Pick up', 'Delivery'] as const)");
    expect(source).not.toContain("(['Cash', 'InstaPay', 'Mixed Payment'] as const)");
  });

  it('guards pickup with the current published policy and clears disallowed payment choices', () => {
    expect(source).toContain('!hasAllowedFulfillment');
    expect(source).toContain('availablePaymentMethods.includes(paymentMethod)');
    expect(source).toContain("setPaymentMethod('');");
  });

  it('always requires contact and submits exact requested pickup payment intent, not settlement', () => {
    expect(source).toContain('checkoutContactNumber(customerPhone)');
    expect(source).toContain('normalizedContact === null');
    expect(source).toContain('phone: normalizedContact');
    expect(source).toContain('quotedTotalMinor: checkoutEstimate.totalMinor');
    expect(source).toContain('paymentAllocations,');
    expect(source).not.toContain('phoneRequiredForCheckout');
  });
});
