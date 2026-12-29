import { describe, expect, it } from 'vitest';
import {
  buildRequestedPaymentAllocations,
  checkoutContactNumber,
  resolveSplitPaymentInputs,
  parseEgpMinor,
} from './requested-payment';

describe('customer requested EGP allocation', () => {
  it.each([
    ['100', 10000],
    ['0.01', 1],
    ['.50', 50],
    ['123.4', 12340],
    ['١٢٣٫٤٥', 12345],
    ['۱۲.۳۰', 1230],
    ['90071992547409.91', Number.MAX_SAFE_INTEGER],
  ])('parses exact EGP %s as minor units', (input, minor) =>
    expect(parseEgpMinor(input)).toBe(minor),
  );
  it.each(['', '-1', '1e2', '1.001', '1,000', 'Infinity', '90071992547409.92', '1..2'])(
    'rejects invalid/ambiguous amount %s',
    (value) => expect(parseEgpMinor(value)).toBeNull(),
  );
  it('automatically complements either entered amount using exact minor units', () => {
    expect(resolveSplitPaymentInputs(30000, { method: 'CASH', value: '100' })).toEqual({
      cash: '100',
      instaPay: '200',
    });
    expect(resolveSplitPaymentInputs(30000, { method: 'INSTAPAY', value: '100' })).toEqual({
      cash: '200',
      instaPay: '100',
    });
    expect(resolveSplitPaymentInputs(22517, { method: 'CASH', value: '١١٥٫٥٥' })).toEqual({
      cash: '١١٥٫٥٥',
      instaPay: '109.62',
    });
    const draft = { method: 'CASH', value: '115' } as const;
    expect(resolveSplitPaymentInputs(21500, draft).instaPay).toBe('100');
    expect(resolveSplitPaymentInputs(22500, draft).instaPay).toBe('110');
    expect(resolveSplitPaymentInputs(null, draft).instaPay).toBe('');
    expect(
      resolveSplitPaymentInputs(Number.MAX_SAFE_INTEGER, { method: 'CASH', value: '.01' }).instaPay,
    ).toBe('90071992547409.9');
  });
  it.each(['', '-1', '301', '1.001', '1e2'])(
    'does not invent a valid split for invalid or non-positive complementary amount %s',
    (value) => {
      const result = resolveSplitPaymentInputs(30000, { method: 'CASH', value });
      expect(result).toEqual({ cash: value, instaPay: '' });
      expect(
        buildRequestedPaymentAllocations('MIXED', 30000, result.cash, result.instaPay),
      ).toBeNull();
    },
  );
  it('shows zero and full complementary amounts while blocking both endpoints from submission', () => {
    for (const [value, counterpart] of [
      ['0', '300'],
      ['300', '0'],
    ] as const) {
      const result = resolveSplitPaymentInputs(30000, { method: 'CASH', value });
      expect(result).toEqual({ cash: value, instaPay: counterpart });
      expect(
        buildRequestedPaymentAllocations('MIXED', 30000, result.cash, result.instaPay),
      ).toBeNull();
    }
  });
  it('requires explicit positive exact split; single methods use full quote', () => {
    expect(buildRequestedPaymentAllocations('MIXED', 22743, '100', '127.43')).toEqual([
      { method: 'CASH', amountMinor: 10000 },
      { method: 'INSTAPAY', amountMinor: 12743 },
    ]);
    expect(buildRequestedPaymentAllocations('MIXED', 22743, '100', '')).toBeNull();
    expect(buildRequestedPaymentAllocations('MIXED', 22743, '0', '227.43')).toBeNull();
    expect(buildRequestedPaymentAllocations('MIXED', 22743, '100', '127.42')).toBeNull();
    expect(buildRequestedPaymentAllocations('CASH', 22743, '', '')).toEqual([
      { method: 'CASH', amountMinor: 22743 },
    ]);
    expect(buildRequestedPaymentAllocations('INSTAPAY', 22743, '', '')).toEqual([
      { method: 'INSTAPAY', amountMinor: 22743 },
    ]);
  });
  it('requires valid Egyptian contact and supports Arabic digits', () => {
    expect(checkoutContactNumber('٠١٠١٢٣٤٥٦٧٨')).toBe('01012345678');
    expect(checkoutContactNumber('+20 1012345678')).toBe('01012345678');
    expect(checkoutContactNumber('')).toBeNull();
    expect(checkoutContactNumber('010123')).toBeNull();
  });
});
