import { describe, expect, it, vi } from 'vitest';
import { createSupabaseCatalogStore } from './catalogService';
import type { AdminSupabaseClient } from '../supabaseAdmin';

function fixture(versions: number[]) {
  const select = vi.fn(async (table: string, query: URLSearchParams) => {
    if (table === 'catalog_publish_versions' && query.get('select') === 'publish_version') {
      return [{ publish_version: versions.shift() ?? 11 }];
    }
    if (table === 'catalog_publish_versions')
      return [
        {
          bundle_json: {
            snapshot: {
              shopId: 'shop',
              products: [],
              modifiers: [],
              productModifierLinks: [],
              comboBeverageOptions: [],
            },
          },
        },
      ];
    return [];
  });
  return createSupabaseCatalogStore({ select } as unknown as AdminSupabaseClient);
}
describe('Catalog reads use one confirmed publish revision', () => {
  it('rejects a workspace where a concurrent publication crossed the read', async () => {
    await expect(fixture([10, 11]).loadWorkspace('shop', 'business')).rejects.toMatchObject({
      code: 'catalog_changed_during_read',
    });
  });
  it('returns a consistent revision on an advanced read', async () => {
    await expect(fixture([11, 11]).loadAdvanced!('shop', 'business')).resolves.toMatchObject({
      currentPublishVersion: 11,
      snapshot: { shopId: 'shop' },
    });
  });
  it('rejects advanced data read across a publication rather than combining two revisions', async () => {
    await expect(fixture([10, 11]).loadAdvanced!('shop', 'business')).rejects.toMatchObject({
      code: 'catalog_changed_during_read',
    });
  });
});

it('only requests old unpublished drafts for the recovery entry, not recent completed publications', async () => {
  const select = vi.fn(async (table: string, query: URLSearchParams) => {
    if (table === 'catalog_publish_versions') return [{ publish_version: 11 }];
    if (table === 'catalog_drafts') expect(query.get('status')).toBe('eq.DRAFT');
    return [];
  });
  const store = createSupabaseCatalogStore({ select } as unknown as AdminSupabaseClient);
  await store.loadWorkspace('shop', 'business');
  expect(select).toHaveBeenCalledWith('catalog_drafts', expect.any(URLSearchParams));
});
it('returns inventory cost only when authorized and scopes its source to the selected shop', async () => {
  const select = vi.fn(async (table: string, query: URLSearchParams) => {
    if (table === 'catalog_publish_versions' && query.get('select') === 'publish_version')
      return [{ publish_version: 11 }];
    if (table === 'catalog_publish_versions')
      return [
        {
          bundle_json: {
            snapshot: {
              shopId: 'shop',
              modifiers: [],
              productModifierLinks: [],
              comboBeverageOptions: [],
            },
          },
        },
      ];
    if (table === 'inventory_items')
      return [
        {
          id: 'i',
          shop_id: 'shop',
          name: 'Beef',
          unit_label: 'g',
          active: true,
          tracking_mode: 'RECIPE_TRACKED',
        },
      ];
    if (table === 'inventory_unit_conversions') {
      expect(query.get('shop_id')).toBe('eq.shop');
      return Number(query.get('offset') ?? 0) === 0
        ? [
            {
              inventory_item_id: 'i',
              purchase_unit_label: 'box',
              base_micros_per_purchase_unit: '2000000000',
            },
          ]
        : [];
    }
    if (table === 'inventory_cost_state') {
      expect(query.get('shop_id')).toBe('eq.shop');
      return [{ inventory_item_id: 'i', weighted_unit_cost_minor: '2.5' }];
    }
    return [];
  });
  const store = createSupabaseCatalogStore({ select } as unknown as AdminSupabaseClient);
  const hidden = await store.loadAdvanced!('shop', 'business', false);
  expect(hidden.inventoryItems).toEqual([
    expect.not.objectContaining({ weightedUnitCostMinor: expect.anything() }),
  ]);
  expect(select.mock.calls.some(([table]) => table === 'inventory_cost_state')).toBe(false);
  const visible = await store.loadAdvanced!('shop', 'business', true);
  expect(visible.inventoryItems).toEqual([
    expect.objectContaining({
      weightedUnitCostMinor: 2.5,
      unitOptions: [
        { label: 'g', baseMicrosPerUnit: 1000000 },
        { label: 'kg', baseMicrosPerUnit: 1000000000 },
        { label: 'box', baseMicrosPerUnit: 2000000000 },
      ],
    }),
  ]);
});

it('never represents a missing published catalog snapshot as a new empty catalog', async () => {
  const select = vi.fn(async (table: string, query: URLSearchParams) => {
    if (table === 'catalog_publish_versions' && query.get('select') === 'publish_version')
      return [{ publish_version: 11 }];
    if (table === 'catalog_publish_versions') return [];
    return [];
  });
  const store = createSupabaseCatalogStore({ select } as unknown as AdminSupabaseClient);
  await expect(store.loadAdvanced!('shop', 'business')).rejects.toMatchObject({
    code: 'backend_contract_invalid',
  });
});

for (const missing of ['modifiers', 'productModifierLinks', 'comboBeverageOptions']) {
  it(`rejects a published snapshot missing ${missing}`, async () => {
    const snapshot: Record<string, unknown> = {
      shopId: 'shop',
      modifiers: [],
      productModifierLinks: [],
      comboBeverageOptions: [],
    };
    delete snapshot[missing];
    const select = vi.fn(async (table: string, query: URLSearchParams) => {
      if (table === 'catalog_publish_versions' && query.get('select') === 'publish_version')
        return [{ publish_version: 11 }];
      if (table === 'catalog_publish_versions') return [{ bundle_json: { snapshot } }];
      return [];
    });
    await expect(
      createSupabaseCatalogStore({ select } as unknown as AdminSupabaseClient).loadAdvanced!(
        'shop',
        'business',
      ),
    ).rejects.toMatchObject({ code: 'backend_contract_invalid' });
  });
}

it('keeps the legitimate empty never-published restaurant editable', async () => {
  const select = vi.fn(async () => []);
  await expect(
    createSupabaseCatalogStore({ select } as unknown as AdminSupabaseClient).loadAdvanced!(
      'shop',
      'business',
    ),
  ).resolves.toMatchObject({
    currentPublishVersion: 0,
    snapshot: {
      shopId: 'shop',
      modifiers: [],
      productModifierLinks: [],
      comboBeverageOptions: [],
      recipeLines: [],
    },
  });
});
