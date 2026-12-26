import { describe, expect, it } from 'vitest';
import { catalogGroups } from './CatalogPage';
import type { CatalogCategorySummary, CatalogProductDetail } from '@tux/admin-contracts';
const id = '11111111-1111-4111-8111-111111111111';
describe('Catalog current deletion presentation', () => {
  it('hides retired categories and never creates a group from a retired product', () => {
    const category = {
      id,
      shopId: id,
      name: 'Burgers',
      slug: 'burgers',
      active: true,
      description: null,
      sortOrder: 1,
    } satisfies CatalogCategorySummary;
    const formerCategory = { ...category, id: 'retired', active: false, name: 'Deleted' };
    const formerProduct: CatalogProductDetail = {
      id: 'p',
      shopId: id,
      name: 'Deleted',
      slug: null,
      categoryId: id,
      description: null,
      family: null,
      bestSeller: false,
      sortOrder: 1,
      active: false,
      soldOut: false,
      isCombo: false,
      priceMinor: 100,
      imageKey: null,
    };
    expect(catalogGroups([category, formerCategory], [formerProduct]).map((g) => g.label)).toEqual([
      'TUX Burger',
      'TUXIFY',
    ]);
  });
});
