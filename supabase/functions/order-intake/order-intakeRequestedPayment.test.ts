import { describe, expect, it, vi } from 'vitest';
import {
  handleOrderIntakeRequest,
  type OnlineOrderCatalogAuthority,
  type OnlineOrderIntakeStore,
  type OnlineOrderPendingInsert,
  type OnlineOrderPublishedCheckoutAuthority,
  type OnlineOrderStoredRequest,
} from './order-intake';

const shopId = '11111111-1111-4111-8111-111111111111';
const categoryId = '22222222-2222-4222-8222-222222222222';
const productId = '33333333-3333-4333-8333-333333333333';
const idem = '44444444-4444-4444-8444-444444444444';
const token = 'a'.repeat(64);
const zeroProductId = '77777777-7777-4777-8777-777777777777';
const freeModifierId = '88888888-8888-4888-8888-888888888888';
const strict = { requireRequestedPaymentAllocation: true };
function request(overrides: Record<string, unknown> = {}) {
  return new Request('https://fixture.invalid/order-intake', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      schemaVersion: 1,
      shopId,
      idempotencyKey: idem,
      customer: { name: 'Test guest', phone: '01012345678', address: null },
      fulfillmentPreference: 'PICKUP',
      paymentPreference: 'MIXED',
      quotedTotalMinor: 22743,
      paymentAllocations: [
        { method: 'CASH', amountMinor: 10000 },
        { method: 'INSTAPAY', amountMinor: 12743 },
      ],
      items: [
        {
          productId,
          quantity: 1,
          addonProductIds: [],
          modifierSelections: [],
          comboBeverageProductId: null,
          note: null,
        },
      ],
      orderNote: null,
      ...overrides,
    }),
  });
}
function fixture(includeZeroProduct = false, paidCombo = false) {
  let price = 19000;
  let paused = false;
  let stored: OnlineOrderStoredRequest | null = null;
  const inserted: OnlineOrderPendingInsert[] = [];
  const authority = (): OnlineOrderPublishedCheckoutAuthority => ({
    shopId,
    configurationVersion: 1,
    settingsVersion: 1,
    lifecycleState: 'ACTIVE',
    temporaryClosed: false,
    onlineOrdersPaused: paused,
    minimumOrderMinor: 0,
    serviceChargeBps: 500,
    taxBps: 1400,
    requireCustomerPhone: false,
    orderTypes: [{ behavior: 'TAKE_AWAY', active: true }],
    paymentMethods: [
      {
        id: '55555555-5555-4555-8555-555555555555',
        displayName: 'Cash',
        logicType: 'CASH',
        active: true,
        channel: 'BOTH',
        integrationReference: null,
      },
      {
        id: '66666666-6666-4666-8666-666666666666',
        displayName: 'InstaPay',
        logicType: 'DIGITAL',
        active: true,
        channel: 'BOTH',
        integrationReference: 'INSTAPAY',
      },
    ],
  });
  const catalog = (): OnlineOrderCatalogAuthority => ({
    shop: { id: shopId, active: true },
    categories: [{ id: categoryId, shopId, active: true }],
    products: [
      {
        id: productId,
        categoryId,
        shopId,
        name: 'Burger',
        priceMinor: price,
        active: true,
        soldOut: false,
        isCombo: paidCombo,
      },
      ...(includeZeroProduct
        ? [
            {
              id: zeroProductId,
              categoryId,
              shopId,
              name: 'Unpriced Fries',
              priceMinor: 0,
              active: true,
              soldOut: false,
              isCombo: false,
            },
          ]
        : []),
    ],
    modifiers: includeZeroProduct
      ? [
          {
            id: freeModifierId,
            shopId,
            name: 'Complimentary sauce',
            priceMinor: 0,
            active: true,
            standaloneProductId: null,
          },
        ]
      : [],
    productModifierLinks: includeZeroProduct
      ? [{ productId, modifierId: freeModifierId, maxQuantity: 1 }]
      : [],
    comboBeverageOptions: paidCombo
      ? [{ comboProductId: productId, beverageProductId: zeroProductId }]
      : [],
  });
  const store: OnlineOrderIntakeStore = {
    loadCatalog: vi.fn(async () => catalog()),
    loadPublishedCheckoutAuthority: vi.fn(async () => authority()),
    findByIdempotency: vi.fn(async () => stored),
    insertPending: vi.fn(async (value) => {
      inserted.push(value);
      stored = {
        id: value.id,
        shopId,
        idempotencyKey: idem,
        requestSha256: value.requestSha256,
        customerAuthUserId: value.customerAuthUserId,
        status: 'PENDING',
      };
    }),
    readTrackingReceipt: vi.fn(async () => ({ orderNumber: 'ON-4', trackingToken: token })),
  };
  return {
    store,
    inserted,
    zeroBasePrice: () => {
      price = 0;
    },
    change: () => {
      price = 22000;
      paused = true;
    },
  };
}
describe('fresh customer quote and requested payment allocation', () => {
  it('requires contact independently of optional old shop policy and rejects legacy fresh pickup', async () => {
    const { store, inserted } = fixture();
    const missingPhone = await handleOrderIntakeRequest(
      request({ customer: { name: 'Test', phone: null, address: null } }),
      store,
      strict,
    );
    await expect(missingPhone.json()).resolves.toMatchObject({
      error: { code: 'customer_phone_required' },
    });
    expect(inserted).toHaveLength(0);
  });
  it.each(['CASH', 'INSTAPAY', 'MIXED'])(
    'returns a definite old-client rejection for fresh unquoted %s without inventing allocation',
    async (paymentPreference) => {
      const { store, inserted } = fixture();
      const old = await handleOrderIntakeRequest(
        request({ paymentPreference, quotedTotalMinor: undefined, paymentAllocations: undefined }),
        store,
        strict,
      );
      expect(old.status).toBe(409);
      await expect(old.json()).resolves.toMatchObject({
        error: { code: 'invalid_request', message: expect.stringContaining('Reload the menu') },
      });
      expect(inserted).toHaveLength(0);
      expect(store.loadCatalog).not.toHaveBeenCalled();
    },
  );
  it('rejects an incomplete modern quote at the strict request parser', async () => {
    const { store, inserted } = fixture();
    const partial = await handleOrderIntakeRequest(
      request({ paymentAllocations: undefined }),
      store,
      strict,
    );
    expect(partial.status).toBe(400);
    await expect(partial.json()).resolves.toMatchObject({
      error: { code: 'invalid_request' },
    });
    expect(inserted).toHaveLength(0);
  });
  it('keeps new public delivery disabled even when an exact quote is supplied', async () => {
    const { store, inserted } = fixture();
    const result = await handleOrderIntakeRequest(
      request({
        fulfillmentPreference: 'DELIVERY',
        customer: { name: 'Test', phone: '01012345678', address: 'Fixture address' },
      }),
      store,
      strict,
    );
    expect(result.status).toBe(409);
    await expect(result.json()).resolves.toMatchObject({
      error: { code: 'public_delivery_temporarily_disabled' },
    });
    expect(inserted).toHaveLength(0);
  });
  it('refuses a stale exact-looking quote, returns current trusted total, and inserts nothing', async () => {
    const { store, inserted } = fixture();
    const result = await handleOrderIntakeRequest(
      request({
        quotedTotalMinor: 22742,
        paymentAllocations: [
          { method: 'CASH', amountMinor: 10000 },
          { method: 'INSTAPAY', amountMinor: 12742 },
        ],
      }),
      store,
      strict,
    );
    expect(result.status).toBe(409);
    await expect(result.json()).resolves.toEqual({
      schemaVersion: 1,
      error: { code: 'quote_changed', currentTotalMinor: 22743 },
    });
    expect(inserted).toHaveLength(0);
  });
  it.each([
    [
      { method: 'CASH', amountMinor: 22743 },
      { method: 'INSTAPAY', amountMinor: 0 },
    ],
    [
      { method: 'CASH', amountMinor: 10000 },
      { method: 'CASH', amountMinor: 12743 },
    ],
    [
      { method: 'CASH', amountMinor: 10000 },
      { method: 'INSTAPAY', amountMinor: 12742 },
    ],
    [
      { method: 'CASH', amountMinor: 10000.25 },
      { method: 'INSTAPAY', amountMinor: 12742.75 },
    ],
  ])('refuses invalid split allocation %j / %j', async (...paymentAllocations) => {
    const { store, inserted } = fixture();
    const result = await handleOrderIntakeRequest(request({ paymentAllocations }), store, strict);
    expect(result.status).toBe(400);
    expect(inserted).toHaveLength(0);
  });
  it('pins exact requested split intent, replays receipt despite changed/paused authority, and rejects altered same key', async () => {
    const { store, inserted, change } = fixture();
    const result = await handleOrderIntakeRequest(request(), store, strict);
    expect(result.status).toBe(202);
    await expect(result.json()).resolves.toMatchObject({
      orderNumber: 'ON-4',
      trackingToken: token,
    });
    expect(inserted[0]).toMatchObject({
      requestedTotalMinor: 22743,
      paymentPreference: 'MIXED',
      paymentAllocations: [
        { method: 'CASH', amountMinor: 10000 },
        { method: 'INSTAPAY', amountMinor: 12743 },
      ],
      normalizedPhone: '01012345678',
      status: 'PENDING',
      acceptedOrderId: null,
    });
    expect(inserted[0]).not.toHaveProperty('payments');
    change();
    const replay = await handleOrderIntakeRequest(request(), store, strict);
    expect(replay.status).toBe(200);
    const changed = await handleOrderIntakeRequest(
      request({
        paymentAllocations: [
          { method: 'CASH', amountMinor: 11000 },
          { method: 'INSTAPAY', amountMinor: 11743 },
        ],
      }),
      store,
      strict,
    );
    expect(changed.status).toBe(409);
    await expect(changed.json()).resolves.toMatchObject({
      error: { code: 'idempotency_conflict' },
    });
    expect(inserted).toHaveLength(1);
  });
  it.each(['CASH', 'INSTAPAY'] as const)('accepts full %s as intent only', async (method) => {
    const { store, inserted } = fixture();
    const result = await handleOrderIntakeRequest(
      request({ paymentPreference: method, paymentAllocations: [{ method, amountMinor: 22743 }] }),
      store,
      strict,
    );
    expect(result.status).toBe(202);
    expect(inserted[0]?.paymentAllocations).toEqual([{ method, amountMinor: 22743 }]);
  });
  it('keeps already-created pre-feature guest request replayable without current contact/quote', async () => {
    const { store, inserted, change } = fixture();
    const legacy = {
      customer: { name: 'Old guest', phone: null, address: null },
      quotedTotalMinor: undefined,
      paymentAllocations: undefined,
    };
    expect((await handleOrderIntakeRequest(request(legacy), store)).status).toBe(202);
    change();
    expect((await handleOrderIntakeRequest(request(legacy), store, strict)).status).toBe(200);
    expect(inserted).toHaveLength(1);
  });
});
describe('customer rejection reason projection', () => {
  it('returns only safe customer-visible reason for rejected order', async () => {
    const status = {
      schemaVersion: 1,
      orderNumber: 'ON-4',
      status: 'REJECTED',
      updatedAt: '2026-12-27T15:00:00Z',
    };
    const call = (reason: unknown) =>
      handleOrderIntakeRequest(
        new Request('https://fixture.invalid/order-intake', {
          method: 'POST',
          body: JSON.stringify({ action: 'TRACK_ORDER', trackingToken: token }),
        }),
        {
          trackOnlineOrder: async () => ({ ...status, rejectionReason: reason }),
        } as OnlineOrderIntakeStore,
      );
    const allowed = await call('Sorry, this item is sold out.');
    expect(allowed.status).toBe(200);
    await expect(allowed.json()).resolves.toEqual({
      ...status,
      rejectionReason: 'Sorry, this item is sold out.',
    });
    const rejected = await call('<script>secret</script>');
    expect(rejected.status).toBe(503);
    expect(await rejected.text()).not.toContain('secret');
  });
});

