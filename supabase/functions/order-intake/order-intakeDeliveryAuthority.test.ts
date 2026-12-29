import { describe, expect, it, vi } from 'vitest';

import {
  handleOrderIntakeRequest as productionOrderIntake,
  type OnlineOrderCatalogAuthority,
  type OnlineOrderIntakeStore,
  type OnlineOrderPendingInsert,
  type OnlineOrderPublishedCheckoutAuthority,
  type OnlineOrderStoredRequest,
} from './order-intake';

// Legacy routing rules remain unit-tested but are disabled at the public endpoint.
const handleOrderIntakeRequest = (
  request: Request,
  store: Parameters<typeof productionOrderIntake>[1],
) => productionOrderIntake(request, store, { publicDeliveryEnabled: true });

const SHOP_ID = '11111111-1111-4111-8111-111111111191';
const CATEGORY_ID = '22222222-2222-4222-8222-222222222191';
const PRODUCT_ID = '33333333-3333-4333-8333-333333333191';
const FALLBACK_CATEGORY_ID = '22222222-2222-4222-8222-222222222192';
const FALLBACK_PRODUCT_ID = '33333333-3333-4333-8333-333333333192';
const CASH_METHOD_ID = '44444444-4444-4444-8444-444444444191';
const FALLBACK_SHOP_ID = '11111111-1111-4111-8111-111111111192';
const IDEMPOTENCY_KEY = '55555555-5555-4555-8555-555555555191';

