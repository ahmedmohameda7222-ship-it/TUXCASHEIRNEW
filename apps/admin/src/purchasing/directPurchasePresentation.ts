import type {
  AdminPurchasingInventoryItem,
  CreateDirectPurchaseInput,
  DirectPurchase,
  DirectPurchaseLine,
  DirectPurchaseLineInput,
} from '@tux/admin-contracts';
import { convertInventoryMicros } from '@tux/domain';
import { formatPurchaseMoneyMinor } from './purchaseQuantity';

/** Search is always visible; count only the disclosed filter categories. */
export function appliedPurchaseFilterCount(filters: {
  status: string;
  supplier: string;
  item: string;
  from: string;
  to: string;
}): number {
  return (
    Number(filters.status !== 'all') +
    Number(filters.supplier !== 'all') +
    Number(filters.item !== 'all') +
    Number(Boolean(filters.from || filters.to))
  );
}

export function calculateDirectPurchaseTotal(lines: readonly DirectPurchaseLineInput[]): number {
  let total = 0n;
  for (const { quantityMicros, unitCostMinor } of lines) {
    if (
      !Number.isSafeInteger(quantityMicros) ||
      quantityMicros <= 0 ||
      !Number.isSafeInteger(unitCostMinor) ||
      unitCostMinor < 0
    ) {
      throw new Error('invalid_purchase_line');
    }
    total += (BigInt(quantityMicros) * BigInt(unitCostMinor) + 500000n) / 1000000n;
  }
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('purchase_total_overflow');
  return Number(total);
}

export function validateDirectPurchase(
  input: CreateDirectPurchaseInput,
  items: readonly AdminPurchasingInventoryItem[],
  owner: boolean,
): string | null {
  if (!input.lines.length || input.lines.length > 100) return 'Add between 1 and 100 items.';
  const seen = new Set<string>();
  for (const [index, line] of input.lines.entries()) {
    const item = items.find((entry) => entry.id === line.inventoryItemId);
    if (!item) return `Item ${index + 1}: select an existing inventory item.`;
    if (seen.has(item.id)) return `Item ${index + 1}: combine quantities for the same item.`;
    seen.add(item.id);
    const unit = item.purchaseUnits.find((entry) => entry.label === line.purchaseUnitLabel);
    if (!unit) return `Item ${index + 1}: select a compatible unit.`;
    if (!Number.isSafeInteger(line.quantityMicros) || line.quantityMicros <= 0)
      return `Item ${index + 1}: enter a positive quantity.`;
    if (convertInventoryMicros(line.quantityMicros, unit.baseMicrosPerPurchaseUnit) === null)
      return `Item ${index + 1}: quantity cannot be represented exactly in the stock unit.`;
    if (!Number.isSafeInteger(line.unitCostMinor) || line.unitCostMinor < 0)
      return `Item ${index + 1}: enter a valid unit price.`;
  }
  let total: number;
  try {
    total = calculateDirectPurchaseTotal(input.lines);
  } catch {
    return 'Purchase total is too large.';
  }
  if (
    !Number.isSafeInteger(input.paidAmountMinor) ||
    input.paidAmountMinor < 0 ||
    input.paidAmountMinor > total
  )
    return 'Paid amount must be between zero and the purchase total.';
  if (input.paidAmountMinor < total && !owner)
    return 'Only an owner can record a purchase on credit.';
  if (input.paidAmountMinor < total && !input.supplierId)
    return 'Select a supplier for a purchase on credit.';
  if (input.paidAmountMinor > 0 && !input.paidFrom) return 'Select where the payment came from.';
  if (input.paidAmountMinor === 0 && input.paidFrom !== null)
    return 'No payment source is needed for an unpaid purchase.';
  return null;
}

export type ItemPurchaseEntry = { purchase: DirectPurchase; line: DirectPurchaseLine };
export function itemPurchaseHistory(
  purchases: readonly DirectPurchase[],
  itemId: string,
): ItemPurchaseEntry[] {
  return purchases
    .flatMap((purchase) =>
      purchase.lines
        .filter((line) => line.inventoryItemId === itemId)
        .map((line) => ({ purchase, line })),
    )
    .sort(
      (a, b) =>
        b.purchase.createdAt.localeCompare(a.purchase.createdAt) ||
        b.purchase.id.localeCompare(a.purchase.id),
    );
}

