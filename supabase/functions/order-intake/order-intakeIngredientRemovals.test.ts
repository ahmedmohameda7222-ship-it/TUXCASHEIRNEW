import { describe, expect, it, vi } from 'vitest';
import {
  handleOrderIntakeRequest,
  type OnlineOrderIntakeStore,
  type OnlineOrderCatalogAuthority,
} from './order-intake';
const SHOP = '11111111-1111-4111-8111-111111111111',
  CAT = '22222222-2222-4222-8222-222222222222',
  PROD = '33333333-3333-4333-8333-333333333333',
  OPTION = '44444444-4444-4444-8444-444444444444',
  INVENTORY = '55555555-5555-4555-8555-555555555555',
  REQUEST = '66666666-6666-4666-8666-666666666666';
const removal = { id: OPTION, label: 'Onion', inventoryItemId: INVENTORY };
function fixture(enabled: boolean) {
  const catalog: OnlineOrderCatalogAuthority = {
    shop: { id: SHOP, active: true },
    categories: [{ id: CAT, shopId: SHOP, active: true }],
    products: [
      {
        id: PROD,
        shopId: SHOP,
        categoryId: CAT,
        name: 'Burger',
        priceMinor: 10000,
        active: true,
        soldOut: false,
        isCombo: false,
        removableIngredients: enabled ? [removal] : [],
      },
    ],
    modifiers: [],
    productModifierLinks: [],
    comboBeverageOptions: [],
  };
  const insertPending = vi
    .fn<OnlineOrderIntakeStore['insertPending']>()
    .mockResolvedValue(undefined);
  const store: OnlineOrderIntakeStore = {
    loadCatalog: vi.fn().mockResolvedValue(catalog),
    findByIdempotency: vi.fn().mockResolvedValue(null),
    loadPublishedCheckoutAuthority: vi.fn().mockResolvedValue({
      shopId: SHOP,
      configurationVersion: 1,
      settingsVersion: 1,
      lifecycleState: 'ACTIVE',
      temporaryClosed: false,
      onlineOrdersPaused: false,
      minimumOrderMinor: 0,
      serviceChargeBps: 0,
      taxBps: 0,
      requireCustomerPhone: false,
      orderTypes: [{ behavior: 'TAKE_AWAY', active: true }],
      paymentMethods: [
        {
          id: INVENTORY,
          displayName: 'Cash',
          logicType: 'CASH',
          active: true,
          channel: 'BOTH',
          integrationReference: null,
        },
      ],
    }),
    insertPending,
    readTrackingReceipt: vi
      .fn()
      .mockResolvedValue({ orderNumber: 'ON-1', trackingToken: 'a'.repeat(64) }),
  };
  const request = (ids: unknown, extra = {}) =>
    new Request('https://fixture.invalid/order-intake', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: 1,
        shopId: SHOP,
        idempotencyKey: REQUEST,
        customer: { name: 'Customer', phone: null, address: null },
        fulfillmentPreference: 'PICKUP',
        paymentPreference: 'CASH',
        items: [
          {
            productId: PROD,
            quantity: 1,
            addonProductIds: [],
            modifierSelections: [],
            comboBeverageProductId: null,
            note: null,
            removedIngredientIds: ids,
            ...extra,
          },
        ],
        orderNote: null,
      }),
    });
  return { store, insertPending, request };
}
describe('trusted online ingredient selections', () => {
  it('materializes exact trusted identity and price, not a caller label', async () => {
    const f = fixture(true);
    const r = await handleOrderIntakeRequest(f.request([OPTION]), f.store);
    expect(r.status).toBe(202);
    expect(f.insertPending.mock.calls[0]?.[0]).toMatchObject({
      itemsSubtotalMinor: 10000,
      trustedItems: [{ removedIngredients: [removal] }],
    });
  });
  it('returns a definite selection rejection if a concurrent publication invalidates the insert', async () => {
    const f = fixture(true);
    f.insertPending.mockRejectedValueOnce({ message: 'TUX_INVALID_REMOVABLE_INGREDIENT' });
    const response = await handleOrderIntakeRequest(f.request([OPTION]), f.store);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      schemaVersion: 1,
      error: { code: 'invalid_selection' },
    });
    expect(f.store.readTrackingReceipt).not.toHaveBeenCalled();
  });
  it('still returns the exact receipt if an equivalent request raced the selection rejection', async () => {
    const f = fixture(true);
    const committed = '77777777-7777-4777-8777-777777777777';
    f.insertPending.mockImplementationOnce(async (record) => {
      vi.mocked(f.store.findByIdempotency).mockResolvedValueOnce({
        id: committed,
        shopId: SHOP,
        idempotencyKey: REQUEST,
        requestSha256: record.requestSha256,
        customerAuthUserId: null,
        status: 'PENDING',
      });
      throw { message: 'TUX_INVALID_REMOVABLE_INGREDIENT' };
    });
    const response = await handleOrderIntakeRequest(f.request([OPTION]), f.store);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ requestId: committed, orderNumber: 'ON-1' });
    expect(f.store.readTrackingReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: committed, idempotencyKey: REQUEST }),
    );
  });
  it('rejects unknown, duplicate, disabled and forged selection metadata', async () => {
    for (const [allowed, ids, extra] of [
      [false, [OPTION], {}],
      [true, [INVENTORY], {}],
      [true, [OPTION, OPTION], {}],
      [true, [OPTION], { removedIngredients: [removal] }],
    ] as const) {
      const f = fixture(allowed);
      expect(
        (await handleOrderIntakeRequest(f.request(ids, extra), f.store)).status,
      ).toBeGreaterThanOrEqual(400);
      expect(f.insertPending).not.toHaveBeenCalled();
    }
  });
});
