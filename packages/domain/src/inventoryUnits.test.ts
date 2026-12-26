import { describe, expect, it } from 'vitest';
import {
  INVENTORY_BASE_UNIT_OPTIONS,
  inventoryUnitOptions,
  convertInventoryMicros,
  inventoryUnitFactor,
  convertBaseToInventoryMicros,
} from './index';

describe('one restaurant inventory quantity authority', () => {
  it('converts kilograms, grams, litres and millilitres case-insensitively without float rounding', () => {
    expect(inventoryUnitFactor('KG', 'g')).toBe(1000);
    expect(convertInventoryMicros(150_000_000, inventoryUnitFactor('KG', 'g')!)).toBe(150_000);
    expect(inventoryUnitFactor('g', 'kg')).toBe(1_000_000_000);
    expect(convertInventoryMicros(2_500_000, inventoryUnitFactor('g', 'kg')!)).toBe(2_500_000_000);
    expect(inventoryUnitFactor('L', 'ml')).toBe(1000);
    expect(convertInventoryMicros(30_000_000, inventoryUnitFactor('L', 'ml')!)).toBe(30_000);
    expect(inventoryUnitFactor('ml', 'L')).toBe(1_000_000_000);
  });
  it('supports count bundles and independent item packaging, never a global carton size', () => {
    expect(inventoryUnitFactor('piece', 'dozen')).toBe(12_000_000);
    expect(inventoryUnitFactor('piece', 'half dozen')).toBe(6_000_000);
    expect(convertInventoryMicros(3_500_000, 12_000_000)).toBe(42_000_000);
    expect(inventoryUnitFactor('piece', 'carton')).toBeNull();
    const carton = (baseMicrosPerPurchaseUnit: number) => [
      { purchaseUnitLabel: 'carton', baseMicrosPerPurchaseUnit, active: true },
    ];
    expect(
      inventoryUnitOptions('piece', carton(24_000_000)).find((x) => x.label === 'carton')
        ?.baseMicrosPerUnit,
    ).toBe(24_000_000);
    expect(
      inventoryUnitOptions('piece', carton(500_000_000)).find((x) => x.label === 'carton')
        ?.baseMicrosPerUnit,
    ).toBe(500_000_000);
  });
  it('has practical restaurant units without inventing conversion factors for packages', () => {
    for (const unit of [
      'dozen',
      'half dozen',
      'bag',
      'can',
      'sheet',
      'roll',
      'box',
      'carton',
      'sachet',
      'portion',
      'slice',
      'patty',
    ])
      expect(INVENTORY_BASE_UNIT_OPTIONS).toContain(unit);
    expect(inventoryUnitFactor('can', 'can')).toBe(1_000_000);
    expect(inventoryUnitFactor('ml', 'can')).toBeNull();
    const unit = inventoryUnitOptions('ml', [
      { purchaseUnitLabel: 'can', baseMicrosPerPurchaseUnit: 330_000_000, active: true },
    ]).find((option) => option.label === 'can')!;
    expect(convertInventoryMicros(2_000_000, unit.baseMicrosPerUnit)).toBe(660_000_000);
    expect(convertInventoryMicros(1_000_000, inventoryUnitFactor('piece', 'half dozen')!)).toBe(
      6_000_000,
    );
  });
  it('rejects different dimensions, ton, unsafe and fractional micro quantities; preserves existing unknown base labels', () => {
    expect(inventoryUnitFactor('kg', 'ml')).toBeNull();
    expect(inventoryUnitFactor('kg', 'ton')).toBeNull();
    expect(inventoryUnitOptions('packet')).toEqual([
      { label: 'packet', baseMicrosPerUnit: 1_000_000 },
    ]);
    expect(convertInventoryMicros(1, 1000)).toBeNull();
    expect(convertInventoryMicros(Number.MAX_SAFE_INTEGER, 1_000_000_000)).toBeNull();
    expect(convertInventoryMicros(-150_000_000, 1000)).toBe(-150_000);
    expect(convertBaseToInventoryMicros(150_000, 1000)).toBe(150_000_000);
  });
  it('does not silently reinterpret archived/custom rows or allow overrides of standard units', () => {
    const units = inventoryUnitOptions('KG', [
      { purchaseUnitLabel: 'g', baseMicrosPerPurchaseUnit: 99, active: true },
      { purchaseUnitLabel: 'bottle', baseMicrosPerPurchaseUnit: 500_000, active: false },
      { purchaseUnitLabel: 'L', baseMicrosPerPurchaseUnit: 1_000_000, active: true },
      { purchaseUnitLabel: 'bag', baseMicrosPerPurchaseUnit: 500_000, active: true },
    ]);
    expect(units).toEqual([
      { label: 'KG', baseMicrosPerUnit: 1_000_000 },
      { label: 'g', baseMicrosPerUnit: 1000 },
      { label: 'bag', baseMicrosPerUnit: 500_000 },
    ]);
  });
});
