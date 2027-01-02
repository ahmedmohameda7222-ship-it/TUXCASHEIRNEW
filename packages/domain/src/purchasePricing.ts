/** Exact half-up minor-currency arithmetic; quantities are millionths of a purchase unit. */
const scale = 1_000_000n;
function valid(value: number, min: number): void {
  if (!Number.isSafeInteger(value) || value < min) throw new Error('invalid_purchase_amount');
}
function safe(value: bigint): number {
  const result = Number(value);
  valid(result, 0);
  return result;
}
function round(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator / 2n) / denominator;
}
export function purchaseUnitCostFromTotalMinor(
  quantityMicros: number,
  totalCostMinor: number,
): number {
  valid(quantityMicros, 1);
  valid(totalCostMinor, 0);
  return safe(round(BigInt(totalCostMinor) * scale, BigInt(quantityMicros)));
}
export function purchaseExactLineTotalMinor(
  quantityMicros: number,
  unitCostMinor: number,
  totalCostMinor?: number,
): number {
  valid(quantityMicros, 1);
  valid(unitCostMinor, 0);
  if (totalCostMinor !== undefined) {
    valid(totalCostMinor, 0);
    if (purchaseUnitCostFromTotalMinor(quantityMicros, totalCostMinor) !== unitCostMinor)
      throw new Error('purchase_price_basis_mismatch');
    return totalCostMinor;
  }
  return safe(round(BigInt(quantityMicros) * BigInt(unitCostMinor), scale));
}
/** Historic unit-price lines retain their original cumulative rounding convention. */
export function purchaseCumulativeReturnMinor(
  originalQuantityMicros: number,
  unitCostMinor: number,
  originalTotalMinor: number,
  cumulativeQuantityMicros: number,
): number {
  valid(originalQuantityMicros, 1);
  valid(unitCostMinor, 0);
  valid(originalTotalMinor, 0);
  valid(cumulativeQuantityMicros, 0);
  if (cumulativeQuantityMicros > originalQuantityMicros) throw new Error('return_quantity_invalid');
  const legacyTotal = round(BigInt(originalQuantityMicros) * BigInt(unitCostMinor), scale);
  return safe(
    legacyTotal === BigInt(originalTotalMinor)
      ? round(BigInt(cumulativeQuantityMicros) * BigInt(unitCostMinor), scale)
      : round(
          BigInt(cumulativeQuantityMicros) * BigInt(originalTotalMinor),
          BigInt(originalQuantityMicros),
        ),
  );
}
export function formatPurchasePriceMinor(value: number): string {
  valid(value, 0);
  const n = BigInt(value);
  return `${n / 100n}.${String(n % 100n).padStart(2, '0')}`;
}
/** Retain the active basis and the raw edited field; the other field is derived, never fed back. */
export type PurchasePriceDraft = {
  quantity: string;
  price: string;
  totalPrice: string;
  priceBasis: 'unit' | 'total';
};
export function resolvePurchasePrice(
  draft: PurchasePriceDraft,
  parseQuantity: (value: string) => number | null,
  parseMoney: (value: string) => number | null,
): {
  unitCostMinor: number;
  totalMinor: number;
  quantityMicros: number;
  unitText: string;
  totalText: string;
  totalCostMinor?: number;
} | null {
  const q = parseQuantity(draft.quantity);
  if (q === null || q <= 0) return null;
  try {
    const active = parseMoney(draft.priceBasis === 'unit' ? draft.price : draft.totalPrice);
    if (active === null) return null;
    const unitCostMinor =
      draft.priceBasis === 'unit' ? active : purchaseUnitCostFromTotalMinor(q, active);
    const totalMinor = purchaseExactLineTotalMinor(
      q,
      unitCostMinor,
      draft.priceBasis === 'total' ? active : undefined,
    );
    return {
      quantityMicros: q,
      unitCostMinor,
      totalMinor,
      unitText: draft.priceBasis === 'unit' ? draft.price : formatPurchasePriceMinor(unitCostMinor),
      totalText:
        draft.priceBasis === 'total' ? draft.totalPrice : formatPurchasePriceMinor(totalMinor),
      ...(draft.priceBasis === 'total' ? { totalCostMinor: active } : {}),
    };
  } catch {
    return null;
  }
}
