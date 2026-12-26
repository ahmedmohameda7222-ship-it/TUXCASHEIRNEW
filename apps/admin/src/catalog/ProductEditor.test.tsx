import type { CatalogJsonObject, CatalogProductDetail } from '@tux/admin-contracts';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Router } from 'wouter';

import {
  ProductEditor,
  formatEgpMinor,
  formatQuantityMicrosForInput,
  parseEgpToMinor,
  parseQuantityToMicros,
} from './ProductEditor';
import { buildProductAdvancedDraft, readProductAdvancedModel } from './catalogAdvancedDraft';

const fixtureProduct: CatalogProductDetail = {
  id: '11111111-1111-4111-8111-111111111111',
  shopId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  categoryId: '22222222-2222-4222-8222-222222222222',
  slug: 'classic-smash',
  name: 'Classic Smash',
  description: 'Single smashed burger',
  priceMinor: 1550,
  imageKey: 'products/classic-smash.png',
  family: 'burger',
  bestSeller: true,
  active: true,
  soldOut: false,
  isCombo: true,
  sortOrder: 10,
};

const advancedBundle: CatalogJsonObject = {
  snapshot: {
    products: [
      {
        id: fixtureProduct.id,
        shopId: fixtureProduct.shopId,
        name: fixtureProduct.name,
        active: true,
      },
      {
        id: '55555555-5555-4555-8555-555555555555',
        shopId: fixtureProduct.shopId,
        name: 'Water',
        active: true,
      },
    ],
    modifiers: [
      {
        id: '44444444-4444-4444-8444-444444444444',
        shopId: fixtureProduct.shopId,
        name: 'Bacon',
        priceMinor: 2000,
        active: true,
        sortOrder: 0,
      },
    ],
    productModifierLinks: [
      {
        shopId: fixtureProduct.shopId,
        productId: fixtureProduct.id,
        modifierId: '44444444-4444-4444-8444-444444444444',
        maxQuantity: 2,
        sortOrder: 0,
      },
    ],
    comboBeverageOptions: [
      {
        shopId: fixtureProduct.shopId,
        comboProductId: fixtureProduct.id,
        beverageProductId: '55555555-5555-4555-8555-555555555555',
        sortOrder: 0,
      },
    ],
    recipeLines: [
      {
        shopId: fixtureProduct.shopId,
        productId: fixtureProduct.id,
        inventoryItemId: '66666666-6666-4666-8666-666666666666',
        quantityMicros: 250000,
      },
    ],
  },
  inventoryItems: [
    {
      id: '66666666-6666-4666-8666-666666666666',
      shopId: fixtureProduct.shopId,
      name: 'Meat',
      unitLabel: 'g',
      trackingMode: 'RECIPE_TRACKED',
      active: true,
    },
  ],
};

function renderEditor(element: ReactElement): string {
  return renderToStaticMarkup(<Router ssrPath="/catalog/products">{element}</Router>);
}