function catalog(shopId = SHOP_ID): OnlineOrderCatalogAuthority {
  const fallback = shopId === FALLBACK_SHOP_ID;
  const categoryId = fallback ? FALLBACK_CATEGORY_ID : CATEGORY_ID;
  const productId = fallback ? FALLBACK_PRODUCT_ID : PRODUCT_ID;
  return {
    shop: { id: shopId, active: true },
    categories: [{ id: categoryId, shopId, active: true }],
    products: [
      {
        id: productId,
        shopId,
        categoryId,
        name: 'Delivery Burger',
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

function authority(shopId = SHOP_ID): OnlineOrderPublishedCheckoutAuthority {
  return {
    shopId,
    configurationVersion: 19,
    settingsVersion: 19,
    lifecycleState: 'ACTIVE',
    temporaryClosed: false,
    onlineOrdersPaused: false,
    minimumOrderMinor: 0,
    serviceChargeBps: 0,
    taxBps: 0,
    requireCustomerPhone: false,
    weeklyHours: [],
    specialHours: [],
    orderTypes: [{ behavior: 'DELIVERY', active: true }],
    paymentMethods: [
      {
        id: CASH_METHOD_ID,
        displayName: 'Cash',
        logicType: 'CASH',
        active: true,
        channel: 'BOTH',
        integrationReference: null,
      },
    ],
  };
}

class MemoryStore implements OnlineOrderIntakeStore {
  authenticateCustomer = vi.fn(async () => ({ userId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }));
  loadOwnedDeliveryAddress = vi.fn(async () => ({
    revision: 1,
    address: 'Saved address',
    apartmentNumber: '3' as string | null,
    latitude: 29.9602,
    longitude: 31.2569,
  }));
  readonly inserted: OnlineOrderPendingInsert[] = [];
  readonly rows = new Map<string, OnlineOrderStoredRequest>();
  readonly resolveDeliveryRoute = vi.fn();
  readonly translateRequestToShop = vi.fn(
    async (input: Parameters<NonNullable<OnlineOrderIntakeStore['translateRequestToShop']>>[0]) => {
      if (input.requestedShopId !== SHOP_ID || input.targetShopId !== FALLBACK_SHOP_ID) {
        return null;
      }
      return {
        ...input.request,
        shopId: FALLBACK_SHOP_ID,
        items: input.request.items.map((item) => ({
          ...item,
          productId: item.productId === PRODUCT_ID ? FALLBACK_PRODUCT_ID : item.productId,
          addonProductIds: item.addonProductIds.map((productId) =>
            productId === PRODUCT_ID ? FALLBACK_PRODUCT_ID : productId,
          ),
          comboBeverageProductId:
            item.comboBeverageProductId === PRODUCT_ID
              ? FALLBACK_PRODUCT_ID
              : item.comboBeverageProductId,
        })),
      };
    },
  );
  primaryTemporarilyClosed = false;
  primaryCatalogActive = true;
  paymentMethodZoneRules: { paymentMethodId: string; deliveryZoneId: string; allowed: boolean }[] =
    [];

  async loadCatalog(shopId: string) {
    if (shopId !== SHOP_ID && shopId !== FALLBACK_SHOP_ID) return null;
    const loaded = catalog(shopId);
    return shopId === SHOP_ID
      ? { ...loaded, shop: { ...loaded.shop, active: this.primaryCatalogActive } }
      : loaded;
  }
  async loadPublishedCheckoutAuthority(shopId: string) {
    if (shopId !== SHOP_ID && shopId !== FALLBACK_SHOP_ID) return null;
    return {
      ...authority(shopId),
      temporaryClosed: shopId === SHOP_ID ? this.primaryTemporarilyClosed : false,
      paymentMethodZoneRules: this.paymentMethodZoneRules,
    };
  }
  async findByIdempotency(shopId: string, idempotencyKey: string) {
    return this.rows.get(`${shopId}:${idempotencyKey}`) ?? null;
  }
  async insertPending(record: OnlineOrderPendingInsert): Promise<void> {
    this.inserted.push(record);
    this.rows.set(`${record.requestedShopId}:${record.idempotencyKey}`, {
      id: record.id,
      shopId: record.shopId,
      idempotencyKey: record.idempotencyKey,
      requestSha256: record.requestSha256,
      status: 'PENDING',
    });
  }
}

function request(includeLocation: boolean): Request {
  return new Request('https://example.test/functions/v1/order-intake', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
    body: JSON.stringify({
      schemaVersion: 1,
      shopId: SHOP_ID,
      idempotencyKey: IDEMPOTENCY_KEY,
      customer: {
        name: 'Delivery Customer',
        phone: '01012345678',
        address: includeLocation ? null : 'Maadi, Cairo',
      },
      fulfillmentPreference: 'DELIVERY',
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
      ...(includeLocation
        ? {
            deliveryAddressId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
            deliveryAddressRevision: 1,
            deliveryQuote: { zoneId: '66666666-6666-4666-8666-666666666191', feeMinor: 3000 },
            quotedTotalMinor: 22000,
            paymentAllocations: [{ method: 'CASH', amountMinor: 22000 }],
          }
        : {}),
    }),
  });
}

async function errorCode(response: Response): Promise<string> {
  const body = (await response.json()) as { error?: { code?: string } };
  return body.error?.code ?? '';
}

describe('order-intake trusted delivery routing authority', () => {
  it('fails closed when DELIVERY has no geographic location for canonical zone resolution', async () => {
    const store = new MemoryStore();
    const response = await handleOrderIntakeRequest(request(false), store);
    expect(response.status).toBe(409);
    await expect(errorCode(response)).resolves.toBe('delivery_address_required');
    expect(store.resolveDeliveryRoute).not.toHaveBeenCalled();
    expect(store.inserted).toHaveLength(0);
  });

  it('rejects delivery when the trusted resolver says the location is unavailable', async () => {
    const store = new MemoryStore();
    store.resolveDeliveryRoute.mockResolvedValue({ ok: false, code: 'delivery_unavailable' });
    const response = await handleOrderIntakeRequest(request(true), store);
    expect(response.status).toBe(409);
    await expect(errorCode(response)).resolves.toBe('delivery_unavailable');
    expect(store.resolveDeliveryRoute).toHaveBeenCalledWith(
      expect.objectContaining({
        requestedShopId: SHOP_ID,
        latitude: 29.9602,
        longitude: 31.2569,
        subtotalMinor: 19_000,
      }),
    );
    expect(store.inserted).toHaveLength(0);
  });

  it('persists only the trusted zone, fee and minimum returned by the server', async () => {
    const store = new MemoryStore();
    store.resolveDeliveryRoute.mockResolvedValue({
      ok: true,
      shopId: SHOP_ID,
      zoneId: '66666666-6666-4666-8666-666666666191',
      zoneName: 'Maadi Core',
      feeMinor: 3_000,
      minimumOrderMinor: 15_000,
      fallbackUsed: false,
    });
    const response = await handleOrderIntakeRequest(request(true), store);
    expect(response.status).toBe(202);
    expect(store.inserted).toHaveLength(1);
    expect(store.inserted[0]).toMatchObject({
      shopId: SHOP_ID,
      deliveryZoneId: '66666666-6666-4666-8666-666666666191',
      deliveryFeeMinor: 3_000,
      deliveryMinimumOrderMinor: 15_000,
      deliveryFallbackUsed: false,
    });
  });

  it('enforces published delivery-zone payment restrictions before persisting an order', async () => {
    const store = new MemoryStore();
    const deniedZoneId = '66666666-6666-4666-8666-666666666191';
    store.paymentMethodZoneRules = [
      {
        paymentMethodId: CASH_METHOD_ID,
        deliveryZoneId: deniedZoneId,
        allowed: false,
      },
    ];
    store.resolveDeliveryRoute.mockResolvedValue({
      ok: true,
      shopId: SHOP_ID,
      zoneId: deniedZoneId,
      zoneName: 'Cash blocked',
      feeMinor: 3_000,
      minimumOrderMinor: 15_000,
      fallbackUsed: false,
    });
    const denied = await handleOrderIntakeRequest(request(true), store);
    expect(denied.status).toBe(409);
    await expect(errorCode(denied)).resolves.toBe('payment_method_unavailable');
    expect(store.inserted).toHaveLength(0);

    store.resolveDeliveryRoute.mockResolvedValue({
      ok: true,
      shopId: SHOP_ID,
      zoneId: deniedZoneId,
      zoneName: 'Cash permitted',
      feeMinor: 3_000,
      minimumOrderMinor: 15_000,
      fallbackUsed: false,
    });
    store.paymentMethodZoneRules = [];
    const allowed = await handleOrderIntakeRequest(request(true), store);
    expect(allowed.status).toBe(202);
    expect(store.inserted).toHaveLength(1);
  });

  it('rejects fallback to another shop', async () => {
    const store = new MemoryStore();
    store.resolveDeliveryRoute.mockResolvedValue({
      ok: true,
      shopId: FALLBACK_SHOP_ID,
      zoneId: '66666666-6666-4666-8666-666666666191',
      zoneName: 'Other',
      feeMinor: 3000,
      minimumOrderMinor: 0,
      fallbackUsed: true,
    });
    const result = await handleOrderIntakeRequest(request(true), store);
    expect(result.status).toBe(409);
    expect(store.inserted).toHaveLength(0);
  });
  it('rejects a stale saved address and forged fee without inserting', async () => {
    const store = new MemoryStore();
    store.loadOwnedDeliveryAddress.mockResolvedValueOnce({
      revision: 2,
      address: 'Changed',
      apartmentNumber: '3',
      latitude: 29.9602,
      longitude: 31.2569,
    });
    expect(await errorCode(await handleOrderIntakeRequest(request(true), store))).toBe(
      'delivery_address_changed',
    );
    store.resolveDeliveryRoute.mockResolvedValue({
      ok: true,
      shopId: SHOP_ID,
      zoneId: '66666666-6666-4666-8666-666666666191',
      zoneName: 'Zone',
      feeMinor: 4000,
      minimumOrderMinor: 0,
      fallbackUsed: false,
    });
    expect(await errorCode(await handleOrderIntakeRequest(request(true), store))).toBe(
      'delivery_quote_changed',
    );
    expect(store.inserted).toHaveLength(0);
  });
  it('rejects quote and intake for legacy addresses missing apartment without routing or insert', async () => {
    const store = new MemoryStore();
    const incomplete = {
      revision: 1,
      address: 'Legacy address',
      apartmentNumber: null,
      latitude: 29.9602,
      longitude: 31.2569,
    };
    store.loadOwnedDeliveryAddress.mockResolvedValue(incomplete);
    const body = await request(true).json();
    const quote = await handleOrderIntakeRequest(
      new Request('https://example.test', {
        method: 'POST',
        headers: { authorization: 'Bearer test-token' },
        body: JSON.stringify({
          action: 'QUOTE_DELIVERY',
          schemaVersion: 1,
          shopId: SHOP_ID,
          deliveryAddressId: body.deliveryAddressId,
          deliveryAddressRevision: 1,
          items: body.items,
        }),
      }),
      store,
    );
    expect(await errorCode(quote)).toBe('delivery_address_incomplete');
    expect(await errorCode(await handleOrderIntakeRequest(request(true), store))).toBe(
      'delivery_address_incomplete',
    );
    expect(store.resolveDeliveryRoute).not.toHaveBeenCalled();
    expect(store.inserted).toHaveLength(0);
  });
  it('quotes authoritative subtotal and fee only for owned address', async () => {
    const store = new MemoryStore();
    store.resolveDeliveryRoute.mockResolvedValue({
      ok: true,
      shopId: SHOP_ID,
      zoneId: '66666666-6666-4666-8666-666666666191',
      zoneName: 'Zone',
      feeMinor: 3000,
      minimumOrderMinor: 0,
      fallbackUsed: false,
    });
    const body = await request(true).json();
    const res = await handleOrderIntakeRequest(
      new Request('https://example.test', {
        method: 'POST',
        headers: { authorization: 'Bearer test-token' },
        body: JSON.stringify({
          action: 'QUOTE_DELIVERY',
          schemaVersion: 1,
          shopId: SHOP_ID,
          deliveryAddressId: body.deliveryAddressId,
          deliveryAddressRevision: 1,
          items: body.items,
        }),
      }),
      store,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      totalMinor: 22000,
      feeMinor: 3000,
      allowedPaymentPreferences: ['CASH'],
    });
    expect(store.inserted).toHaveLength(0);
  });
});

describe('public delivery temporarily disabled', () => {
  it('refuses a new delivery before catalog/routing lookup or any write', async () => {
    const store = new MemoryStore();
    const result = await productionOrderIntake(request(true), store);
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({
      error: { code: 'public_delivery_temporarily_disabled' },
    });
    expect(store.resolveDeliveryRoute).not.toHaveBeenCalled();
    expect(store.inserted).toHaveLength(0);
  });
});

describe('trusted delivery release', () => {
  it('fails closed even with deployment opt-in when release setting is absent', async () => {
    const store = new MemoryStore();
    const response = await productionOrderIntake(request(true), store, {
      publicDeliveryEnabled: true,
      requirePublicDeliveryRelease: true,
    });
    expect(await errorCode(response)).toBe('public_delivery_temporarily_disabled');
    expect(store.resolveDeliveryRoute).not.toHaveBeenCalled();
    expect(store.inserted).toHaveLength(0);
  });
  it('requires an exact currently released quote version even if fee has not changed', async () => {
    const store = Object.assign(new MemoryStore(), { readPublicDeliveryRelease: async () => true });
    store.resolveDeliveryRoute.mockResolvedValue({
      ok: true,
      shopId: SHOP_ID,
      zoneId: '66666666-6666-4666-8666-666666666191',
      zoneName: 'Zone',
      feeMinor: 3000,
      minimumOrderMinor: 0,
      fallbackUsed: false,
      zoneVersion: 3,
    });
    const body = await request(true).json();
    body.deliveryQuote.zoneVersion = 2;
    body.deliveryQuote.configurationVersion = 19;
    const response = await productionOrderIntake(
      new Request('https://example.test', {
        method: 'POST',
        headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      store,
      { publicDeliveryEnabled: true, requirePublicDeliveryRelease: true },
    );
    expect(await errorCode(response)).toBe('delivery_quote_changed');
    expect(store.inserted).toHaveLength(0);
  });
});
