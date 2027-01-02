import { describe, it, expect } from 'vitest';
import {
  purchaseUnitCostFromTotalMinor,
  purchaseExactLineTotalMinor,
  purchaseCumulativeReturnMinor,
  resolvePurchasePrice,
  type PurchasePriceDraft,
} from './purchasePricing';
const parse = (scale: number) => (text: string) =>
  /^\d+(?:\.\d+)?$/.test(text) && Number.isSafeInteger(Number(text) * scale)
    ? Number(text) * scale
    : null;
const initial: PurchasePriceDraft = {
  quantity: '3',
  price: '',
  totalPrice: '100',
  priceBasis: 'total',
};
const read = (draft: PurchasePriceDraft) => resolvePurchasePrice(draft, parse(1e6), parse(100));
describe('purchase pricing bases', () => {
  it('keeps entered total exact even when the displayed unit quote repeats', () => {
    expect(read(initial)).toMatchObject({
      unitText: '33.33',
      totalText: '100',
      unitCostMinor: 3333,
      totalMinor: 10000,
      totalCostMinor: 10000,
    });
    expect(read({ ...initial, quantity: '4' })).toMatchObject({
      unitText: '25.00',
      totalMinor: 10000,
    });
    expect(read({ ...initial, quantity: '0' })).toBeNull();
    expect(read({ ...initial, quantity: '' })).toBeNull();
    expect(purchaseExactLineTotalMinor(3000000, 3333)).toBe(9999);
  });
  it('switches authority only on user unit-price edit and preserves that price on quantity change', () => {
    const unit = { ...initial, price: '33.33', priceBasis: 'unit' as const };
    expect(read(unit)).toMatchObject({ unitText: '33.33', totalText: '99.99', totalMinor: 9999 });
    expect(read({ ...unit, quantity: '4' })).toMatchObject({
      unitText: '33.33',
      totalMinor: 13332,
    });
    expect(read({ ...unit, quantity: '1.5', price: '0.67' })).toMatchObject({ totalText: '1.01' });
  });
  it('rejects contradictory quotes, negative/overflow and returns the precise residual', () => {
    expect(purchaseUnitCostFromTotalMinor(3e6, 10000)).toBe(3333);
    expect(() => purchaseExactLineTotalMinor(3e6, 3334, 10000)).toThrow();
    expect(() => purchaseExactLineTotalMinor(3e6, 3333, -1)).toThrow();
    expect(() =>
      purchaseExactLineTotalMinor(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
    ).toThrow();
    const cumulative = [0, 1e6, 2e6, 3e6].map((q) =>
      purchaseCumulativeReturnMinor(3e6, 3333, 10000, q),
    );
    expect(cumulative).toEqual([0, 3333, 6667, 10000]);
    expect(purchaseCumulativeReturnMinor(3e6, 3333, 9999, 3e6)).toBe(9999);
  });
});