it('prices a newly linked direct modifier authoritatively and replays the same request without duplicate insert', async () => {
  const { store, inserted } = fixture();
  const authority = await store.loadCatalog(shopId);
  if (!authority) throw Error('Missing fixture authority');
  const modifierId = '82000000-0000-4000-8000-000000000001';
  const directCatalog: OnlineOrderCatalogAuthority = {
    ...authority,
    modifiers: [
      {
        id: modifierId,
        shopId,
        name: 'Fresh direct extra',
        priceMinor: 1500,
        active: true,
        standaloneProductId: null,
      },
    ],
    productModifierLinks: [{ productId, modifierId, maxQuantity: null }],
  };
  vi.mocked(store.loadCatalog).mockResolvedValue(directCatalog);
  const item = {
    productId,
    quantity: 1,
    addonProductIds: [],
    modifierSelections: [{ modifierId, quantity: 1 }],
    comboBeverageProductId: null,
    note: null,
  };
  // Base 19000 + direct1500 =20500, service5% then tax14% =24539.
  const body = {
    items: [item],
    paymentPreference: 'CASH',
    quotedTotalMinor: 24539,
    paymentAllocations: [{ method: 'CASH', amountMinor: 24539 }],
  };
  const stale = await handleOrderIntakeRequest(
    request({
      ...body,
      quotedTotalMinor: 22743,
      paymentAllocations: [{ method: 'CASH', amountMinor: 22743 }],
    }),
    store,
    strict,
  );
  expect(stale.status).toBe(409);
  await expect(stale.json()).resolves.toMatchObject({
    error: { code: 'quote_changed', currentTotalMinor: 24539 },
  });
  expect(inserted).toHaveLength(0);
  const accepted = await handleOrderIntakeRequest(request(body), store, strict);
  expect(accepted.status).toBe(202);
  const receipt = await accepted.json();
  expect(receipt).toMatchObject({ orderNumber: 'ON-4' });
  expect(inserted).toHaveLength(1);
  expect(inserted[0]).toMatchObject({
    itemsSubtotalMinor: 20500,
    trustedItems: [
      {
        productId,
        quantity: 1,
        modifiers: [{ modifierId, label: 'Fresh direct extra', unitPriceMinor: 1500, quantity: 1 }],
      },
    ],
  });
  vi.mocked(store.loadCatalog).mockResolvedValue({ ...directCatalog, productModifierLinks: [] });
  const replay = await handleOrderIntakeRequest(request(body), store, strict);
  expect(replay.status).toBe(200);
  await expect(replay.json()).resolves.toEqual(receipt);
  expect(inserted).toHaveLength(1);
  const freshRequest = { ...body, idempotencyKey: '84000000-0000-4000-8000-000000000001' };
  vi.mocked(store.findByIdempotency).mockResolvedValue(null);
  const unlinked = await handleOrderIntakeRequest(request(freshRequest), store, strict);
  expect(unlinked.status).toBe(400);
  await expect(unlinked.json()).resolves.toMatchObject({ error: { code: 'invalid_selection' } });
  vi.mocked(store.loadCatalog).mockResolvedValue({
    ...directCatalog,
    modifiers: directCatalog.modifiers.map((m) => ({ ...m, active: false })),
  });
  const inactive = await handleOrderIntakeRequest(request(freshRequest), store, strict);
  expect(inactive.status).toBe(400);
  expect(inserted).toHaveLength(1);
});

