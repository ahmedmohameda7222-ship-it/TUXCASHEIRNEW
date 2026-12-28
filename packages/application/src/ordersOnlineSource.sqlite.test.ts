import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  instant,
  moneyMinor,
  parseEntityId,
  type BusinessDayId,
  type DraftLineId,
  type MenuCategoryId,
  type ModifierId,
  type OperationsConfigurationSnapshot,
  type OrderDraft,
  type OrderId,
  type OrderTypeId,
  type PaymentMethodId,
  type ProductId,
  type ShopId,
  type WorkerId,
  type WorkerSessionId,
} from '@tux/domain';
import {
  SqliteOperationsDatabase,
  SqliteOperatorSessionReadModel,
  SqliteOrderDraftStore,
} from '@tux/persistence/sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { ApplicationCommandCoordinator } from './commandCoordinator';
import { OperationsOrdersService } from './orders';
import type { OrderRewardAuthority } from './orderRewards';

const SHOP_ID = parseEntityId<ShopId>('11111111-1111-4111-8111-111111111111');
const WORKER_ID = parseEntityId<WorkerId>('22222222-2222-4222-8222-222222222222');
const DAY_ID = parseEntityId<BusinessDayId>('33333333-3333-4333-8333-333333333333');
const CATEGORY_ID = parseEntityId<MenuCategoryId>('44444444-4444-4444-8444-444444444444');
const PRODUCT_ID = parseEntityId<ProductId>('55555555-5555-4555-8555-555555555555');
const ORDER_TYPE_ID = parseEntityId<OrderTypeId>('66666666-6666-4666-8666-666666666666');
const PAYMENT_ID = parseEntityId<PaymentMethodId>('77777777-7777-4777-8777-777777777777');
const RESERVED_ORDER_ID = parseEntityId<OrderId>('88888888-8888-4888-8888-888888888888');
const AT = instant('2026-09-08T10:30:00.000Z');
const temporaryDirectories: string[] = [];

interface CheckoutFixtureSettings {
  readonly settingsVersion: number;
  readonly minimumOrderMinor: number;
  readonly serviceChargeBps: number;
  readonly taxBps: number;
  readonly allowDiscountStacking?: boolean;
}

function configuration(
  paymentChannel: 'POS' | 'ONLINE' | 'BOTH' = 'BOTH',
  checkout?: CheckoutFixtureSettings,
  configurationVersion = 1,
): OperationsConfigurationSnapshot {
  return {
    shopId: SHOP_ID,
    version: configurationVersion,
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
        id: ORDER_TYPE_ID,
        shopId: SHOP_ID,
        name: 'Take Away',
        behavior: 'TAKE_AWAY',
        active: true,
        sortOrder: 0,
      },
    ],
    paymentMethods: [
      {
        id: PAYMENT_ID,
        shopId: SHOP_ID,
        displayName: 'Cash',
        logicType: 'CASH',
        requiresReconciliation: true,
        active: true,
        sortOrder: 0,
        channel: paymentChannel,
      },
    ],
    deliveryZones: [],
    ...(checkout === undefined
      ? {}
      : {
          settings: {
            version: checkout.settingsVersion,
            values: {
              'checkout.minimumOrderMinor': checkout.minimumOrderMinor,
              'checkout.serviceChargeBps': checkout.serviceChargeBps,
              'checkout.taxBps': checkout.taxBps,
              'checkout.allowDiscountStacking': checkout.allowDiscountStacking ?? false,
            },
            shopIdentity: {
              shopId: SHOP_ID,
              displayName: 'TUX',
              address: null,
              phone: null,
              latitude: null,
              longitude: null,
              timezone: 'Africa/Cairo' as const,
              lifecycleState: 'ACTIVE' as const,
              temporaryClosed: false,
              onlineOrdersPaused: false,
            },
            weeklyHours: [],
            specialHours: [],
            paymentMethodZoneRules: [],
          },
        }),
  };
}

