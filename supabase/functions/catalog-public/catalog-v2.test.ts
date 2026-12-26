import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { handleCatalogPublicRequest, type PublicCatalogStore } from './catalog';
import type { PublishedPublicOrderingProjection } from './published-ordering';

const SHOP_ID = '11111111-1111-4111-8111-111111111111';

function projection(minimumOrderMinor = 3000): PublishedPublicOrderingProjection {
  return {
    shop: {
      displayName: 'TUX Maadi',
      address: 'Road 9, Maadi',
      phone: '+201000000000',
      latitude: 29.9602,
      longitude: 31.2569,
    },
    ordering: {
      available: true,
      temporaryClosed: false,
      onlineOrdersPaused: false,
      minimumOrderMinor,
      fulfillmentPreferences: ['PICKUP', 'DELIVERY'],
      paymentPreferences: ['CASH', 'INSTAPAY', 'MIXED'],
    },
  };
}

type V2Store = PublicCatalogStore & {
  readonly getPublishedOrderingProjection: (
    shopId: string,
  ) => Promise<PublishedPublicOrderingProjection | null>;
};

function store(publicProjection: PublishedPublicOrderingProjection | null): V2Store {
  return {
    getShop: async (shopId) => ({ id: shopId, active: true }),
    listCategories: async () => [],
    listProducts: async () => [],
    listModifiers: async () => [],
    listProductModifierLinks: async () => [],
    listComboBeverageOptions: async () => [],
    resolveImageUrl: () => null,
    getPublishedOrderingProjection: async (shopId) =>
      shopId === SHOP_ID ? publicProjection : null,
  };
}

function request(schemaVersion?: number): Request {
  const url = new URL('https://menu.example.test/catalog-public');
  url.searchParams.set('shopId', SHOP_ID);
  if (schemaVersion !== undefined) url.searchParams.set('schemaVersion', String(schemaVersion));
  return new Request(url, { method: 'GET' });
}

describe('catalog-public V2 HTTP contract', () => {
  it('returns the customer-safe published ordering projection when V2 is requested', async () => {
    const response = await handleCatalogPublicRequest(request(2), store(projection()));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      schemaVersion: 2,
      shopId: SHOP_ID,
      shop: projection().shop,
      ordering: projection().ordering,
    });
    expect(JSON.stringify(body)).not.toContain('integrationReference');
    expect(response.headers.get('etag')).toBe(`\"${body.revision}\"`);
  });

  it('serves imported modifier identities without rewriting keys and rejects orphan relations', async () => {
    const categoryId = '22222222-2222-4222-8222-222222222222';
    const productId = '33333333-3333-4333-8333-333333333333';
    const modifierId = '12345678-9abc-0def-1234-56789abcdef0';
    const legacyStore: V2Store = {
      ...store(projection()),
      listCategories: async () => [
        {
          id: categoryId,
          shop_id: SHOP_ID,
          slug: 'burgers',
          name: 'Burgers',
          description: null,
          active: true,
          sort_order: 0,
        },
      ],
      listProducts: async () => [
        {
          id: productId,
          shop_id: SHOP_ID,
          category_id: categoryId,
          slug: 'burger',
          name: 'Burger',
          description: null,
          price_minor: 10000,
          image_key: null,
          family: null,
          best_seller: false,
          active: true,
          sold_out: false,
          is_combo: false,
          sort_order: 0,
        },
      ],
      listModifiers: async () => [
        {
          id: modifierId,
          shop_id: SHOP_ID,
          name: 'Cheese',
          price_minor: 1000,
          standalone_product_id: null,
          active: true,
          sort_order: 0,
        },
      ],
      listProductModifierLinks: async () => [
        {
          shop_id: SHOP_ID,
          product_id: productId,
          modifier_id: modifierId,
          max_quantity: 2,
          sort_order: 0,
        },
      ],
    };
    for (const version of [1, 2]) {
      const response = await handleCatalogPublicRequest(request(version), legacyStore);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.modifiers[0].id).toBe(modifierId);
      expect(body.productModifierLinks[0].modifierId).toBe(modifierId);
    }
    const orphan: V2Store = { ...legacyStore, listModifiers: async () => [] };
    expect((await handleCatalogPublicRequest(request(2), orphan)).status).toBe(503);
  });

  it('starts the ordering RPC without waiting for the catalog RPC to finish', async () => {
    let unblockCategories: (() => void) | undefined;
    const categoryGate = new Promise<void>((resolve) => {
      unblockCategories = resolve;
    });
    let orderingStarted = false;
    const baseStore = store(projection());
    const delayedStore: V2Store = {
      ...baseStore,
      listCategories: async () => {
        await categoryGate;
        return [];
      },
      getPublishedOrderingProjection: async () => {
        orderingStarted = true;
        return projection();
      },
    };
    const pending = handleCatalogPublicRequest(request(2), delayedStore);
    await Promise.resolve(); // let the authorized shop lookup complete
    try {
      expect(orderingStarted).toBe(true);
    } finally {
      unblockCategories?.();
      await pending; // never leave a request blocked after the assertion
    }
  });

  it('keeps the existing V1 response as the default for deployed clients', async () => {
    const response = await handleCatalogPublicRequest(request(), store(projection()));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.schemaVersion).toBe(1);
    expect(body).not.toHaveProperty('shop');
    expect(body).not.toHaveProperty('ordering');
  });

  it('changes the V2 revision and ETag when only published ordering policy changes', async () => {
    const first = await handleCatalogPublicRequest(request(2), store(projection(3000)));
    const second = await handleCatalogPublicRequest(request(2), store(projection(4500)));

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const firstBody = await first.json();
    const secondBody = await second.json();
    expect(firstBody.revision).not.toBe(secondBody.revision);
    expect(first.headers.get('etag')).not.toBe(second.headers.get('etag'));
  });

  it('fails closed when V2 has no immutable published ordering projection', async () => {
    const response = await handleCatalogPublicRequest(request(2), store(null));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      schemaVersion: 1,
      error: { code: 'catalog_unavailable' },
    });
  });

  it('wires the V2 store to the reviewed narrow public ordering RPC without replacing V1', () => {
    const indexSource = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');

    expect(indexSource).toContain("client.rpc('read_catalog_public_v1'");
    expect(indexSource).toContain("client.rpc('read_catalog_public_ordering_v2'");
    expect(indexSource).toContain('getPublishedOrderingProjection');
    expect(indexSource).not.toContain('operations_configuration_snapshots');
    expect(indexSource).not.toContain('bundle_json');
  });
});
