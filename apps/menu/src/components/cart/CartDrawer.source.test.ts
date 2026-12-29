import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./CartDrawer.tsx', import.meta.url), 'utf8');

describe('CartDrawer canonical combo intent', () => {
  it('requires and submits the selected canonical combo beverage id', () => {
    expect(source).toContain('const beverage = comboBeverageSelections[item.id] ?? null');
    expect(source).toContain(
      'comboBeveragesByProduct[productId]?.some((option) => option.id === beverage)',
    );
    expect(source).toContain('comboBeverageProductId: beverage');
    expect(source).toContain('Select a beverage for every combo.');
    expect(source).toMatch(/const checkoutBlocked =[\s\S]*?comboSelectionMissing/);
    expect(source).toMatch(/const isCheckoutDisabled =[\s\S]*?comboSelectionMissing/);
  });
});
