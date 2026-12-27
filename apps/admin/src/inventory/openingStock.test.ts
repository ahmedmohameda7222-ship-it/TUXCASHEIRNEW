import { describe, expect, it } from 'vitest';
import { emptyOpeningStock, parseOpeningStockDraft } from './openingStock';
describe('opening stock exact intent', () => {
  it('distinguishes omitted create from explicit zero and unknown versus known zero', () => {
    expect(parseOpeningStockDraft(emptyOpeningStock('kg'), 'kg', undefined, true)).toEqual({
      ok: true,
      payload: null,
    });
    expect(
      parseOpeningStockDraft({ quantity: '0', unit: 'kg', cost: '' }, 'kg', undefined, true),
    ).toEqual({ ok: true, payload: { openingQuantityMicros: 0, openingUnitCostMinor: null } });
    expect(
      parseOpeningStockDraft({ quantity: '1250', unit: 'g', cost: '0' }, 'kg', undefined, true),
    ).toEqual({ ok: true, payload: { openingQuantityMicros: 1_250_000, openingUnitCostMinor: 0 } });
    expect(
      parseOpeningStockDraft({ quantity: '1250', unit: 'g', cost: '' }, 'kg', undefined, true),
    ).toEqual({
      ok: true,
      payload: { openingQuantityMicros: 1_250_000, openingUnitCostMinor: null },
    });
  });
  it('never allows an empty or zero one-time existing initialization or fractional base micros', () => {
    expect(parseOpeningStockDraft(emptyOpeningStock('kg'), 'kg', undefined, false).ok).toBe(false);
    expect(
      parseOpeningStockDraft({ quantity: '0', unit: 'kg', cost: '' }, 'kg', undefined, false).ok,
    ).toBe(false);
    expect(
      parseOpeningStockDraft({ quantity: '0.000001', unit: 'g', cost: '' }, 'kg', undefined, true)
        .ok,
    ).toBe(false);
    expect(
      parseOpeningStockDraft({ quantity: '0', unit: 'kg', cost: '0' }, 'kg', undefined, true).ok,
    ).toBe(false);
  });
});
