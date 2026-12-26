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
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      schemaVersion: 1,
      shopId: SHOP_ID,
      idempotencyKey: IDEMPOTENCY_KEY,
      customer: { name: 'Delivery Customer', phone: '01012345678', address: 'Maadi, Cairo' },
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
      ...(includeLocation ? { deliveryLocation: { latitude: 29.9602, longitude: 31.2569 } } : {}),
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
    await expect(errorCode(response)).resolves.toBe('delivery_location_required');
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
      zoneId: '66666666-6666-4666-8666-666666666192',
      zoneName: 'Cash permitted',
      feeMinor: 3_000,
      minimumOrderMinor: 15_000,
      fallbackUsed: false,
    });
    const allowed = await handleOrderIntakeRequest(request(true), store);
    expect(allowed.status).toBe(202);
    expect(store.inserted).toHaveLength(1);
  });

  it('applies target-shop payment restrictions after trusted delivery fallback', async () => {
    const store = new MemoryStore();
    const fallbackZoneId = '66666666-6666-4666-8666-666666666193';
    store.paymentMethodZoneRules = [
      { paymentMethodId: CASH_METHOD_ID, deliveryZoneId: fallbackZoneId, allowed: false },
    ];
    store.resolveDeliveryRoute.mockResolvedValue({
      ok: true,
      shopId: FALLBACK_SHOP_ID,
      zoneId: fallbackZoneId,
      zoneName: 'Fallback restricted',
      feeMinor: 3_500,
      minimumOrderMinor: 15_000,
      fallbackUsed: true,
    });

    const response = await handleOrderIntakeRequest(request(true), store);

    expect(response.status).toBe(409);
    await expect(errorCode(response)).resolves.toBe('payment_method_unavailable');
    expect(store.inserted).toHaveLength(0);
    expect(store.translateRequestToShop).toHaveBeenCalledOnce();
  });

  it('routes an explicitly configured delivery fallback before rejecting a closed primary shop', async () => {
    const store = new MemoryStore();
    store.primaryTemporarilyClosed = true;
    store.resolveDeliveryRoute.mockResolvedValue({
      ok: true,
      shopId: FALLBACK_SHOP_ID,
      zoneId: '66666666-6666-4666-8666-666666666193',
      zoneName: 'Closed-primary fallback',
      feeMinor: 3_500,
      minimumOrderMinor: 15_000,
      fallbackUsed: true,
    });

    const response = await handleOrderIntakeRequest(request(true), store);

    expect(response.status).toBe(202);
    expect(store.inserted).toHaveLength(1);
    expect(store.inserted[0]).toMatchObject({
      requestedShopId: SHOP_ID,
      shopId: FALLBACK_SHOP_ID,
      deliveryFallbackUsed: true,
    });
  });

  it('routes an explicitly configured fallback before rejecting an inactive primary catalog shop', async () => {
    const store = new MemoryStore();
    store.primaryCatalogActive = false;
    store.resolveDeliveryRoute.mockResolvedValue({
      ok: true,
      shopId: FALLBACK_SHOP_ID,
      zoneId: '66666666-6666-4666-8666-666666666194',
      zoneName: 'Inactive-primary fallback',
      feeMinor: 3_500,
      minimumOrderMinor: 15_000,
      fallbackUsed: true,
    });

    const response = await handleOrderIntakeRequest(request(true), store);

    expect(response.status).toBe(202);
    expect(store.inserted).toHaveLength(1);
    expect(store.inserted[0]).toMatchObject({
      requestedShopId: SHOP_ID,
      shopId: FALLBACK_SHOP_ID,
      deliveryFallbackUsed: true,
      trustedItems: [expect.objectContaining({ productId: FALLBACK_PRODUCT_ID })],
    });
  });

  it('accepts an explicit trusted fallback only after revalidating the resolved shop', async () => {
    const store = new MemoryStore();
    store.resolveDeliveryRoute.mockResolvedValue({
      ok: true,
      shopId: FALLBACK_SHOP_ID,
      zoneId: '66666666-6666-4666-8666-666666666192',
      zoneName: 'Fallback Core',
      feeMinor: 3_500,
      minimumOrderMinor: 15_000,
      fallbackUsed: true,
    });

    const response = await handleOrderIntakeRequest(request(true), store);

    expect(response.status).toBe(202);
    expect(store.inserted).toHaveLength(1);
    expect(store.inserted[0]).toMatchObject({
      requestedShopId: SHOP_ID,
      shopId: FALLBACK_SHOP_ID,
      deliveryZoneId: '66666666-6666-4666-8666-666666666192',
      deliveryFeeMinor: 3_500,
      deliveryFallbackUsed: true,
      trustedItems: [expect.objectContaining({ productId: FALLBACK_PRODUCT_ID })],
    });
    expect(store.translateRequestToShop).toHaveBeenCalledWith({
      requestedShopId: SHOP_ID,
      targetShopId: FALLBACK_SHOP_ID,
      request: expect.objectContaining({ shopId: SHOP_ID }),
    });
    expect(store.resolveDeliveryRoute).toHaveBeenCalledTimes(2);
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
