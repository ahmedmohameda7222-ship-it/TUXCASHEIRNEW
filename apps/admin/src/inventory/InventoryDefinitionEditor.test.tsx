import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { InventoryDefinitionEditor } from './InventoryDefinitionEditor';

describe('inventory item management', () => {
  it('exposes a first-class add form with standard unit and tracking selection', () => {
    const html = renderToStaticMarkup(
      <InventoryDefinitionEditor
        item={null}
        allowOpeningStock
        pending={false}
        onCommand={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(html).toContain('Create inventory item');
    expect(html).toContain('Inventory unit');
    expect(html).toContain('value="kg"');
    expect(html).toContain('value="ml"');
    for (const unit of [
      'dozen',
      'half dozen',
      'bag',
      'can',
      'sheet',
      'roll',
      'box',
      'carton',
      'bottle',
      'pack',
      'sachet',
      'portion',
      'slice',
    ]) {
      expect(html).toContain(`value="${unit}"`);
    }
    expect(html).toContain('Custom unit');
    expect(html).not.toContain('tonne');
    expect(html).toContain('Tracking mode');
    expect(html).toContain('Low-stock limit');
    expect(html).toContain('Alerts at or below the limit');
    expect(html).toContain('Zero available means out of stock');
    expect(html).toContain('Opening stock (optional)');
    expect(html).toContain('Opening quantity');
    expect(html).toContain('Opening unit cost');
    expect(html).toContain('does not create a cash expense');
  });
  it('keeps the existing item editor simple without packaging or archive controls', () => {
    const html = renderToStaticMarkup(
      <InventoryDefinitionEditor
        item={{
          id: 'item',
          name: 'Cheese',
          unitLabel: 'g',
          trackingMode: 'RECIPE_TRACKED',
          active: true,
          definitionVersion: 4,
          lowStockThresholdMicros: null,
          onHandMicros: 0,
          reservedMicros: 0,
          availableMicros: 0,
          weightedUnitCostMinor: 0,
          history: [],
          conversions: [
            {
              id: 'conversion',
              inventoryItemId: 'item',
              purchaseUnitLabel: 'kg',
              baseMicrosPerPurchaseUnit: 1_000_000_000,
              active: true,
              definitionVersion: 1,
            },
          ],
        }}
        pending={false}
        onCommand={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(html).toContain('Low-stock limit (g)');
    expect(html).not.toContain('Archive inventory item');
    expect(html).not.toContain('Opening stock');
    expect(html).not.toContain('Opening quantity');
    expect(html).not.toContain('Opening unit cost');
    expect(html).not.toContain('Purchase units');
    expect(html).not.toContain('Add purchase unit');
    expect(html).not.toContain('Add packaging');
    expect(html).not.toContain('Automatic units');
    expect(html).not.toContain('Packaging');
    expect(html).toContain('kg');
  });
});