describe('ProductEditor', () => {
  it('exposes recipe, extras and combo relationships directly, without old draft controls', () => {
    const html = renderEditor(
      <ProductEditor
        product={fixtureProduct}
        canEdit
        canPrice
        advancedBundle={advancedBundle}
        onPublish={vi.fn()}
      />,
    );
    for (const text of [
      'Price (EGP)',
      'Recipe',
      'Extras',
      'Combo Options',
      'Bacon',
      'Max quantity',
      'Water',
      'Meat',
      'Publish',
    ])
      expect(html).toContain(text);
    for (const text of [
      'Shop Overrides',
      'Open version history',
      'Save draft',
      'DRAFT ONLY',
      'Danger zone',
    ])
      expect(html).not.toContain(text);
  });

  it('C3 zero quantity unlinks an inventory recipe and untouched micros stay exact', () => {
    const model = readProductAdvancedModel(advancedBundle, fixtureProduct.id);
    const recipeState = { '66666666-6666-4666-8666-666666666666': '0' };
    const removed = buildProductAdvancedDraft({
      shopId: fixtureProduct.shopId,
      productId: fixtureProduct.id,
      model,
      modifierState: {},
      comboState: {},
      recipeState,
    });
    expect(removed.recipeLines).toEqual([]);
    expect(
      buildProductAdvancedDraft({
        shopId: fixtureProduct.shopId,
        productId: fixtureProduct.id,
        model,
        modifierState: {},
        comboState: {},
        recipeState: { '66666666-6666-4666-8666-666666666666': '0.000' },
      }).recipeLines,
    ).toEqual([]);

    const unchanged = buildProductAdvancedDraft({
      shopId: fixtureProduct.shopId,
      productId: fixtureProduct.id,
      model,
      modifierState: {},
      comboState: {},
      recipeState: {},
    });
    expect(unchanged.recipeLines).toEqual([
      {
        shopId: fixtureProduct.shopId,
        productId: fixtureProduct.id,
        inventoryItemId: '66666666-6666-4666-8666-666666666666',
        quantityMicros: 250_000,
      },
    ]);
  });

  it('keeps pricing read-only without catalog.pricing', () => {
    const html = renderEditor(
      <ProductEditor product={fixtureProduct} canEdit canPrice={false} onPublish={vi.fn()} />,
    );
    expect(html).toContain('data-catalog-price-readonly="true"');
    expect(html).toContain('15.50');
  });

  it('uses available/sold out status and an explicit, separate delete action', () => {
    const html = renderEditor(
      <ProductEditor
        product={fixtureProduct}
        canEdit
        canPrice
        advancedBundle={advancedBundle}
        onPublish={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    for (const text of ['Available', 'Sold out', 'Delete product', 'Publish'])
      expect(html).toContain(text);
    expect(html).not.toContain('Archived');
    expect(html).not.toContain('Danger zone');
  });

  it('keeps raw image keys and tenant identifiers out of customer-facing labels', () => {
    const html = renderEditor(
      <ProductEditor product={fixtureProduct} canEdit canPrice onPublish={vi.fn()} />,
    );
    expect(html).toContain('Product photo');
    expect(html).not.toContain('Image object key');
    expect(html).not.toContain(fixtureProduct.imageKey!);
    expect(html).not.toContain(fixtureProduct.shopId);
  });

  it('converts displayed EGP values to integer minor units without float drift', () => {
    expect(formatEgpMinor(1550)).toBe('15.50');
    expect(parseEgpToMinor('15.50')).toBe(1550);
    expect(parseEgpToMinor('15.5')).toBe(1550);
    expect(() => parseEgpToMinor('-1')).toThrow(/invalid_price/);
    expect(() => parseEgpToMinor('12.345')).toThrow(/invalid_price/);
  });

  it('converts recipe quantities at the storage boundary without exposing micros', () => {
    expect(formatQuantityMicrosForInput(250_000)).toBe('0.25');
    expect(formatQuantityMicrosForInput(1_250_000)).toBe('1.25');
    expect(parseQuantityToMicros('0.250')).toBe(250_000);
    expect(parseQuantityToMicros('1.25')).toBe(1_250_000);
    expect(() => parseQuantityToMicros('0')).toThrow(/invalid_recipe_quantity/);
    expect(() => parseQuantityToMicros('0.0000001')).toThrow(/invalid_recipe_quantity/);
  });

  it('serializes advanced control state into canonical catalog relations', () => {
    const model = readProductAdvancedModel(advancedBundle, fixtureProduct.id);
    expect(
      buildProductAdvancedDraft({
        shopId: fixtureProduct.shopId,
        productId: fixtureProduct.id,
        model,
        modifierState: {
          '44444444-4444-4444-8444-444444444444': { linked: true, maxQuantity: '3' },
        },
        comboState: { '55555555-5555-4555-8555-555555555555': true },
        recipeState: { '66666666-6666-4666-8666-666666666666': '0.5' },
      }),
    ).toEqual({
      modifierLinks: [
        {
          shopId: fixtureProduct.shopId,
          productId: fixtureProduct.id,
          modifierId: '44444444-4444-4444-8444-444444444444',
          maxQuantity: 3,
          sortOrder: 0,
        },
      ],
      comboBeverageOptions: [
        {
          shopId: fixtureProduct.shopId,
          comboProductId: fixtureProduct.id,
          beverageProductId: '55555555-5555-4555-8555-555555555555',
          sortOrder: 0,
        },
      ],
      recipeLines: [
        {
          shopId: fixtureProduct.shopId,
          productId: fixtureProduct.id,
          inventoryItemId: '66666666-6666-4666-8666-666666666666',
          quantityMicros: 500000,
        },
      ],
    });
  });

  // Scoped relation merging is now exercised by the actual PostgreSQL direct publication fixture.
});
