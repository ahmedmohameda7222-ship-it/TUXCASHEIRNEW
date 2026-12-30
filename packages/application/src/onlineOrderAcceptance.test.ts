import {
  instant,
  moneyMinor,
  parseEntityId,
  type BusinessDayId,
  type DeliveryZoneId,
  type MenuCategoryId,
  type ModifierId,
  type OperationsConfigurationSnapshot,
  type OrderTypeId,
  type PaymentMethodId,
  type ProductId,
  type ShopId,
  type WorkerId,
} from '@tux/domain';
import type { CachedOnlineOrderRequest } from '@tux/persistence';
import { describe, expect, it, vi } from 'vitest';
import type { OrdersWorkspace } from './orders';
import {
  OperationsOnlineOrderAcceptanceService,
  prepareOnlineOrderAcceptanceDraft,
} from './onlineOrderAcceptance';

const SHOP_ID = parseEntityId<ShopId>('11111111-1111-4111-8111-111111111111');
const DAY_ID = parseEntityId<BusinessDayId>('22222222-2222-4222-8222-222222222222');
const WORKER_ID = parseEntityId<WorkerId>('33333333-3333-4333-8333-333333333333');
const CATEGORY_ID = parseEntityId<MenuCategoryId>('44444444-4444-4444-8444-444444444444');
const PRODUCT_ID = parseEntityId<ProductId>('55555555-5555-4555-8555-555555555555');
const TAKE_AWAY_ID = parseEntityId<OrderTypeId>('66666666-6666-4666-8666-666666666666');
const DELIVERY_ID = parseEntityId<OrderTypeId>('77777777-7777-4777-8777-777777777777');
const ZONE_ID = parseEntityId<DeliveryZoneId>('88888888-8888-4888-8888-888888888888');
const CASH_ID = parseEntityId<PaymentMethodId>('99999999-9999-4999-8999-999999999999');
const REQUEST_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROCESSING_ORDER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DEVICE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const AT = instant('2026-09-08T16:00:00.000Z');

const CONFIGURATION: OperationsConfigurationSnapshot = {
  shopId: SHOP_ID,
  version: 12,
  updatedAt: AT,
  categories: [{ id: CATEGORY_ID, shopId: SHOP_ID, name: 'Burgers', sortOrder: 0, active: true }],
  products: [
    {
      id: PRODUCT_ID,
      shopId: SHOP_ID,
      categoryId: CATEGORY_ID,
      name: 'Online Burger',
      description: null,
      priceMinor: moneyMinor(19_000),
      imageKey: null,
      active: true,
      soldOut: false,
      isCombo: false,
      sortOrder: 0,
    },
  ],
  modifiers: [],
  productModifierLinks: [],
  comboBeverageOptions: [],
  recipeLines: [],
  orderTypes: [
    {
      id: TAKE_AWAY_ID,
      shopId: SHOP_ID,
      name: 'Take Away',
      behavior: 'TAKE_AWAY',
      active: true,
      sortOrder: 0,
    },
    {
      id: DELIVERY_ID,
      shopId: SHOP_ID,
      name: 'Delivery',
      behavior: 'DELIVERY',
      active: true,
      sortOrder: 1,
    },
  ],
  paymentMethods: [
    {
      id: CASH_ID,
      shopId: SHOP_ID,
      displayName: 'Cash',
      logicType: 'CASH',
      requiresReconciliation: true,
      active: true,
      sortOrder: 0,
    },
  ],
  deliveryZones: [
    {
      id: ZONE_ID,
      shopId: SHOP_ID,
      name: 'Nasr City',
      feeMinor: moneyMinor(3_000),
      active: true,
      sortOrder: 0,
    },
  ],
};

function configurationWithCheckout(
  values: Readonly<Record<string, boolean | number | string>>,
  paymentChannel: 'POS' | 'ONLINE' | 'BOTH' = 'BOTH',
): OperationsConfigurationSnapshot {
  return {
    ...CONFIGURATION,
    paymentMethods: CONFIGURATION.paymentMethods.map((method) => ({
      ...method,
      channel: paymentChannel,
    })),
    settings: {
      version: 7,
      values,
      shopIdentity: {
        shopId: SHOP_ID,
        displayName: 'TUX',
        address: null,
        phone: null,
        latitude: null,
        longitude: null,
        timezone: 'Africa/Cairo',
        lifecycleState: 'ACTIVE',
        temporaryClosed: false,
        onlineOrdersPaused: false,
      },
      weeklyHours: [],
      specialHours: [],
      paymentMethodZoneRules: [],
    },
  };
}