const baseOrderLine = (id: string) => ({
  productId: id,
  quantity: 1,
  addonProductIds: [],
  modifierSelections: [],
  comboBeverageProductId: null,
  note: null,
});

describe('public zero-price base product parity', () => {
  it('rejects a fresh mixed paid and zero-price base order before inserting anything', async () => {
    const { store, inserted } = fixture(true);
    const result = await handleOrderIntakeRequest(
      request({ items: [baseOrderLine(productId), baseOrderLine(zeroProductId)] }),
      store,
      strict,
    );
    expect(result.status).toBe(409);
    await expect(result.json()).resolves.toMatchObject({ error: { code: 'item_unavailable' } });
    expect(inserted).toHaveLength(0);
  });
  it('rejects a fresh unpriced standalone order on the legacy route too', async () => {
    const { store, inserted } = fixture(true);
    const result = await handleOrderIntakeRequest(
      request({
        items: [baseOrderLine(zeroProductId)],
        paymentPreference: 'CASH',
        quotedTotalMinor: undefined,
        paymentAllocations: undefined,
      }),
      store,
    );
    expect(result.status).toBe(409);
    await expect(result.json()).resolves.toMatchObject({ error: { code: 'item_unavailable' } });
    expect(inserted).toHaveLength(0);
  });
  it('replays an already-received exact order if its original base price changes to zero', async () => {
    const { store, inserted, zeroBasePrice } = fixture();
    expect((await handleOrderIntakeRequest(request(), store, strict)).status).toBe(202);
    zeroBasePrice();
    const replay = await handleOrderIntakeRequest(request(), store, strict);
    expect(replay.status).toBe(200);
    await expect(replay.json()).resolves.toMatchObject({
      orderNumber: 'ON-4',
      trackingToken: token,
    });
    expect(inserted).toHaveLength(1);
  });
  it('keeps a zero-priced included beverage in a paid combo valid', async () => {
    const { store, inserted } = fixture(true, true);
    const result = await handleOrderIntakeRequest(
      request({ items: [{ ...baseOrderLine(productId), comboBeverageProductId: zeroProductId }] }),
      store,
      strict,
    );
    expect(result.status).toBe(202);
    expect(inserted).toHaveLength(1);
  });
  it('keeps complimentary modifiers on paid products valid', async () => {
    const { store, inserted } = fixture(true);
    const result = await handleOrderIntakeRequest(
      request({
        items: [
          {
            ...baseOrderLine(productId),
            modifierSelections: [{ modifierId: freeModifierId, quantity: 1 }],
          },
        ],
      }),
      store,
      strict,
    );
    expect(result.status).toBe(202);
    expect(inserted).toHaveLength(1);
  });
});

