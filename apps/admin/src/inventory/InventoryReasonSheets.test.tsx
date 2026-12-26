import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AdminInventoryItem } from '@tux/admin-contracts';
import { AdjustStockSheet } from './AdjustStockSheet';
import { RecordWasteSheet } from './RecordWasteSheet';

const item: AdminInventoryItem = {
  id: 'item',
  name: 'Beef',
  unitLabel: 'kg',
  trackingMode: 'RECIPE_TRACKED',
  active: true,
  definitionVersion: 1,
  lowStockThresholdMicros: null,
  conversions: [],
  onHandMicros: 1_000_000,
  availableMicros: 1_000_000,
  reservedMicros: 0,
  weightedUnitCostMinor: 12500,
  history: [],
};

describe('inventory movement forms without configured reason codes', () => {
  for (const [Sheet, label] of [
    [AdjustStockSheet, 'Adjustment reason'],
    [RecordWasteSheet, 'Waste reason'],
  ] as const) {
    it(`shows a required writable ${label} and optional Note`, () => {
      const markup = renderToStaticMarkup(
        <Sheet item={item} pending={false} onSubmit={() => {}} onCancel={() => {}} />,
      );
      expect(markup).toMatch(new RegExp(`<input[^>]*aria-label="${label}"[^>]*required`));
      expect(markup).not.toMatch(new RegExp(`<select[^>]*aria-label="${label}"`));
      expect(markup).toContain('maxLength="160"');
      expect(markup).not.toContain('Allow stock to go below zero');
      expect(markup).toMatch(/<textarea[^>]*maxLength="500"/);
    });
  }
});
