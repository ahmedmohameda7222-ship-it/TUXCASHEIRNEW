import { describe, expect, it } from 'vitest';
import { catalogCommandSchema } from '../../api/admin/catalog';
const shopId = '10000000-0000-4000-8000-000000000001';
const productId = '10000000-0000-4000-8000-000000000002';
const categoryId = '10000000-0000-4000-8000-000000000003';
const commandId = '10000000-0000-4000-8000-000000000004';
const base = { type: 'publish.direct', shopId, expectedVersion: 4, commandId };
const product = {
  id: productId,
  shopId,
  categoryId,
  slug: 'burger',
  name: 'Burger',
  description: null,
  priceMinor: 15000,
  imageKey: null,
  family: 'TUX',
  bestSeller: false,
  active: true,
  soldOut: false,
  isCombo: false,
  sortOrder: 10,
};
describe('direct Catalog publish contract', () => {
  it('accepts a single scoped product with optional recipe links', () => {
    expect(
      catalogCommandSchema.safeParse({
        ...base,
        patch: {
          kind: 'product',
          create: false,
          product,
          advanced: { modifierLinks: [], comboBeverageOptions: [], recipeLines: [] },
        },
      }).success,
    ).toBe(true);
  });
  it('preserves canonical imported PostgreSQL IDs without accepting malformed identifiers', () => {
    const legacy = '10000000-0000-0000-0000-000000000022';
    const patch = { kind: 'product', create: false, product: { ...product, id: legacy } };
    expect(catalogCommandSchema.safeParse({ ...base, patch }).success).toBe(true);
    expect(
      catalogCommandSchema.safeParse({
        ...base,
        patch: { ...patch, product: { ...patch.product, id: legacy.slice(0, -1) + 'g' } },
      }).success,
    ).toBe(false);
  });
  it('keeps the legacy draft record string-keyed and strict without enabling retired execution', () => {
    const draft = { type: 'draft.save', draftId: commandId, shopId, expectedDraftRevision: 1 };
    const record = { kind: 'bundle.replace', bundleJson: { arbitrary: { nested: [1, null] } } };
    expect(catalogCommandSchema.safeParse({ ...draft, changes: [record] }).success).toBe(true);
    expect(
      catalogCommandSchema.safeParse({ ...draft, changes: [{ ...record, bundleJson: [] }] })
        .success,
    ).toBe(false);
    expect(
      catalogCommandSchema.safeParse({ ...draft, changes: [{ ...record, extra: true }] }).success,
    ).toBe(false);
  });
  it('rejects a full arbitrary replacement and wrong scoped product', () => {
    expect(
      catalogCommandSchema.safeParse({ ...base, patch: { kind: 'bundle.replace', bundleJson: {} } })
        .success,
    ).toBe(false);
    expect(
      catalogCommandSchema.safeParse({
        ...base,
        patch: { kind: 'product', create: false, product: { ...product, shopId: categoryId } },
      }).success,
    ).toBe(false);
  });
  it('rejects a recipe for a different product or duplicate ingredient', () => {
    const r = { shopId, productId, inventoryItemId: categoryId, quantityMicros: 1000000 };
    for (const recipeLines of [[{ ...r, productId: categoryId }], [r, r]]) {
      expect(
        catalogCommandSchema.safeParse({
          ...base,
          patch: {
            kind: 'product',
            create: false,
            product,
            advanced: { modifierLinks: [], comboBeverageOptions: [], recipeLines },
          },
        }).success,
      ).toBe(false);
    }
  });
  it('accepts category and extra definitions and a complete unique order', () => {
    expect(
      catalogCommandSchema.safeParse({
        ...base,
        patch: {
          kind: 'category',
          create: true,
          definition: {
            id: categoryId,
            shopId,
            slug: 'new',
            name: 'New',
            description: null,
            sortOrder: 10,
            active: true,
          },
        },
      }).success,
    ).toBe(true);
    expect(
      catalogCommandSchema.safeParse({
        ...base,
        patch: {
          kind: 'modifier',
          create: true,
          definition: {
            id: categoryId,
            shopId,
            name: 'Extra',
            priceMinor: 500,
            sortOrder: 10,
            active: true,
          },
        },
      }).success,
    ).toBe(true);
    expect(
      catalogCommandSchema.safeParse({
        ...base,
        patch: { kind: 'reorder', collection: 'products', categoryId, orderedIds: [productId] },
      }).success,
    ).toBe(true);
    expect(
      catalogCommandSchema.safeParse({
        ...base,
        patch: {
          kind: 'reorder',
          collection: 'products',
          categoryId,
          orderedIds: [productId, productId],
        },
      }).success,
    ).toBe(false);
  });
});
