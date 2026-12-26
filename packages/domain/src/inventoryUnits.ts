/** Inventory stores exact integer micros of each item's existing base unit.
 * These definitions are input/display aliases, never a rewrite of a ledger.
 */
const SCALE = 1_000_000n;
const MAX = BigInt(Number.MAX_SAFE_INTEGER);
const standardUnits = [
  { label: 'g', family: 'mass', size: 1n, aliases: ['g', 'gram', 'grams'] },
  { label: 'kg', family: 'mass', size: 1000n, aliases: ['kg', 'kilogram', 'kilograms'] },
  {
    label: 'ml',
    family: 'volume',
    size: 1n,
    aliases: ['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres'],
  },
  {
    label: 'L',
    family: 'volume',
    size: 1000n,
    aliases: ['l', 'liter', 'liters', 'litre', 'litres'],
  },
  { label: 'piece', family: 'count', size: 1n, aliases: ['piece', 'pieces', 'pc', 'pcs'] },
  { label: 'half dozen', family: 'count', size: 6n, aliases: ['half dozen', 'half-dozen'] },
  { label: 'dozen', family: 'count', size: 12n, aliases: ['dozen', 'dz'] },
] as const;

// Restaurant-friendly choices. Containers and portions remain independent
// item-scoped units: a bag, can or carton never implies a universal capacity.
export const INVENTORY_PACKAGE_UNIT_SUGGESTIONS = [
  'bottle',
  'can',
  'box',
  'carton',
  'bag',
  'pack',
  'packet',
  'sack',
  'roll',
  'tray',
  'jar',
  'container',
  'bucket',
  'barrel',
  'pouch',
  'sachet',
  'cup',
  'sheet',
  'paper pack',
  'bundle',
  'bunch',
  'loaf',
  'slice',
  'portion',
  'patty',
] as const;
export const INVENTORY_BASE_UNIT_OPTIONS = [
  'g',
  'kg',
  'ml',
  'L',
  'piece',
  'half dozen',
  'dozen',
  ...INVENTORY_PACKAGE_UNIT_SUGGESTIONS,
] as const;
export type InventoryUnitOption = { label: string; baseMicrosPerUnit: number };
export type InventoryUnitConversionInput = {
  purchaseUnitLabel: string;
  baseMicrosPerPurchaseUnit: number;
  active: boolean;
};

const normalized = (label: string) => label.trim().toLowerCase();
const standard = (label: string) =>
  standardUnits.find((unit) => (unit.aliases as readonly string[]).includes(normalized(label)));
export function isStandardInventoryUnit(label: string): boolean {
  return standard(label) !== undefined;
}
export function inventoryUnitIdentity(label: string): string {
  return standard(label)?.label.toLowerCase() ?? normalized(label);
}

/** Number of base-unit micros per one input unit, or null if incompatible/inexact. */
export function inventoryUnitFactor(baseUnit: string, inputUnit: string): number | null {
  if (!baseUnit.trim() || !inputUnit.trim()) return null;
  if (inventoryUnitIdentity(baseUnit) === inventoryUnitIdentity(inputUnit)) return Number(SCALE);
  const base = standard(baseUnit),
    input = standard(inputUnit);
  if (!base || !input || base.family !== input.family) return null;
  const numerator = input.size * SCALE;
  if (numerator % base.size !== 0n) return null;
  const factor = numerator / base.size;
  return factor > 0n && factor <= MAX ? Number(factor) : null;
}

/** Standard units are immutable. Custom sizes are item-scoped and active only. */
export function inventoryUnitOptions(
  baseUnit: string,
  conversions: readonly InventoryUnitConversionInput[] = [],
): InventoryUnitOption[] {
  if (!baseUnit.trim()) return [];
  const units = new Map<string, InventoryUnitOption>([
    [inventoryUnitIdentity(baseUnit), { label: baseUnit, baseMicrosPerUnit: Number(SCALE) }],
  ]);
  for (const standardUnit of standardUnits) {
    const factor = inventoryUnitFactor(baseUnit, standardUnit.label),
      identity = inventoryUnitIdentity(standardUnit.label);
    if (factor !== null && !units.has(identity))
      units.set(identity, { label: standardUnit.label, baseMicrosPerUnit: factor });
  }
  for (const row of conversions) {
    const label = row.purchaseUnitLabel.trim(),
      identity = inventoryUnitIdentity(label);
    if (
      row.active &&
      label &&
      !isStandardInventoryUnit(label) &&
      !units.has(identity) &&
      Number.isSafeInteger(row.baseMicrosPerPurchaseUnit) &&
      row.baseMicrosPerPurchaseUnit > 0
    ) {
      units.set(identity, { label, baseMicrosPerUnit: row.baseMicrosPerPurchaseUnit });
    }
  }
  return [...units.values()];
}

function exactRatio(value: number, numerator: bigint, denominator: bigint): number | null {
  if (!Number.isSafeInteger(value) || numerator <= 0n || denominator <= 0n) return null;
  const scaled = BigInt(value) * numerator;
  if (scaled % denominator !== 0n) return null;
  const result = scaled / denominator;
  return result >= -MAX && result <= MAX ? Number(result) : null;
}
/** Convert already-parsed input micros to the unchanged base-unit micros. */
export function convertInventoryMicros(
  quantityMicros: number,
  baseMicrosPerUnit: number,
): number | null {
  if (!Number.isSafeInteger(baseMicrosPerUnit)) return null;
  return exactRatio(quantityMicros, BigInt(baseMicrosPerUnit), SCALE);
}
/** Reverse conversion for changing a displayed unit. Never round silently. */
export function convertBaseToInventoryMicros(
  baseMicros: number,
  baseMicrosPerUnit: number,
): number | null {
  if (!Number.isSafeInteger(baseMicrosPerUnit)) return null;
  return exactRatio(baseMicros, SCALE, BigInt(baseMicrosPerUnit));
}
