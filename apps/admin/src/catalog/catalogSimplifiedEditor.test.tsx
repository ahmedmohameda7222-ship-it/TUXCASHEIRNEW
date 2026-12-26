import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ProductEditor } from './ProductEditor';
import type { CatalogProductDetail, CatalogJsonObject } from '@tux/admin-contracts';
const product: CatalogProductDetail = {
  id: 'p',
  shopId: 's',
  categoryId: 'c',
  slug: null,
  name: 'Burger',
  description: null,
  priceMinor: 15000,
  imageKey: null,
  family: 'TUX',
  bestSeller: false,
  active: true,
  soldOut: false,
  isCombo: false,
  sortOrder: 0,
};
const bundle: CatalogJsonObject = {
  snapshot: {
    products: [],
    modifiers: [],
    recipeLines: [
      { productId: 'p', shopId: 's', inventoryItemId: 'used', quantityMicros: 150000000 },
    ],
    comboBeverageOptions: [],
    productModifierLinks: [],
  },
  inventoryItems: [
    {
      id: 'used',
      shopId: 's',
      name: 'Beef',
      active: true,
      unitLabel: 'g',
      trackingMode: 'RECIPE_TRACKED',
    },
    {
      id: 'other',
      shopId: 's',
      name: 'Potatoes',
      active: true,
      unitLabel: 'g',
      trackingMode: 'RECIPE_TRACKED',
    },
  ],
};
describe('simplified product editor', () => {
  it('presents a single Publish action and no archive duplication or draft UI', () => {
    const html = renderToStaticMarkup(
      <ProductEditor
        product={product}
        canEdit
        canPrice
        advancedBundle={bundle}
        onPublish={vi.fn()}
      />,
    );
    expect(html).toContain('>Publish<');
    expect(html).not.toContain('Save draft');
    expect(html).not.toContain('Shop Overrides');
    expect(html).not.toContain('Danger zone');
    expect(html).toContain('Availability');
  });
  it('renders only the linked ingredient quantity with an explicit add ingredient affordance', () => {
    const html = renderToStaticMarkup(
      <ProductEditor
        product={product}
        canEdit
        canPrice
        advancedBundle={bundle}
        onPublish={vi.fn()}
      />,
    );
    expect(html).toContain('Beef quantity in g');
    expect(html).toContain('Beef unit');
    expect(html).toContain('value="kg"');
    expect(html).not.toContain('Potatoes quantity in g');
    expect(html).toContain('Add ingredient');
  });
});

import { buildProductAdvancedDraft, readProductAdvancedModel } from './catalogAdvancedDraft';
it('rejects a cleared linked ingredient quantity without silently deleting the ingredient', () => {
  const model = readProductAdvancedModel(bundle, product.id);
  const input = {
    shopId: product.shopId,
    productId: product.id,
    model,
    modifierState: {},
    comboState: {},
  };
  expect(() => buildProductAdvancedDraft({ ...input, recipeState: { used: '' } })).toThrow(
    'invalid_recipe_quantity',
  );
  expect(() => buildProductAdvancedDraft({ ...input, recipeState: { other: '' } })).toThrow(
    'invalid_recipe_quantity',
  );
  expect(
    buildProductAdvancedDraft({ ...input, recipeState: { used: '0' } }).recipeLines,
  ).toHaveLength(0);
});
