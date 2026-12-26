import { describe, expect, it } from 'vitest';
import { catalogDefinitionsFromBundle } from './catalogDefinitionsDraft';

const bundle = {
  snapshot: {
    categories: [
      {
        id: 'category-a',
        shopId: 'shop',
        slug: 'burgers',
        name: 'Burgers',
        description: null,
        active: true,
        sortOrder: 10,
      },
    ],
    products: [
      { id: 'product-a', shopId: 'shop', categoryId: 'category-a', name: 'Burger', active: true },
    ],
    modifiers: [
      {
        id: 'modifier-a',
        shopId: 'shop',
        name: 'Cheese',
        priceMinor: 100,
        active: true,
        sortOrder: 10,
      },
    ],
    productModifierLinks: [
      {
        shopId: 'shop',
        productId: 'product-a',
        modifierId: 'modifier-a',
        maxQuantity: 1,
        sortOrder: 10,
      },
    ],
    comboBeverageOptions: [],
    recipeLines: [],
  },
};

describe('catalog definition read model', () => {
  it('reads canonical categories and modifiers without mutating their associations', () => {
    const before = JSON.stringify(bundle);
    expect(catalogDefinitionsFromBundle(bundle, 'categories')).toEqual(bundle.snapshot.categories);
    expect(catalogDefinitionsFromBundle(bundle, 'modifiers')).toEqual(bundle.snapshot.modifiers);
    expect(JSON.stringify(bundle)).toBe(before);
  });
  it('rejects invalid snapshots and non-object entries', () => {
    expect(() => catalogDefinitionsFromBundle({ snapshot: null }, 'categories')).toThrow(
      'catalog_bundle_invalid',
    );
    expect(() =>
      catalogDefinitionsFromBundle({ snapshot: { modifiers: [null] } }, 'modifiers'),
    ).toThrow('catalog_bundle_invalid');
  });
});