function request(overrides: Partial<CachedOnlineOrderRequest> = {}): CachedOnlineOrderRequest {
  return {
    requestId: REQUEST_ID,
    shopId: SHOP_ID,
    status: 'PROCESSING',
    catalogRevision: 'a'.repeat(64),
    fulfillmentPreference: 'DELIVERY',
    paymentPreference: 'CASH',
    customerName: 'Online Customer',
    normalizedPhone: '01012345678',
    deliveryAddress: 'Nasr City, Cairo',
    requestedShopId: SHOP_ID,
    deliveryZoneId: ZONE_ID,
    deliveryZoneName: 'Nasr City',
    deliveryFeeMinor: 3_000,
    deliveryMinimumOrderMinor: 15_000,
    deliveryFallbackUsed: false,
    trustedItems: [
      {
        productId: PRODUCT_ID,
        productName: 'Online Burger',
        unitPriceMinor: 19_000,
        quantity: 1,
        modifiers: [],
        comboBeverage: null,
        note: 'No onions',
      },
    ],
    itemsSubtotalMinor: 19_000,
    orderNote: 'Call on arrival',
    createdAt: AT,
    processingOrderId: PROCESSING_ORDER_ID,
    processingStartedAt: AT,
    processingExpiresAt: instant('2026-09-08T22:00:00.000Z'),
    processingDeviceId: DEVICE_ID,
    reservationOriginDeviceId: DEVICE_ID,
    ...overrides,
  };
}

function workspace(
  configuration: OperationsConfigurationSnapshot = CONFIGURATION,
): OrdersWorkspace {
  return {
    shopId: SHOP_ID,
    businessDayId: DAY_ID,
    configuration,
    operator: { id: WORKER_ID, displayName: 'Current Worker' },
    draft: {
      shopId: SHOP_ID,
      businessDayId: DAY_ID,
      draftScopeId: 'online-order-context',
      revision: 0,
      updatedAt: AT,
      checkoutIntentKey: 'unused-context-intent',
      orderTypeId: TAKE_AWAY_ID,
      lines: [],
      orderNote: null,
      discountMinor: moneyMinor(0),
      delivery: {
        displayPhone: '',
        normalizedPhone: '',
        customerName: '',
        address: '',
        zoneId: null,
        zoneLabel: '',
        configuredFeeMinor: moneyMinor(0),
        finalFeeMinor: moneyMinor(0),
      },
      payment: { mode: 'NONE' },
    },
    recoveryState: 'NONE',
    parkedDrafts: [],
  };
}