function draft(intentKey: string, reward?: OrderDraft['reward']): OrderDraft {
  return {
    shopId: SHOP_ID,
    businessDayId: DAY_ID,
    draftScopeId: 'orders-online-source-test',
    revision: 0,
    updatedAt: AT,
    checkoutIntentKey: intentKey,
    orderTypeId: ORDER_TYPE_ID,
    lines: [
      {
        id: parseEntityId<DraftLineId>('99999999-9999-4999-8999-999999999999'),
        productId: PRODUCT_ID,
        productName: 'Online Burger',
        unitPriceMinor: moneyMinor(19_000),
        quantity: 1,
        modifiers: [],
        comboBeverages: [],
        itemNote: null,
        addedSequence: 1,
      },
    ],
    orderNote: null,
    discountMinor: moneyMinor(0),
    ...(reward === undefined ? {} : { reward }),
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
    payment: {
      mode: 'SINGLE',
      methodId: PAYMENT_ID,
      cashReceivedMinor: moneyMinor(30_000),
    },
  };
}

async function fixture(
  paymentChannel: 'POS' | 'ONLINE' | 'BOTH' = 'BOTH',
  checkout?: CheckoutFixtureSettings,
  configurationVersion = 1,
  rewardAuthority?: OrderRewardAuthority,
) {
  const directory = await mkdtemp(join(tmpdir(), 'tux-order-source-'));
  temporaryDirectories.push(directory);
  const path = join(directory, 'operations.sqlite3');
  const database = new SqliteOperationsDatabase(path);
  await database.initialize();
  await database.transaction(async (transaction) => {
    await transaction.shops.put({ id: SHOP_ID, name: 'TUX', active: true });
    await transaction.workers.put({
      id: WORKER_ID,
      shopId: SHOP_ID,
      displayName: 'Worker',
      pinHash: 'test-only',
      active: true,
    });
    await transaction.businessDays.put({
      id: DAY_ID,
      shopId: SHOP_ID,
      status: 'OPEN',
      startedAt: AT,
      endedAt: null,
      startedByWorkerId: WORKER_ID,
      endedByWorkerId: null,
      lastAllocatedDisplayOrderNo: 0,
    });
    await transaction.workerSessions.put({
      id: parseEntityId<WorkerSessionId>('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
      shopId: SHOP_ID,
      businessDayId: DAY_ID,
      workerId: WORKER_ID,
      startedAt: AT,
      endedAt: null,
    });
    await transaction.configuration.put(
      configuration(paymentChannel, checkout, configurationVersion),
    );
  });

  const readModel = new SqliteOperatorSessionReadModel(path);
  const draftStore = new SqliteOrderDraftStore(path);
  await draftStore.initialize();
  let sequence = 0;
  const service = new OperationsOrdersService(
    database,
    readModel,
    draftStore,
    {
      now: () => AT,
      createUuid: () => `bbbbbbbb-bbbb-4bbb-8bbb-${String(++sequence).padStart(12, '0')}`,
    },
    new ApplicationCommandCoordinator(),
    { print: async () => ({ ok: true as const }) },
    rewardAuthority,
  );

  return { database, readModel, draftStore, service };
}

async function closeFixture(test: Awaited<ReturnType<typeof fixture>>) {
  await test.readModel.close();
  await test.draftStore.close();
  await test.database.close();
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('OperationsOrdersService placement origin', () => {
  it('keeps normal checkout source POS by default', async () => {
    const test = await fixture();
    const result = await test.service.placeOrder(draft('cccccccc-cccc-4ccc-8ccc-cccccccccccc'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.order.source).toBe('POS');
    await closeFixture(test);
  });

  it('rejects POS checkout based on an older menu version without committing or losing the draft', async () => {
    const test = await fixture();
    const requested = draft('c1234567-aaaa-4aaa-8aaa-123456789012');
    try {
      await test.database.transaction((tx) =>
        tx.configuration.put(configuration('BOTH', undefined, 2)),
      );
      const stale = await test.service.placeOrder(requested, {
        source: 'POS',
        expectedConfigurationVersion: 1,
      });
      expect(stale).toMatchObject({
        ok: false,
        error: { code: 'CONFLICT_ERROR', currentConfigurationVersion: 2 },
      });
      const existing = await test.database.transaction((tx) =>
        tx.orders.getByIdempotencyKey(SHOP_ID, requested.checkoutIntentKey),
      );
      expect(existing).toBeNull();
      const verified = await test.service.placeOrder(requested, {
        source: 'POS',
        expectedConfigurationVersion: 2,
      });
      expect(verified.ok).toBe(true);
    } finally {
      await closeFixture(test);
    }
  });

  it('allocates independent daily visible POS identities across interleaved online checkout and replay', async () => {
    const test = await fixture();
    try {
      const a = await test.service.placeOrder(draft('10101010-1010-4010-8010-101010101010'));
      const onlineDraft = draft('20202020-2020-4020-8020-202020202020');
      const online = await test.service.placeOrder(onlineDraft, {
        source: 'ONLINE',
        orderId: RESERVED_ORDER_ID,
        onlineOrderNumber: 'ON-500',
      });
      const replay = await test.service.placeOrder(onlineDraft, {
        source: 'ONLINE',
        orderId: RESERVED_ORDER_ID,
        onlineOrderNumber: 'ON-500',
      });
      const b = await test.service.placeOrder(draft('30303030-3030-4030-8030-303030303030'));
      expect(a).toMatchObject({
        ok: true,
        value: { order: { displayOrderNo: 1, posOrderNumber: 1, displayOrderLabel: 'POS-1' } },
      });
      expect(online).toMatchObject({
        ok: true,
        value: { order: { displayOrderNo: 2, displayOrderLabel: 'ON-500' } },
      });
      expect(replay).toMatchObject({
        ok: true,
        value: { order: { id: RESERVED_ORDER_ID, displayOrderNo: 2 } },
      });
      expect(b).toMatchObject({
        ok: true,
        value: { order: { displayOrderNo: 3, posOrderNumber: 2, displayOrderLabel: 'POS-2' } },
      });
      if (!b.ok) throw new Error('placement failed');
      await expect(
        test.database.transaction((tx) =>
          tx.orders.insert({
            ...b.value.order,
            id: parseEntityId<OrderId>('40404040-4040-4040-8040-404040404040'),
            idempotencyKey: 'duplicate-visible',
            displayOrderNo: 4,
          }),
        ),
      ).rejects.toThrow();
    } finally {
      await closeFixture(test);
    }
  });
  it('uses the worker-confirmed reserved remote identity only for explicit ONLINE placement', async () => {
    const test = await fixture();
    const result = await test.service.placeOrder(draft('dddddddd-dddd-4ddd-8ddd-dddddddddddd'), {
      source: 'ONLINE',
      orderId: RESERVED_ORDER_ID,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.order.source).toBe('ONLINE');
    expect(result.value.order.id).toBe(RESERVED_ORDER_ID);

    const persisted = await test.database.transaction((transaction) =>
      transaction.orders.getById(RESERVED_ORDER_ID),
    );
    expect(persisted?.source).toBe('ONLINE');
    expect(persisted?.id).toBe(RESERVED_ORDER_ID);

    await closeFixture(test);
  });

  it('rejects an ONLINE-only payment method at the trusted POS placement boundary', async () => {
    const test = await fixture('ONLINE');
    const result = await test.service.placeOrder(draft('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/payment.*pos|pos.*payment/i);
    await closeFixture(test);
  });

  it('accepts an ONLINE-only payment method for explicit ONLINE placement', async () => {
    const test = await fixture('ONLINE');
    const result = await test.service.placeOrder(draft('ffffffff-ffff-4fff-8fff-ffffffffffff'), {
      source: 'ONLINE',
      orderId: RESERVED_ORDER_ID,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.order.source).toBe('ONLINE');
    await closeFixture(test);
  });

  it('rejects a POS order below the effective published minimum', async () => {
    const test = await fixture('BOTH', {
      settingsVersion: 4,
      minimumOrderMinor: 20_000,
      serviceChargeBps: 0,
      taxBps: 0,
    });
    const result = await test.service.placeOrder(draft('11111111-aaaa-4aaa-8aaa-111111111111'));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/minimum order/i);
    await closeFixture(test);
  });

  it('applies published service charge and tax to the trusted total and immutable order snapshot', async () => {
    const test = await fixture(
      'BOTH',
      {
        settingsVersion: 7,
        minimumOrderMinor: 5_000,
        serviceChargeBps: 1_000,
        taxBps: 1_400,
      },
      12,
    );
    const result = await test.service.placeOrder(draft('22222222-aaaa-4aaa-8aaa-222222222222'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.order.itemsSubtotalMinor).toBe(19_000);
    expect(result.value.order.serviceChargeMinor).toBe(1_900);
    expect(result.value.order.taxMinor).toBe(2_926);
    expect(result.value.order.totalMinor).toBe(23_826);
    expect(result.value.order.checkoutSnapshot).toMatchObject({
      configurationVersion: 12,
      settingsVersion: 7,
      channel: 'POS',
      minimumOrderMinor: 5_000,
      serviceChargeBps: 1_000,
      serviceChargeMinor: 1_900,
      taxBps: 1_400,
      taxMinor: 2_926,
    });

    await closeFixture(test);
  });

  it('fails closed when a reward is requested without an online reservation authority', async () => {
    const test = await fixture();
    const result = await test.service.placeOrder(
      draft('55555555-aaaa-4aaa-8aaa-555555555555', {
        promotionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        loyaltyPointsToRedeem: 0,
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('REWARD_REQUIRES_ONLINE_RESERVATION');
    }
    await closeFixture(test);
  });

  it('applies the same authoritative reward snapshot to POS and ONLINE placement', async () => {
    const channels: string[] = [];
    const reservation = {
      id: '12121212-1212-4121-8121-121212121212',
      expiresAt: instant('2026-09-08T10:40:00.000Z'),
      replayed: false,
      snapshot: {
        configurationVersion: 3,
        rewardDiscountMinor: moneyMinor(2_000),
        promotion: {
          id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          name: 'Plan 5 reward',
          kind: 'FIXED' as const,
          version: 3,
          percentBasisPoints: null,
          fixedDiscountMinor: moneyMinor(2_000),
          freeProductId: null,
          minimumOrderMinor: moneyMinor(0),
          channel: 'BOTH' as const,
          promotionDiscountMinor: moneyMinor(2_000),
        },
        loyalty: null,
      },
    };
    const rewardAuthority: OrderRewardAuthority = {
      reserve: async (input) => {
        channels.push(input.channel);
        return { ok: true as const, value: reservation };
      },
      claim: async () => ({
        ok: true as const,
        value: { ...reservation, replayed: true },
      }),
      release: async () => undefined,
    };

    const pos = await fixture('BOTH', undefined, 1, rewardAuthority);
    const posResult = await pos.service.placeOrder(
      draft('66666666-aaaa-4aaa-8aaa-666666666666', {
        promotionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        loyaltyPointsToRedeem: 0,
      }),
    );
    expect(posResult.ok).toBe(true);
    if (posResult.ok) {
      expect(posResult.value.order.discountMinor).toBe(2_000);
      expect(posResult.value.order.totalMinor).toBe(17_000);
      expect(posResult.value.order.rewardReservationId).toBe(
        '12121212-1212-4121-8121-121212121212',
      );
      expect(posResult.value.order.checkoutSnapshot).toMatchObject({
        manualDiscountMinor: 0,
        rewardDiscountMinor: 2_000,
      });
    }
    await closeFixture(pos);

    const online = await fixture('BOTH', undefined, 1, rewardAuthority);
    const onlineResult = await online.service.placeOrder(
      draft('77777777-aaaa-4aaa-8aaa-777777777777', {
        promotionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        loyaltyPointsToRedeem: 0,
      }),
      { source: 'ONLINE', orderId: RESERVED_ORDER_ID },
    );
    expect(onlineResult.ok).toBe(true);
    if (onlineResult.ok) {
      expect(onlineResult.value.order.discountMinor).toBe(2_000);
      expect(onlineResult.value.order.appliedRewardSnapshot).toEqual(
        posResult.ok ? posResult.value.order.appliedRewardSnapshot : null,
      );
    }
    expect(channels).toEqual(['POS', 'ONLINE']);
    await closeFixture(online);
  });

  it('replays a durable reward claim before local commit after the original lease expires', async () => {
    const claimed: string[] = [];
    const reservation = {
      id: '14141414-1414-4141-8141-141414141414',
      expiresAt: instant('2026-09-08T10:20:00.000Z'),
      replayed: true,
      snapshot: {
        configurationVersion: 4,
        rewardDiscountMinor: moneyMinor(500),
        promotion: {
          id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          name: 'Claimed reward',
          kind: 'FIXED' as const,
          version: 4,
          percentBasisPoints: null,
          fixedDiscountMinor: moneyMinor(500),
          freeProductId: null,
          minimumOrderMinor: moneyMinor(0),
          channel: 'BOTH' as const,
          promotionDiscountMinor: moneyMinor(500),
        },
        loyalty: null,
      },
    };
    const rewardAuthority: OrderRewardAuthority = {
      reserve: async () => ({ ok: true as const, value: reservation }),
      claim: async (input) => {
        claimed.push(`${input.reservationId}:${input.checkoutIntentId}`);
        return { ok: true as const, value: reservation };
      },
      release: async () => undefined,
    };

    const test = await fixture('BOTH', undefined, 1, rewardAuthority);
    const requested = draft('99999999-aaaa-4aaa-8aaa-999999999999', {
      promotionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      loyaltyPointsToRedeem: 0,
    });
    const result = await test.service.placeOrder(requested);

    expect(result.ok).toBe(true);
    expect(claimed).toEqual([
      '14141414-1414-4141-8141-141414141414:99999999-aaaa-4aaa-8aaa-999999999999',
    ]);
    const persisted = await test.database.transaction((transaction) =>
      transaction.orders.getByIdempotencyKey(SHOP_ID, requested.checkoutIntentKey),
    );
    expect(persisted?.rewardReservationId).toBe('14141414-1414-4141-8141-141414141414');
    await closeFixture(test);
  });

  it('releases a reward before local commit when stacking is forbidden', async () => {
    const released: string[] = [];
    const rewardAuthority: OrderRewardAuthority = {
      reserve: async () => ({
        ok: true as const,
        value: {
          id: '13131313-1313-4131-8131-131313131313',
          expiresAt: instant('2026-09-08T10:40:00.000Z'),
          replayed: false,
          snapshot: {
            configurationVersion: 1,
            rewardDiscountMinor: moneyMinor(1_000),
            promotion: null,
            loyalty: {
              pointsRedeemed: 10,
              redemptionMinorPerPoint: moneyMinor(100),
              redemptionValueMinor: moneyMinor(1_000),
            },
          },
        },
      }),
      claim: async () => {
        throw new Error('claim must not run before stacking validation');
      },
      release: async ({ reservationId }) => {
        released.push(reservationId);
      },
    };
    const test = await fixture('BOTH', undefined, 1, rewardAuthority);
    const requested = {
      ...draft('88888888-aaaa-4aaa-8aaa-888888888888', {
        promotionId: null,
        loyaltyPointsToRedeem: 10,
      }),
      discountMinor: moneyMinor(500),
    };
    const result = await test.service.placeOrder(requested);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('REWARD_NOT_AVAILABLE');
    expect(released).toEqual(['13131313-1313-4131-8131-131313131313']);
    const persisted = await test.database.transaction((transaction) =>
      transaction.orders.getByIdempotencyKey(SHOP_ID, requested.checkoutIntentKey),
    );
    expect(persisted).toBeNull();
    await closeFixture(test);
  });

  it('requires promotion-level configured stacking before combining a promotion with a manual discount', async () => {
    const released: string[] = [];
    const reservation = {
      id: '15151515-1515-4151-8151-151515151515',
      expiresAt: instant('2026-09-08T10:40:00.000Z'),
      replayed: false,
      snapshot: {
        configurationVersion: 5,
        rewardDiscountMinor: moneyMinor(1_000),
        promotion: {
          id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          name: 'One-level promotion',
          kind: 'FIXED' as const,
          version: 5,
          percentBasisPoints: null,
          fixedDiscountMinor: moneyMinor(1_000),
          freeProductId: null,
          minimumOrderMinor: moneyMinor(0),
          channel: 'BOTH' as const,
          promotionDiscountMinor: moneyMinor(1_000),
          stackingPolicy: 'ONE_ORDER_LEVEL' as const,
        },
        loyalty: null,
      },
    };
    const rewardAuthority: OrderRewardAuthority = {
      reserve: async () => ({ ok: true as const, value: reservation }),
      claim: async () => ({ ok: true as const, value: reservation }),
      release: async ({ reservationId }) => {
        released.push(reservationId);
      },
    };
    const test = await fixture(
      'BOTH',
      {
        settingsVersion: 6,
        minimumOrderMinor: 0,
        serviceChargeBps: 0,
        taxBps: 0,
        allowDiscountStacking: true,
      },
      6,
      rewardAuthority,
    );
    const requested = {
      ...draft('abababab-aaaa-4aaa-8aaa-abababababab', {
        promotionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        loyaltyPointsToRedeem: 0,
      }),
      discountMinor: moneyMinor(500),
    };

    const result = await test.service.placeOrder(requested);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('REWARD_NOT_AVAILABLE');
    expect(released).toEqual(['15151515-1515-4151-8151-151515151515']);
    await closeFixture(test);
  });

  it('keeps an earlier checkout snapshot unchanged after a later settings publication', async () => {
    const test = await fixture(
      'BOTH',
      {
        settingsVersion: 1,
        minimumOrderMinor: 0,
        serviceChargeBps: 1_000,
        taxBps: 0,
      },
      1,
    );
    const first = await test.service.placeOrder(draft('33333333-aaaa-4aaa-8aaa-333333333333'));
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.value.order.totalMinor).toBe(20_900);

    await test.database.transaction((transaction) =>
      transaction.configuration.put(
        configuration(
          'BOTH',
          {
            settingsVersion: 2,
            minimumOrderMinor: 0,
            serviceChargeBps: 2_000,
            taxBps: 0,
          },
          2,
        ),
      ),
    );

    const second = await test.service.placeOrder(draft('44444444-aaaa-4aaa-8aaa-444444444444'));
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.value.order.totalMinor).toBe(22_800);
    expect(first.value.order.totalMinor).toBe(20_900);
    expect(first.value.order.checkoutSnapshot).toMatchObject({
      configurationVersion: 1,
      settingsVersion: 1,
      serviceChargeMinor: 1_900,
    });
    expect(second.value.order.checkoutSnapshot).toMatchObject({
      configurationVersion: 2,
      settingsVersion: 2,
      serviceChargeMinor: 3_800,
    });

    await closeFixture(test);
  });
});

describe('Adversarial current published modifier relation on POS retry', () => {
  for (const change of ['UNLINK', 'REDUCE_MAX', 'DEACTIVATE'] as const) {
    it(
      'never commits selection that was invalidated by ' +
        change +
        ' after stale revision acknowledgement',
      async () => {
        const test = await fixture();
        const modifierId = parseEntityId<ModifierId>('aaaa1111-2222-4333-8444-555555555555');
        const original = configuration();
        const modifier = {
          id: modifierId,
          shopId: SHOP_ID,
          name: 'Fresh direct extra',
          priceMinor: moneyMinor(1000),
          active: true,
          sortOrder: 0,
          standaloneProductId: null,
        };
        const link = {
          shopId: SHOP_ID,
          productId: PRODUCT_ID,
          modifierId,
          maxQuantity: 2,
          sortOrder: 0,
        };
        await test.database.transaction((tx) =>
          tx.configuration.put({
            ...original,
            modifiers: [modifier],
            productModifierLinks: [link],
          }),
        );
        const base = draft('ca123456-aaaa-4aaa-8aaa-123456789012');
        const requested: OrderDraft = {
          ...base,
          lines: [
            {
              ...base.lines[0]!,
              modifiers: [
                {
                  modifierId,
                  label: modifier.name,
                  unitPriceMinor: modifier.priceMinor,
                  quantity: 2,
                },
              ],
            },
          ],
        };
        const updated = {
          ...original,
          version: 2,
          modifiers: [{ ...modifier, active: change !== 'DEACTIVATE' }],
          productModifierLinks:
            change === 'UNLINK' ? [] : [{ ...link, maxQuantity: change === 'REDUCE_MAX' ? 1 : 2 }],
        };
        try {
          await test.database.transaction((tx) => tx.configuration.put(updated));
          const first = await test.service.placeOrder(requested, {
            source: 'POS',
            expectedConfigurationVersion: 1,
          });
          expect(first).toMatchObject({
            ok: false,
            error: { code: 'CONFLICT_ERROR', currentConfigurationVersion: 2 },
          });
          expect(
            await test.database.transaction((tx) =>
              tx.orders.getByIdempotencyKey(SHOP_ID, requested.checkoutIntentKey),
            ),
          ).toBeNull();
          const retry = await test.service.placeOrder(requested, {
            source: 'POS',
            expectedConfigurationVersion: 2,
          });
          const persisted = await test.database.transaction((tx) =>
            tx.orders.getByIdempotencyKey(SHOP_ID, requested.checkoutIntentKey),
          );
          console.log(
            'ACTUAL STALE MODIFIER RETRY',
            change,
            JSON.stringify({ ok: retry.ok, persisted: persisted?.items[0]?.modifiers ?? null }),
          );
          expect(persisted).toBeNull();
          expect(retry).toMatchObject({ ok: false });
          // Repair and place the same intent, exactly once; the rejected attempt
          // has not consumed the POS counter or created a payment/order.
          const quantity = change === 'REDUCE_MAX' ? 1 : 0;
          const repaired: OrderDraft = {
            ...requested,
            lines: [
              {
                ...requested.lines[0]!,
                modifiers:
                  quantity === 0 ? [] : [{ ...requested.lines[0]!.modifiers[0]!, quantity }],
              },
            ],
          };
          const placed = await test.service.placeOrder(repaired, {
            source: 'POS',
            expectedConfigurationVersion: 2,
          });
          expect(placed).toMatchObject({
            ok: true,
            value: {
              order: { posOrderNumber: 1, totalMinor: 19000 + 1000 * quantity },
            },
          });
          const replay = await test.service.placeOrder(repaired, {
            source: 'POS',
            expectedConfigurationVersion: 2,
          });
          expect(replay).toMatchObject({ ok: true, value: { replayed: true } });
          expect(
            await test.database.transaction((tx) =>
              tx.orders.getByIdempotencyKey(SHOP_ID, repaired.checkoutIntentKey),
            ),
          ).toMatchObject({
            totalMinor: 19000 + 1000 * quantity,
            items: [{ modifiers: repaired.lines[0]!.modifiers }],
          });
        } finally {
          await closeFixture(test);
        }
      },
    );
  }
});

it('preserves trusted ONLINE modifier snapshots during placement after publication removes link', async () => {
  const test = await fixture();
  try {
    const modifierId = parseEntityId<ModifierId>('aaaa1111-2222-4333-8444-555555555555');
    const base = draft('ca123456-aaaa-4aaa-8aaa-123456789013');
    await test.database.transaction((tx) =>
      tx.configuration.put(configuration('BOTH', undefined, 2)),
    );
    const trustedOnlineDraft: OrderDraft = {
      ...base,
      lines: [
        {
          ...base.lines[0]!,
          modifiers: [
            {
              modifierId,
              label: 'Accepted extra snapshot',
              unitPriceMinor: moneyMinor(1000),
              quantity: 2,
            },
          ],
        },
      ],
    };
    const placed = await test.service.placeOrder(trustedOnlineDraft, {
      source: 'ONLINE',
      orderId: RESERVED_ORDER_ID,
      onlineOrderNumber: 'ON-711',
    });
    expect(placed).toMatchObject({
      ok: true,
      value: {
        order: {
          source: 'ONLINE',
          totalMinor: 21000,
          items: [{ modifiers: trustedOnlineDraft.lines[0]!.modifiers }],
        },
      },
    });
  } finally {
    await closeFixture(test);
  }
});
