import type { AdminInventoryItem } from '@tux/admin-contracts';
import { convertInventoryMicros, inventoryUnitOptions } from '@tux/domain';
import {
  parsePurchaseDecimalMicros,
  parsePurchaseMoneyMinor,
} from '../purchasing/purchaseQuantity';

export type OpeningStockDraft = { quantity: string; unit: string; cost: string };
export type OpeningStockPayload = {
  openingQuantityMicros: number;
  openingUnitCostMinor: number | null;
};
export type OpeningStockUnits = AdminInventoryItem['conversions'];
export const emptyOpeningStock = (unit = ''): OpeningStockDraft => ({
  quantity: '',
  unit,
  cost: '',
});

/** Blank optional quantities are absent; zero is an explicit, different count. */
export function parseOptionalNonnegativeMicros(value: string): number | null | undefined {
  if (!value.trim()) return null;
  if (/^0(?:\.0{1,6})?$/.test(value.trim())) return 0;
  return parsePurchaseDecimalMicros(value) ?? undefined;
}

export function openingStockUnit(
  baseUnit: string,
  conversions: OpeningStockUnits | undefined,
  unit: string,
) {
  const options = inventoryUnitOptions(baseUnit, conversions);
  return options.find((option) => option.label === unit) ?? options[0];
}

export function parseOpeningStockDraft(
  draft: OpeningStockDraft,
  baseUnit: string,
  conversions: OpeningStockUnits | undefined,
  optional: boolean,
): { ok: true; payload: OpeningStockPayload | null } | { ok: false; error: string } {
  const entered = parseOptionalNonnegativeMicros(draft.quantity);
  if (entered === null) {
    if (optional && !draft.cost.trim()) return { ok: true, payload: null };
    return {
      ok: false,
      error: 'Enter a positive opening quantity to record opening stock or its cost.',
    };
  }
  const unit = openingStockUnit(baseUnit, conversions, draft.unit);
  const openingQuantityMicros =
    entered === undefined || !unit ? null : convertInventoryMicros(entered, unit.baseMicrosPerUnit);
  if (openingQuantityMicros === null)
    return {
      ok: false,
      error: 'Enter an exact non-negative opening quantity with up to 6 decimals.',
    };
  const openingUnitCostMinor = draft.cost.trim() ? parsePurchaseMoneyMinor(draft.cost) : null;
  if (draft.cost.trim() && openingUnitCostMinor === null)
    return {
      ok: false,
      error:
        'Enter a non-negative opening unit cost with up to 2 decimals, or leave it blank if unknown.',
    };
  if (openingQuantityMicros === 0 && (!optional || openingUnitCostMinor !== null))
    return {
      ok: false,
      error: 'Enter a positive opening quantity to record opening stock or its cost.',
    };
  return { ok: true, payload: { openingQuantityMicros, openingUnitCostMinor } };
}
