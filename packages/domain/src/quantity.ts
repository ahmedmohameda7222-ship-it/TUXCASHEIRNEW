import { brandValue, type Brand } from './brand.ts';
import { DomainInvariantError } from './errors.ts';

export const STOCK_QUANTITY_SCALE = 1_000_000;

export type StockQuantityMicros = Brand<number, 'StockQuantityMicros'>;

export function stockQuantityMicros(value: number): StockQuantityMicros {
  if (!Number.isSafeInteger(value)) {
    throw new DomainInvariantError(
      `Stock quantity micro-units must be a safe integer, received ${value}.`,
    );
  }

  return brandValue<number, 'StockQuantityMicros'>(value);
}

export function wholeStockUnits(units: number): StockQuantityMicros {
  if (!Number.isSafeInteger(units)) {
    throw new DomainInvariantError(`Whole stock units must be a safe integer, received ${units}.`);
  }

  return stockQuantityMicros(units * STOCK_QUANTITY_SCALE);
}

export function addStockQuantities(...values: readonly StockQuantityMicros[]): StockQuantityMicros {
  return values.reduce<StockQuantityMicros>(
    (total, value) => stockQuantityMicros(total + value),
    stockQuantityMicros(0),
  );
}
export type InventoryStatus =
  'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK' | 'UNCONFIGURED' | 'ARCHIVED';

/** Compare exact available quantity, including outstanding reservations, in base micro-units. */
export function inventoryStatus(item: {
  active: boolean;
  availableMicros: number;
  lowStockThresholdMicros?: number | null;
}): InventoryStatus {
  if (!item.active) return 'ARCHIVED';
  if (item.availableMicros <= 0) return 'OUT_OF_STOCK';
  if (item.lowStockThresholdMicros == null) return 'UNCONFIGURED';
  return item.availableMicros <= item.lowStockThresholdMicros ? 'LOW_STOCK' : 'IN_STOCK';
}
