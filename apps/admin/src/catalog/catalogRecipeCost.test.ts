import { describe, expect, it } from 'vitest';
import { estimateRecipeCostMinor } from './catalogRecipeCost';
describe('a recipe cost is an estimate based on canonical weighted inventory cost', () => {
  it('uses the unit cost and quantity in the same inventory units', () => {
    expect(
      estimateRecipeCostMinor([
        { quantity: '0.25', weightedUnitCostMinor: 125 },
        { quantity: '1.5', weightedUnitCostMinor: 300 },
      ]),
    ).toBe(481);
  });
  it('distinguishes known free stock from unknown cost', () => {
    expect(estimateRecipeCostMinor([{ quantity: '1', weightedUnitCostMinor: 0 }])).toBe(0);
  });
  it('never displays a misleading partial, empty, missing or invalid cost', () => {
    for (const rows of [
      [],
      [{ quantity: '1', weightedUnitCostMinor: null }],
      [{ quantity: '', weightedUnitCostMinor: 100 }],
      [{ quantity: '1', weightedUnitCostMinor: -1 }],
    ])
      expect(estimateRecipeCostMinor(rows)).toBeNull();
  });
});