const runtime = {
  now: () => AT,
  createUuid: vi.fn(() => 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'),
};

function deliveryConfirmation(cashReceivedMinor = 25_000, finalDeliveryFeeMinor = 3_000) {
  return {
    orderTypeId: DELIVERY_ID,
    deliveryZoneId: ZONE_ID,
    finalDeliveryFeeMinor: moneyMinor(finalDeliveryFeeMinor),
    payment: {
      mode: 'SINGLE' as const,
      methodId: CASH_ID,
      cashReceivedMinor: moneyMinor(cashReceivedMinor),
    },
  };
}

describe('prepareOnlineOrderAcceptanceDraft', () => {
  it('propagates ONLINE reward intent to canonical placement without trusting a submitted discount', () => {
    const promotionId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const rewardedRequest = {
      ...request(),
      promotionId,
      loyaltyPointsToRedeem: 20,
    } as CachedOnlineOrderRequest;

    const draft = prepareOnlineOrderAcceptanceDraft({
      request: rewardedRequest,
      workspace: workspace(),
      confirmation: deliveryConfirmation(),
      runtime,
    });

    expect(draft.discountMinor).toBe(moneyMinor(0));
    expect(draft.reward).toEqual({
      promotionId,
      loyaltyPointsToRedeem: 20,
    });
  });

  it('builds a worker-confirmed DELIVERY draft from a live PROCESSING request', () => {
    const draft = prepareOnlineOrderAcceptanceDraft({
      request: request(),
      workspace: workspace(),
      confirmation: deliveryConfirmation(),
      runtime,
    });

    expect(draft.checkoutIntentKey).toBe(REQUEST_ID);
    expect(draft.draftScopeId).toBe(`online-order:${REQUEST_ID}`);
    expect(draft.businessDayId).toBe(DAY_ID);
    expect(draft.orderTypeId).toBe(DELIVERY_ID);
    expect(draft.lines).toEqual([
      expect.objectContaining({
        productId: PRODUCT_ID,
        productName: 'Online Burger',
        unitPriceMinor: moneyMinor(19_000),
        quantity: 1,
        itemNote: 'No onions',
      }),
    ]);
    expect(draft.delivery).toEqual({
      displayPhone: '01012345678',
      normalizedPhone: '01012345678',
      customerName: 'Online Customer',
      address: 'Nasr City, Cairo',
      zoneId: ZONE_ID,
      zoneLabel: 'Nasr City',
      configuredFeeMinor: moneyMinor(3_000),
      finalFeeMinor: moneyMinor(3_000),
    });
    expect(draft.payment).toEqual({
      mode: 'SINGLE',
      methodId: CASH_ID,
      cashReceivedMinor: moneyMinor(25_000),
    });
  });

  it('rejects a delivery-fee override when the published policy is disabled', () => {
    expect(() =>
      prepareOnlineOrderAcceptanceDraft({
        request: request(),
        workspace: workspace(
          configurationWithCheckout({ 'checkout.allowDeliveryFeeOverride': false }),
        ),
        confirmation: deliveryConfirmation(25_000, 2_500),
        runtime,
      }),
    ).toThrow(/canonical delivery route|configured delivery zone fee|checkout policy/i);
  });

  it('keeps the canonical intake fee when generic delivery-fee overrides are enabled', () => {
    const draft = prepareOnlineOrderAcceptanceDraft({
      request: request(),
      workspace: workspace(
        configurationWithCheckout({ 'checkout.allowDeliveryFeeOverride': true }),
      ),
      confirmation: deliveryConfirmation(),
      runtime,
    });

    expect(draft.delivery.finalFeeMinor).toBe(moneyMinor(3_000));
    expect(draft.delivery.configuredFeeMinor).toBe(moneyMinor(3_000));
  });

  it('rejects worker delivery authority that diverges from the canonical intake route', () => {
    const canonicalRequest = {
      ...request(),
      deliveryZoneId: ZONE_ID,
      deliveryZoneName: 'Nasr City',
      deliveryFeeMinor: 3_000,
      deliveryMinimumOrderMinor: 15_000,
      deliveryFallbackUsed: false,
    } as CachedOnlineOrderRequest & {
      readonly deliveryZoneId: DeliveryZoneId;
      readonly deliveryZoneName: string;
      readonly deliveryFeeMinor: number;
      readonly deliveryMinimumOrderMinor: number;
      readonly deliveryFallbackUsed: boolean;
    };

    expect(() =>
      prepareOnlineOrderAcceptanceDraft({
        request: canonicalRequest,
        workspace: workspace(
          configurationWithCheckout({ 'checkout.allowDeliveryFeeOverride': true }),
        ),
        confirmation: deliveryConfirmation(25_000, 2_500),
        runtime,
      }),
    ).toThrow(/canonical delivery|delivery authority|delivery fee/i);
  });

  it('rejects a zero-price base product even when a paid line makes the online order payable', () => {
    const freeProductId = parseEntityId<ProductId>('12345678-1234-4234-8234-123456789abc');
    const configuration = {
      ...CONFIGURATION,
      products: [
        ...CONFIGURATION.products,
        {
          ...CONFIGURATION.products[0]!,
          id: freeProductId,
          name: 'Unavailable free product',
          priceMinor: moneyMinor(0),
        },
      ],
    };
    const paidRequest = request();
    expect(() =>
      prepareOnlineOrderAcceptanceDraft({
        request: request({
          trustedItems: [
            ...paidRequest.trustedItems,
            {
              productId: freeProductId,
              productName: 'Unavailable free product',
              unitPriceMinor: 0,
              quantity: 1,
              modifiers: [],
              comboBeverage: null,
              note: null,
            },
          ],
          requestedTotalMinor: 22_000,
          paymentAllocations: [{ method: 'CASH', amountMinor: 22_000 }],
        }),
        workspace: workspace(configuration),
        confirmation: deliveryConfirmation(),
        runtime,
      }),
    ).toThrow(/base product|product price/i);
  });

  it('preserves a zero-cost linked modifier and an included beverage for a paid combo', () => {
    const beverageId = parseEntityId<ProductId>('12345678-1234-4234-8234-123456789abc');
    const modifierId = parseEntityId<ModifierId>('01234567-1234-4234-8234-123456789abc');
    const product = CONFIGURATION.products[0]!;
    const configuration = {
      ...CONFIGURATION,
      products: [
        { ...product, isCombo: true },
        { ...product, id: beverageId, name: 'Included drink', priceMinor: moneyMinor(0) },
      ],
      modifiers: [
        {
          id: modifierId,
          shopId: SHOP_ID,
          name: 'Free sauce',
          priceMinor: moneyMinor(0),
          standaloneProductId: null,
          active: true,
          sortOrder: 0,
        },
      ],
      productModifierLinks: [
        { shopId: SHOP_ID, productId: PRODUCT_ID, modifierId, maxQuantity: 1, sortOrder: 0 },
      ],
      comboBeverageOptions: [
        {
          shopId: SHOP_ID,
          comboProductId: PRODUCT_ID,
          beverageProductId: beverageId,
          sortOrder: 0,
        },
      ],
    };
    const draft = prepareOnlineOrderAcceptanceDraft({
      request: request({
        trustedItems: [
          {
            productId: PRODUCT_ID,
            productName: 'Online Burger',
            unitPriceMinor: 19_000,
            quantity: 1,
            modifiers: [{ modifierId, label: 'Free sauce', unitPriceMinor: 0, quantity: 1 }],
            comboBeverage: { productId: beverageId, label: 'Included drink' },
            note: null,
          },
        ],
      }),
      workspace: workspace(configuration),
      confirmation: deliveryConfirmation(),
      runtime,
    });
    expect(draft.lines[0]).toMatchObject({
      unitPriceMinor: 19_000,
      modifiers: [{ modifierId, label: 'Free sauce', unitPriceMinor: 0, quantity: 1 }],
      comboBeverages: [{ productId: beverageId, label: 'Included drink' }],
    });
  });

  it('refuses stale trusted prices instead of silently accepting an old catalog snapshot', () => {
    expect(() =>
      prepareOnlineOrderAcceptanceDraft({
        request: request({
          trustedItems: [
            {
              productId: PRODUCT_ID,
              productName: 'Online Burger',
              unitPriceMinor: 18_000,
              quantity: 1,
              modifiers: [],
              comboBeverage: null,
              note: null,
            },
          ],
          itemsSubtotalMinor: 18_000,
        }),
        workspace: workspace(),
        confirmation: deliveryConfirmation(),
        runtime,
      }),
    ).toThrow(/catalog|price/i);
  });

  it('blocks finalization when fulfillment or delivery authority is missing', () => {
    expect(() =>
      prepareOnlineOrderAcceptanceDraft({
        request: request(),
        workspace: workspace(),
        confirmation: {
          orderTypeId: TAKE_AWAY_ID,
          deliveryZoneId: null,
          finalDeliveryFeeMinor: null,
          payment: { mode: 'SINGLE', methodId: CASH_ID, cashReceivedMinor: moneyMinor(25_000) },
        },
        runtime,
      }),
    ).toThrow(/fulfillment|delivery/i);
  });

  it('rejects a POS-only payment method before ONLINE acceptance can reach placement', () => {
    expect(() =>
      prepareOnlineOrderAcceptanceDraft({
        request: request(),
        workspace: workspace(configurationWithCheckout({}, 'POS')),
        confirmation: deliveryConfirmation(),
        runtime,
      }),
    ).toThrow(/payment.*online|online.*payment/i);
  });

  it('rejects an ONLINE request below the effective published minimum before placement', () => {
    expect(() =>
      prepareOnlineOrderAcceptanceDraft({
        request: request(),
        workspace: workspace(configurationWithCheckout({ 'checkout.minimumOrderMinor': 20_000 })),
        confirmation: deliveryConfirmation(),
        runtime,
      }),
    ).toThrow(/minimum order/i);
  });

  it('uses published service charge and tax when validating worker-confirmed cash authority', () => {
    expect(() =>
      prepareOnlineOrderAcceptanceDraft({
        request: request(),
        workspace: workspace(
          configurationWithCheckout({
            'checkout.minimumOrderMinor': 0,
            'checkout.serviceChargeBps': 1_000,
            'checkout.taxBps': 1_400,
          }),
        ),
        confirmation: deliveryConfirmation(25_000),
        runtime,
      }),
    ).toThrow(/cash received|payment/i);

    expect(() =>
      prepareOnlineOrderAcceptanceDraft({
        request: request(),
        workspace: workspace(
          configurationWithCheckout({
            'checkout.minimumOrderMinor': 0,
            'checkout.serviceChargeBps': 1_000,
            'checkout.taxBps': 1_400,
          }),
        ),
        confirmation: deliveryConfirmation(30_000),
        runtime,
      }),
    ).not.toThrow();
  });
});

describe('OperationsOnlineOrderAcceptanceService', () => {
  it('places through OperationsOrdersService authority with the reserved processing order id', async () => {
    const placement = { ok: true as const, value: { order: { id: PROCESSING_ORDER_ID } } };
    const orders = {
      loadWorkspace: vi.fn().mockResolvedValue({ ok: true, value: workspace() }),
      placeOrder: vi.fn().mockResolvedValue(placement),
    };
    const service = new OperationsOnlineOrderAcceptanceService(orders, runtime);

    await expect(
      service.accept(request({ onlineOrderNumber: 'ON-1234' }), deliveryConfirmation()),
    ).resolves.toBe(placement);

    expect(orders.loadWorkspace).toHaveBeenCalledWith(`online-order:${REQUEST_ID}`);
    expect(orders.placeOrder).toHaveBeenCalledWith(
      expect.objectContaining({ checkoutIntentKey: REQUEST_ID }),
      { source: 'ONLINE', orderId: PROCESSING_ORDER_ID, onlineOrderNumber: 'ON-1234' },
    );
  });
});