it.each([1, 3])(
  'published max %i: priced standalone quantities, rejects forged over-max and preserves immutable replay',
  async (max) => {
    const { store, inserted } = fixture();
    const base = await store.loadCatalog(shopId);
    if (!base) throw new Error('Missing fixture authority');
    const modifierId = '82000000-0000-4000-8000-000000000022';
    const addonId = '82000000-0000-4000-8000-000000000023';
    const published = {
      ...base,
      products: [
        ...base.products,
        { ...base.products[0]!, id: addonId, name: 'Extra patty', priceMinor: 1500 },
      ],
      modifiers: [
        {
          id: modifierId,
          shopId,
          name: 'Extra patty',
          priceMinor: 1500,
          active: true,
          standaloneProductId: addonId,
        },
      ],
      productModifierLinks: [{ productId, modifierId, maxQuantity: max }],
    };
    vi.mocked(store.loadCatalog).mockResolvedValue(published);
    const items = (quantity: number) => [
      {
        productId,
        quantity: 2,
        addonProductIds: [],
        modifierSelections: [{ modifierId, quantity }],
        comboBeverageProductId: null,
        note: null,
      },
    ];
    const forged = await handleOrderIntakeRequest(
      request({ items: items(max + 1) }),
      store,
      strict,
    );
    expect(forged.status).toBe(400);
    await expect(forged.json()).resolves.toMatchObject({ error: { code: 'invalid_selection' } });
    expect(inserted).toHaveLength(0);
    const subtotal = (19000 + 1500 * max) * 2;
    const total = Math.round((subtotal + Math.round(subtotal * 0.05)) * 1.14);
    const body = {
      items: items(max),
      paymentPreference: 'CASH',
      quotedTotalMinor: total,
      paymentAllocations: [{ method: 'CASH', amountMinor: total }],
    };
    const accepted = await handleOrderIntakeRequest(request(body), store, strict);
    expect(accepted.status).toBe(202);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      itemsSubtotalMinor: subtotal,
      trustedItems: [
        { quantity: 2, modifiers: [{ modifierId, quantity: max, unitPriceMinor: 1500 }] },
      ],
    });
    vi.mocked(store.loadCatalog).mockResolvedValue({ ...published, productModifierLinks: [] });
    const replay = await handleOrderIntakeRequest(request(body), store, strict);
    expect(replay.status).toBe(200);
    expect(inserted).toHaveLength(1);
  },
);

