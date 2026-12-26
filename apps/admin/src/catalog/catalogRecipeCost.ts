import { parseQuantityToMicros } from './catalogAdvancedDraft';
export function estimateRecipeCostMinor(
  rows: readonly { quantity: string; weightedUnitCostMinor?: number | null }[],
): number | null {
  if (!rows.length) return null;
  let total = 0;
  try {
    for (const row of rows) {
      const cost = row.weightedUnitCostMinor;
      // Zero is also the inventory ledger's uninitialized default, so do not imply a known free ingredient.
      if (typeof cost !== 'number' || !Number.isFinite(cost) || cost <= 0) return null;
      total += (parseQuantityToMicros(row.quantity) / 1_000_000) * cost;
    }
  } catch {
    return null;
  }
  return Number.isSafeInteger(Math.round(total)) ? Math.round(total) : null;
}
