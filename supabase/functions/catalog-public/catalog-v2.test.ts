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

  it('only serves hours to opt-in clients, and hours-only changes update their ETag', async () => {
    const base = projection();
    const live = {
      ...base,
      shop: {
        ...base.shop,
        timezone: 'Africa/Cairo' as const,
        weeklyHours: [
          {
            serviceKind: 'OPEN' as const,
            dayOfWeek: 0,
            opensLocal: '19:54:50',
            closesLocal: '03:00:00',
            active: true,
          },
        ],
        specialHours: [],
      },
    };
    const old = await handleCatalogPublicRequest(request(2), store(live));
    const url = new URL(request(2).url);
    url.searchParams.set('includeHours', '1');
    const fresh = await handleCatalogPublicRequest(new Request(url), store(live));
    expect(old.status).toBe(200);
    expect((await old.json()).shop).toEqual(base.shop);
    expect(fresh.status).toBe(200);
    expect((await fresh.json()).shop).toEqual(live.shop);
    expect(old.headers.get('etag')).not.toBe(fresh.headers.get('etag'));
    const edited = {
      ...live,
      shop: { ...live.shop, weeklyHours: [{ ...live.shop.weeklyHours[0]!, closesLocal: '04:00' }] },
    };
    const changed = await handleCatalogPublicRequest(
      new Request(url, { headers: { 'if-none-match': fresh.headers.get('etag')! } }),
      store(edited),
    );
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(fresh.headers.get('etag'));
    expect((await changed.json()).shop.weeklyHours[0].closesLocal).toBe('04:00');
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

describe('public catalog conditional revalidation', () => {
  it('returns a bodyless 304 only after validating current same-shop same-schema public revision', async () => {
    const first = await handleCatalogPublicRequest(request(2), store(projection()));
    const tag = first.headers.get('etag')!;
    expect(first.status).toBe(200);
    expect((await first.text()).length).toBeGreaterThan(0);
    let checks = 0;
    const current = store(projection());
    const checked: V2Store = {
      ...current,
      getShop: async (id) => {
        checks++;
        return current.getShop(id);
      },
      getPublishedOrderingProjection: async (id) => {
        checks++;
        return current.getPublishedOrderingProjection(id);
      },
    };
    const conditional = (version: number, header: string) =>
      new Request(request(version), { headers: { 'If-None-Match': header } });
    for (const header of [tag, `W/${tag}`, `"unrelated", W/${tag}`, '*']) {
      const unchanged = await handleCatalogPublicRequest(conditional(2, header), checked);
      expect(unchanged.status).toBe(304);
      expect(await unchanged.text()).toBe('');
      expect(unchanged.headers.get('etag')).toBe(tag);
      expect(unchanged.headers.get('cache-control')).toBe(first.headers.get('cache-control'));
      expect(unchanged.headers.get('access-control-allow-origin')).toBe('*');
      expect(unchanged.headers.get('access-control-expose-headers')).toContain('etag');
    }
    expect(checks).toBe(8);
    const changed = await handleCatalogPublicRequest(conditional(2, tag), store(projection(9900)));
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(tag);
    expect(await changed.json()).toMatchObject({ ordering: { minimumOrderMinor: 9900 } });
    expect((await handleCatalogPublicRequest(conditional(1, tag), current)).status).toBe(200);
    expect(
      (
        await handleCatalogPublicRequest(conditional(2, tag), {
          ...current,
          getShop: async () => null,
        })
      ).status,
    ).toBe(404);
    expect((await handleCatalogPublicRequest(conditional(2, tag), store(null))).status).toBe(503);
    expect((await handleCatalogPublicRequest(conditional(2, 'invalid'), current)).status).toBe(200);
  });
});
