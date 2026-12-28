import { describe, expect, it, vi } from 'vitest';
import {
  handleOrderIntakeRequest,
  type OnlineOrderCatalogAuthority,
  type OnlineOrderIntakeStore,
  type OnlineOrderPendingInsert,
  type OnlineOrderStoredRequest,
} from './order-intake';

const SHOP_ID = '11111111-1111-4111-8111-111111111111';
const CATEGORY_ID = '22222222-2222-4222-8222-222222222222';
const PRODUCT_ID = '33333333-3333-4333-8333-333333333333';
const IDEMPOTENCY_KEY = '44444444-4444-4444-8444-444444444444';

function catalog(): OnlineOrderCatalogAuthority {
  return {
    shop: { id: SHOP_ID, active: true },
    categories: [{ id: CATEGORY_ID, shopId: SHOP_ID, active: true }],
    products: [
      {
        id: PRODUCT_ID,
        shopId: SHOP_ID,
        categoryId: CATEGORY_ID,
        name: 'Burger',
        priceMinor: 19_000,
        active: true,
        soldOut: false,
        isCombo: false,
      },
    ],
    modifiers: [],
    productModifierLinks: [],
    comboBeverageOptions: [],
  };
}

function request(): Request {
  return new Request('https://example.test/functions/v1/order-intake', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      schemaVersion: 1,
      shopId: SHOP_ID,
      idempotencyKey: IDEMPOTENCY_KEY,
      customer: { name: 'Pickup Customer', phone: null, address: null },
      fulfillmentPreference: 'PICKUP',
      paymentPreference: 'CASH',
      items: [
        {
          productId: PRODUCT_ID,
          quantity: 1,
          addonProductIds: [],
          modifierSelections: [],
          comboBeverageProductId: null,
          note: null,
        },
      ],
      orderNote: null,
    }),
  });
}

describe('order-intake accepted idempotency replay', () => {
  it('returns the original request as a successful replay when the identical attempt is already accepted', async () => {
    let stored: OnlineOrderStoredRequest | null = null;
    const insertPending = vi.fn(async (record: OnlineOrderPendingInsert) => {
      stored = {
        id: record.id,
        shopId: record.shopId,
        idempotencyKey: record.idempotencyKey,
        requestSha256: record.requestSha256,
        status: 'PENDING',
      };
    });
    const store: OnlineOrderIntakeStore = {
      loadCatalog: vi.fn().mockResolvedValue(catalog()),
      loadPublishedCheckoutAuthority: vi.fn().mockResolvedValue({
        shopId: SHOP_ID,
        configurationVersion: 1,
        settingsVersion: null,
        lifecycleState: 'ACTIVE',
        temporaryClosed: false,
        onlineOrdersPaused: false,
        minimumOrderMinor: 0,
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
        ],
      }),
      findByIdempotency: vi.fn(async () => stored),
      insertPending,
    };

    const initial = await handleOrderIntakeRequest(request(), store);
    expect(initial.status).toBe(202);
    const initialBody = await initial.json();

    if (stored === null) throw new Error('initial request was not persisted');
    stored = { ...stored, status: 'ACCEPTED' };

    const replay = await handleOrderIntakeRequest(request(), store);

    expect(replay.status).toBe(200);
    await expect(replay.json()).resolves.toEqual({
      schemaVersion: 1,
      requestId: initialBody.requestId,
      status: 'PENDING',
    });
    expect(insertPending).toHaveBeenCalledTimes(1);
  });
});

describe('public tracking authority', () => {
  const token = '3b'.repeat(32);
  it('returns only capability-gated status and rejects malformed/foreign tracking proofs', async () => {
    const track = vi.fn(async (value: string) =>
      value === token
        ? {
            schemaVersion: 1,
            orderNumber: 'ON-7',
            status: 'READY_FOR_PICKUP',
            updatedAt: '2026-12-27T15:00:00Z',
          }
        : null,
    );
    const store = { trackOnlineOrder: track } as unknown as OnlineOrderIntakeStore;
    const call = (trackingToken: string) =>
      handleOrderIntakeRequest(
        new Request('https://example.test/functions/v1/order-intake', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'TRACK_ORDER', trackingToken }),
        }),
        store,
      );
    const allowed = await call(token);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('cache-control')).toBe('no-store');
    await expect(allowed.json()).resolves.toEqual({
      schemaVersion: 1,
      orderNumber: 'ON-7',
      status: 'READY_FOR_PICKUP',
      updatedAt: '2026-12-27T15:00:00Z',
    });
    expect((await call('a'.repeat(64))).status).toBe(404);
    expect((await call('ON-7')).status).toBe(400);
    expect(track).toHaveBeenCalledTimes(2);
  });
});

it('separates guest and authenticated idempotency ownership and replays rejected tracking proofs', async () => {
  const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  let persisted: OnlineOrderStoredRequest | null = null;
  const receipt = vi
    .fn()
    .mockResolvedValue({ orderNumber: 'ON-9', trackingToken: 'b1'.repeat(32) });
  const store: OnlineOrderIntakeStore = {
    loadCatalog: vi.fn().mockResolvedValue(catalog()),
    loadPublishedCheckoutAuthority: vi
      .fn()
      .mockResolvedValue({
        shopId: SHOP_ID,
        configurationVersion: 1,
        settingsVersion: null,
        lifecycleState: 'ACTIVE',
        temporaryClosed: false,
        onlineOrdersPaused: false,
        minimumOrderMinor: 0,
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
        ],
      }),
    authenticateCustomer: vi.fn(async (token) =>
      token === 'a'
        ? { userId: owner }
        : token === 'b'
          ? { userId: other }
          : { status: 401 as const },
    ),
    findByIdempotency: vi.fn(async () => persisted),
    readTrackingReceipt: receipt,
    insertPending: vi.fn(async (record) => {
      persisted = {
        id: record.id,
        shopId: record.shopId,
        idempotencyKey: record.idempotencyKey,
        requestSha256: record.requestSha256,
        customerAuthUserId: record.customerAuthUserId,
        status: 'PENDING',
      };
    }),
  };
  function call(auth?: string) {
    const req = request();
    if (auth !== undefined) req.headers.set('Authorization', auth);
    return handleOrderIntakeRequest(req, store);
  }
  expect((await call('Bearer bad')).status).toBe(401);
  expect((await call('Basic a')).status).toBe(401);
  expect(store.insertPending).not.toHaveBeenCalled();
  const first = await call('Bearer a');
  expect(first.status).toBe(202);
  const firstBody = await first.json();
  expect(receipt).toHaveBeenLastCalledWith(expect.objectContaining({ customerAuthUserId: owner }));
  expect((await call()).status).toBe(409);
  expect((await call('Bearer b')).status).toBe(409);
  expect(receipt).toHaveBeenCalledTimes(1);
  if (persisted === null) throw new Error('not persisted');
  persisted = { ...persisted, status: 'REJECTED' };
  const replay = await call('Bearer a');
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual(firstBody);
  expect(store.insertPending).toHaveBeenCalledTimes(1);
});