it('rejects a fresh pickup if Admin publishes while the catalog is being read, then accepts current quote and preserves exact replay', async () => {
  const { store, inserted } = fixture();
  const authority = await store.loadPublishedCheckoutAuthority!(shopId);
  if (!authority) throw new Error('Missing fixture authority');
  const current = { ...authority, configurationVersion: authority.configurationVersion + 1 };
  vi.mocked(store.loadPublishedCheckoutAuthority!)
    .mockReset()
    .mockResolvedValueOnce(authority)
    .mockResolvedValueOnce(current)
    .mockResolvedValue(current);
  const stale = await handleOrderIntakeRequest(request(), store, strict);
  expect(stale.status).toBe(409);
  await expect(stale.json()).resolves.toMatchObject({
    error: { code: 'checkout_configuration_changed' },
  });
  expect(inserted).toHaveLength(0);
  const fresh = await handleOrderIntakeRequest(request(), store, strict);
  expect(fresh.status).toBe(202);
  expect(inserted).toHaveLength(1);
  expect(inserted[0]).toMatchObject({ checkoutConfigurationVersion: current.configurationVersion });
  const reads = vi.mocked(store.loadPublishedCheckoutAuthority!).mock.calls.length;
  vi.mocked(store.loadPublishedCheckoutAuthority!).mockResolvedValue({
    ...current,
    configurationVersion: 999,
    temporaryClosed: true,
  });
  const replay = await handleOrderIntakeRequest(request(), store, strict);
  expect(replay.status).toBe(200);
  expect(inserted).toHaveLength(1);
  expect(vi.mocked(store.loadPublishedCheckoutAuthority!).mock.calls).toHaveLength(reads);
});

it('maps the transactional pickup configuration fence to a definite stale checkout rejection', async () => {
  const { store, inserted } = fixture();
  vi.mocked(store.insertPending).mockRejectedValueOnce({ message: 'TUX_CHECKOUT_CONFIG_CHANGED' });
  const stale = await handleOrderIntakeRequest(request(), store, strict);
  expect(stale.status).toBe(409);
  await expect(stale.json()).resolves.toMatchObject({
    error: { code: 'checkout_configuration_changed' },
  });
  expect(inserted).toHaveLength(0);
});