export function itemPriceChange(history: readonly ItemPurchaseEntry[]) {
  const valid = history.filter(
    ({ purchase, line }) =>
      purchase.status === 'RECORDED' &&
      Number.isFinite(line.baseUnitCostMinor) &&
      line.baseUnitCostMinor >= 0,
  );
  const recent = valid[0];
  const previous = valid.find(
    (entry, index) => index > 0 && entry.line.unitLabel === recent?.line.unitLabel,
  );
  const latest = recent?.line.baseUnitCostMinor ?? null;
  const previousCost = previous?.line.baseUnitCostMinor ?? null;
  return {
    latest,
    previous: previousCost,
    unit: recent?.line.unitLabel ?? null,
    percentage:
      latest !== null && previousCost !== null && previousCost > 0
        ? Math.round(((latest - previousCost) / previousCost) * 1000) / 10
        : null,
  };
}

export function paymentLabel(purchase: DirectPurchase): string {
  if (purchase.status === 'CANCELLED') return 'Cancelled';
  if (
    purchase.paymentKnown === false ||
    purchase.paidMinor === null ||
    purchase.outstandingMinor === null
  )
    return 'Payment unknown';
  if (purchase.outstandingMinor === 0) return 'Paid';
  return purchase.paidMinor > 0 ? 'Partially paid' : 'Unpaid';
}

export function paymentStatusClass(purchase: DirectPurchase): string {
  switch (paymentLabel(purchase)) {
    case 'Cancelled':
      return 'is-cancelled';
    case 'Paid':
      return 'is-paid';
    case 'Unpaid':
    case 'Partially paid':
      return 'is-due';
    default:
      return '';
  }
}

export function purchaseMoney(minor: number | null): string {
  if (minor === null || !Number.isFinite(minor)) return '—';
  if (Number.isSafeInteger(minor))
    return `${minor < 0 ? '−' : ''}EGP ${formatPurchaseMoneyMinor(Math.abs(minor))}`;
  return new Intl.NumberFormat('en-EG', {
    style: 'currency',
    currency: 'EGP',
    maximumFractionDigits: 6,
  }).format(minor / 100);
}

export function purchaseDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : new Intl.DateTimeFormat('en-GB', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Africa/Cairo',
      }).format(date);
}

export function purchaseReference(purchase: DirectPurchase) {
  return purchase.reference || `PUR-${purchase.id.slice(0, 8).toUpperCase()}`;
}

/** Round each line cumulatively so a full return reverses the original rounded cost. */
export function calculateDirectReturn(
  purchase: DirectPurchase,
  lines: readonly { lineId: string; quantityMicros: number }[],
): { returnMinor: number; refundMinor: number } {
  if (
    purchase.status === 'CANCELLED' ||
    purchase.legacy ||
    purchase.outstandingMinor === null ||
    purchase.paidMinor === null ||
    !lines.length
  )
    throw Error('return_not_available');
  let returned = 0n;
  const seen = new Set<string>();
  const round = (quantity: number, cost: number) =>
    (BigInt(quantity) * BigInt(cost) + 500000n) / 1000000n;
  for (const entry of lines) {
    const line = purchase.lines.find((l) => l.id === entry.lineId);
    if (
      !line ||
      seen.has(line.id) ||
      !Number.isSafeInteger(entry.quantityMicros) ||
      entry.quantityMicros <= 0
    )
      throw Error('return_line_invalid');
    seen.add(line.id);
    const previous = line.returnedQuantityMicros ?? 0;
    if (
      previous + entry.quantityMicros > line.quantityMicros ||
      convertInventoryMicros(entry.quantityMicros, line.baseMicrosPerPurchaseUnit) === null
    )
      throw Error('return_quantity_invalid');
    returned +=
      round(previous + entry.quantityMicros, line.unitCostMinor) -
      round(previous, line.unitCostMinor);
  }
  if (returned < 0n || returned > BigInt(Number.MAX_SAFE_INTEGER))
    throw Error('return_total_invalid');
  const returnMinor = Number(returned);
  return { returnMinor, refundMinor: Math.max(0, returnMinor - purchase.outstandingMinor) };
}
