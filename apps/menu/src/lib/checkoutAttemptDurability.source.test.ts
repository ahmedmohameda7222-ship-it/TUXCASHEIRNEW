import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const drawerSource = readFileSync(
  new URL('../components/cart/CartDrawer.tsx', import.meta.url),
  'utf8',
);
const helperSource = readFileSync(new URL('./checkout-attempt.ts', import.meta.url), 'utf8');
const cartSource = readFileSync(new URL('../context/CartContext.tsx', import.meta.url), 'utf8');

describe('checkout completion durability', () => {
  it('durably empties the persisted cart before clearing the checkout idempotency key', () => {
    const clearCartBody = cartSource.match(/const clearCart = \(\) => \{[\s\S]*?\n\s{2}\};/)?.[0];
    expect(clearCartBody).toBeDefined();
    expect(cartSource).toMatch(
      /mayClear && expectedSnapshot !== null && persisted === expectedSnapshot/,
    );
    expect(clearCartBody).toContain("localStorage.setItem('tux-cart', JSON.stringify([]))");
    expect(
      clearCartBody!.indexOf("localStorage.setItem('tux-cart', JSON.stringify([]))"),
    ).toBeLessThan(clearCartBody!.indexOf('setItems([])'));

    const helper = helperSource.match(/export function finishDurableCheckout[\s\S]*?\n}/)?.[0];
    expect(helper).toBeDefined();
    expect(helper).toMatch(
      /clearPersistedCart\(\);[\s\S]*?return retirePendingCheckoutAttempt\(\);/,
    );
    const checkoutSuccess = drawerSource.match(
      /setPendingRequestId\(response\.requestId\);[\s\S]*?finishDurableCheckout\([\s\S]*?settleSubmittedCart\([\s\S]*?setPendingAttempt\(null\);/,
    )?.[0];
    expect(checkoutSuccess).toBeDefined();
    expect(checkoutSuccess).toMatch(
      /receiptDurable = rememberTrackedOrder[\s\S]*?if \(!receiptDurable\) throw[\s\S]*?finishDurableCheckout\([\s\S]*?settleSubmittedCart/,
    );
    expect(drawerSource).toMatch(
      /setCompletionBlocked\(true\);[\s\S]*?setPendingAttempt\(attempt\);/,
    );
  });
});
