import { describe, expect, it, vi } from 'vitest';
import {
  handleOrderIntakeRequest,
  type OnlineOrderIntakeStore,
  type OnlineOrderStoredRequest,
} from './order-intake';
const SHOP = '11111111-1111-4111-8111-111111111111',
  CATEGORY = '22222222-2222-4222-8222-222222222222',
  PRODUCT = '33333333-3333-4333-8333-333333333333',
  KEY = '44444444-4444-4444-8444-444444444444';
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const items = [
  {
    productId: PRODUCT,
    quantity: 1,
    addonProductIds: [],
    modifierSelections: [],
    comboBeverageProductId: null,
    note: null,
  },
];
const body = {
  schemaVersion: 1,
  shopId: SHOP,
  idempotencyKey: KEY,
  customer: { name: 'Synthetic Customer', phone: null, address: null },
  fulfillmentPreference: 'PICKUP',
  paymentPreference: 'CASH',
  items,
  orderNote: null,
};
function request(value: object = body, token?: string) {
  return new Request('https://fixture.invalid', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(value),
  });
}
const options = { requireWorkBudget: true };
function fixture() {
  let persisted: OnlineOrderStoredRequest | null = null;
  const claimPublicWorkBudget = vi.fn().mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  const store = {
    claimPublicWorkBudget,
    findByIdempotency: vi.fn(async () => persisted),
    authenticateCustomer: vi.fn(async (token: string) =>
      token === 'owner' ? { userId: OWNER } : { status: 401 as const },
    ),
    loadCatalog: vi
      .fn()
      .mockResolvedValue({
        shop: { id: SHOP, active: true },
        categories: [{ id: CATEGORY, shopId: SHOP, active: true }],
        products: [
          {
            id: PRODUCT,
            shopId: SHOP,
            categoryId: CATEGORY,
            name: 'Burger',
            priceMinor: 19000,
            active: true,
            soldOut: false,
            isCombo: false,
          },
        ],
        modifiers: [],
        productModifierLinks: [],
        comboBeverageOptions: [],
      }),
    loadPublishedCheckoutAuthority: vi
      .fn()
      .mockResolvedValue({
        shopId: SHOP,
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
    insertPending: vi.fn(async (row: OnlineOrderStoredRequest) => {
      persisted = { ...row, status: 'ACCEPTED' };
    }),
    readTrackingReceipt: vi
      .fn()
      .mockResolvedValue({ orderNumber: 'ON-9', trackingToken: 'b1'.repeat(32) }),
  } as unknown as OnlineOrderIntakeStore & {
    claimPublicWorkBudget: typeof claimPublicWorkBudget;
    findByIdempotency: ReturnType<typeof vi.fn>;
  };
  return { store, claimPublicWorkBudget, persisted: () => persisted };
}

describe('public intake bounded work budget', () => {
  it('cancels oversized chunked bodies instead of consuming the entire stream', async () => {
    let pulls = 0,
      cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++;
        controller.enqueue(new Uint8Array(32768));
        if (pulls === 8) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    const req = new Request('https://fixture.invalid', {
      method: 'POST',
      body: stream,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    const { store } = fixture();
    const result = await handleOrderIntakeRequest(req, store, options);
    expect(result.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThan(8);
    expect(store.findByIdempotency).not.toHaveBeenCalled();
  });
  it('denies new attempt before expensive auth/catalog and preserves Retry-After', async () => {
    const { store, claimPublicWorkBudget } = fixture();
    claimPublicWorkBudget.mockResolvedValue({ allowed: false, retryAfterSeconds: 17 });
    const response = await handleOrderIntakeRequest(request(body, 'owner'), store, options);
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('17');
    expect(store.authenticateCustomer).not.toHaveBeenCalled();
    expect(store.loadCatalog).not.toHaveBeenCalled();
    expect(store.insertPending).not.toHaveBeenCalled();
  });
  it('does not consume another quota slot or leak owner receipt during exact accepted replay', async () => {
    const { store, claimPublicWorkBudget } = fixture();
    expect((await handleOrderIntakeRequest(request(body, 'owner'), store, options)).status).toBe(
      202,
    );
    claimPublicWorkBudget.mockResolvedValue({ allowed: false, retryAfterSeconds: 17 });
    expect((await handleOrderIntakeRequest(request(body, 'owner'), store, options)).status).toBe(
      200,
    );
    expect((await handleOrderIntakeRequest(request(body), store, options)).status).toBe(409);
    expect(store.readTrackingReceipt).toHaveBeenCalledTimes(2);
    expect(store.insertPending).toHaveBeenCalledTimes(1);
    expect(claimPublicWorkBudget).toHaveBeenCalledTimes(1);
  });
  it('rejects a changed idempotency payload before auth, budget or catalog work', async () => {
    const { store, claimPublicWorkBudget } = fixture();
    expect((await handleOrderIntakeRequest(request(body, 'owner'), store, options)).status).toBe(
      202,
    );
    expect(
      (
        await handleOrderIntakeRequest(
          request({ ...body, orderNote: 'changed' }, 'invalid'),
          store,
          options,
        )
      ).status,
    ).toBe(409);
    expect(store.authenticateCustomer).toHaveBeenCalledTimes(1);
    expect(claimPublicWorkBudget).toHaveBeenCalledTimes(1);
    expect(store.loadCatalog).toHaveBeenCalledTimes(1);
    expect(store.readTrackingReceipt).toHaveBeenCalledTimes(1);
  });
  it('recovers a raced committed replay after a denied new-work claim', async () => {
    const { store, claimPublicWorkBudget, persisted } = fixture();
    expect((await handleOrderIntakeRequest(request(), store, options)).status).toBe(202);
    store.findByIdempotency.mockResolvedValueOnce(null).mockResolvedValueOnce(persisted());
    claimPublicWorkBudget.mockResolvedValue({ allowed: false, retryAfterSeconds: 17 });
    expect((await handleOrderIntakeRequest(request(), store, options)).status).toBe(200);
    expect(store.insertPending).toHaveBeenCalledTimes(1);
  });
  it('fails closed on unavailable budget before catalog', async () => {
    const { store, claimPublicWorkBudget } = fixture();
    claimPublicWorkBudget.mockRejectedValue(new Error('synthetic unavailable'));
    expect((await handleOrderIntakeRequest(request(), store, options)).status).toBe(503);
    expect(store.loadCatalog).not.toHaveBeenCalled();
  });
  it('uses separate quote budget before auth or catalog', async () => {
    const { store, claimPublicWorkBudget } = fixture();
    claimPublicWorkBudget.mockResolvedValue({ allowed: false, retryAfterSeconds: 20 });
    const quote = {
      action: 'QUOTE_DELIVERY',
      schemaVersion: 1,
      shopId: SHOP,
      deliveryAddressId: KEY,
      deliveryAddressRevision: 1,
      items,
    };
    expect(
      (
        await handleOrderIntakeRequest(request(quote, 'owner'), store, {
          ...options,
          publicDeliveryEnabled: true,
        })
      ).status,
    ).toBe(429);
    expect(claimPublicWorkBudget).toHaveBeenCalledWith('QUOTE');
    expect(store.authenticateCustomer).not.toHaveBeenCalled();
    expect(store.loadCatalog).not.toHaveBeenCalled();
  });
});
