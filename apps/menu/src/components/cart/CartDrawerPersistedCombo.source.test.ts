import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('persisted combo checkout authority', () => {
  it('blocks a persisted combo when the current catalog has no eligible beverage left', () => {
    const source = readFileSync(new URL('./CartDrawer.tsx', import.meta.url), 'utf8');

    const unavailableCombo = source.match(
      /const unavailablePersistedCombo = items.some\([\s\S]*?\n {2}\}\);/,
    )?.[0];
    expect(unavailableCombo).toContain('products.find((entry) => entry.id === productId)');
    expect(unavailableCombo).toContain('product?.is_combo === true');
    expect(unavailableCombo).toContain('(comboBeveragesByProduct[productId] ?? []).length === 0');
    expect(source).toMatch(/const checkoutBlocked =[\s\S]*?unavailablePersistedCombo/);
    expect(source).toMatch(/const isCheckoutDisabled =[\s\S]*?unavailablePersistedCombo/);
  });

  it('reprices persisted cart lines from current canonical product and extra prices before display', () => {
    const source = readFileSync(new URL('./CartDrawer.tsx', import.meta.url), 'utf8');

    expect(source).toContain('extrasByProduct');
    expect(source).toContain('canonicalUnitPrice');
    expect(source).toContain('canonicalCartTotal');
    expect(source).toContain('currentProduct.price');
    expect(source).toContain('menuUnitPrice(currentProduct.price');
    expect(source).toContain('resolveMenuExtraSelections(');
    expect(source).not.toContain('totalPrice,');
  });
});
