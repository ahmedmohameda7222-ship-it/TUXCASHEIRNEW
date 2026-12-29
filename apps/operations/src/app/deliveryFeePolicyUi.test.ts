import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const ordersCart = readFileSync(new URL('./OrdersCart.tsx', import.meta.url), 'utf8');
const onlineInbox = readFileSync(new URL('./OnlineOrderInboxPanel.tsx', import.meta.url), 'utf8');

describe('published checkout policy UI authority', () => {
  it('fails closed for POS manual delivery-fee editing', () => {
    expect(ordersCart).not.toContain('allowDeliveryFeeOverride');
    expect(ordersCart).toContain('Use current zone price');
    expect(ordersCart).toContain('applyDeliveryZone(current, selectedZone)');
    expect(ordersCart).toContain("'delivery.fee'");
  });

  it('shows the POS phone field for pickup when the published policy requires customer phone', () => {
    expect(ordersCart).toContain(
      "configuration.settings?.values['checkout.requireCustomerPhone'] === true",
    );
    expect(ordersCart).toContain('delivery || requireCustomerPhone');
    expect(ordersCart).toContain('onDeliveryPhoneCommit');
  });

  it('quotes and prepares POS payment against the published checkout charges', () => {
    expect(ordersCart).toContain('calculateCheckoutPricing');
    expect(ordersCart).toContain('resolveEffectiveCheckoutPolicy');
    expect(ordersCart).toContain('policy: checkoutPolicy');
    expect(ordersCart).toContain('pricing.totalMinor');
  });

  it('uses the immutable original online delivery fee without override', () => {
    expect(onlineInbox).not.toContain('allowDeliveryFeeOverride');
    expect(onlineInbox).not.toContain('setFinalDeliveryFee');
    expect(onlineInbox).toContain('request.deliveryFeeMinor');
    expect(onlineInbox).toContain('finalDeliveryFeeMinor: originalFee');
  });
});
