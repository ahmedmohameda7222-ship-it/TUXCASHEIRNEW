import { describe, expect, it } from 'vitest';
import {
  parsePurchaseDecimalMicros,
  parsePurchaseMoneyMinor,
  formatPurchaseMicros,
  formatPurchaseMoneyMinor,
} from './purchaseQuantity';
describe('exact purchase and inventory quantities', () => {
  it('parses quantities and EGP safely', () => {
    expect(parsePurchaseDecimalMicros('2.000001')).toBe(2000001);
    expect(parsePurchaseDecimalMicros('0.0000001')).toBeNull();
    expect(parsePurchaseDecimalMicros('0')).toBeNull();
    expect(parsePurchaseMoneyMinor('19.99')).toBe(1999);
    expect(parsePurchaseMoneyMinor('0.001')).toBeNull();
    expect(parsePurchaseMoneyMinor('-1')).toBeNull();
    expect(parsePurchaseMoneyMinor('0')).toBe(0);
    expect(parsePurchaseMoneyMinor('90071992547409.91')).toBe(Number.MAX_SAFE_INTEGER);
    expect(parsePurchaseMoneyMinor('90071992547409.92')).toBeNull();
    expect(formatPurchaseMoneyMinor(Number.MAX_SAFE_INTEGER)).toBe('90071992547409.91');
    expect(formatPurchaseMicros(2000001)).toBe('2.000001');
  });
});
