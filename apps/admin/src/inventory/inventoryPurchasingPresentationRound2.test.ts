import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const inventoryDirectory = dirname(fileURLToPath(import.meta.url));
const purchasingDirectory = join(inventoryDirectory, '../purchasing');
const read = (directory: string, file: string) => readFileSync(join(directory, file), 'utf8');

describe('inventory and purchasing presentation', () => {
  it('uses focused dialogs for adjustments, waste, and purchase corrections', () => {
    expect(read(inventoryDirectory, 'AdjustStockSheet.tsx')).toContain('<AdminDialog');
    expect(read(inventoryDirectory, 'RecordWasteSheet.tsx')).toContain('<AdminDialog');
    expect(read(purchasingDirectory, 'DirectPurchaseDetail.tsx')).toContain('<AdminDialog');
  });

  it('keeps storage units, raw identifiers, and version metadata out of primary UI', () => {
    const visible = [
      read(inventoryDirectory, 'StocktakePage.tsx'),
      read(inventoryDirectory, 'VarianceReport.tsx'),
      read(purchasingDirectory, 'DirectPurchaseForm.tsx'),
      read(purchasingDirectory, 'DirectPurchaseDetail.tsx'),
    ].join('\n');
    expect(visible).not.toMatch(
      /Par micros|Minimum order micros|minor units|<dt>Version<\/dt>|slice\(0, 8\)/,
    );
    expect(read(purchasingDirectory, 'PurchasingPage.tsx')).not.toContain('Reorder suggestions');
  });

  it('supports search and progress in long stock counts and supplier lists', () => {
    expect(read(inventoryDirectory, 'StocktakePage.tsx')).toContain('Search items');
    expect(read(inventoryDirectory, 'StocktakePage.tsx')).toContain('counted');
    expect(read(purchasingDirectory, 'PurchaseContacts.tsx')).toContain('Search contacts');
  });
});
