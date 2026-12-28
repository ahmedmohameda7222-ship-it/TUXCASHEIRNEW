import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  instant,
  moneyMinor,
  parseEntityId,
  stockQuantityMicros,
  type BusinessDayId,
  type DraftLineId,
  type InventoryItemId,
  type InventoryMovementId,
  type OrderId,
  type MenuCategoryId,
  type OperationsConfigurationSnapshot,
  type OrderDraft,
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
import { OperationsOrdersBoardService } from './ordersBoard';

const SHOP_ID = parseEntityId<ShopId>('11111111-1111-4111-8111-111111111111');
const OTHER_SHOP_ID = parseEntityId<ShopId>('11111111-1111-4111-8111-111111111112');
const WORKER_ID = parseEntityId<WorkerId>('22222222-2222-4222-8222-222222222222');
const DAY_ID = parseEntityId<BusinessDayId>('33333333-3333-4333-8333-333333333333');
const CATEGORY_ID = parseEntityId<MenuCategoryId>('44444444-4444-4444-8444-444444444444');
const PRODUCT_ID = parseEntityId<ProductId>('55555555-5555-4555-8555-555555555555');
const INVENTORY_ITEM_ID = parseEntityId<InventoryItemId>('66666666-6666-4666-8666-666666666666');
const ORDER_TYPE_ID = parseEntityId<OrderTypeId>('77777777-7777-4777-8777-777777777777');
const PAYMENT_ID = parseEntityId<PaymentMethodId>('88888888-8888-4888-8888-888888888888');
const AT = instant('2026-09-19T02:00:00.000Z');
const temporaryDirectories: string[] = [];

const CONFIGURATION: OperationsConfigurationSnapshot = {
  shopId: SHOP_ID,
  version: 1,
  updatedAt: AT,
  categories: [{ id: CATEGORY_ID, shopId: SHOP_ID, name: 'Food', sortOrder: 0, active: true }],
  products: [
    {
      id: PRODUCT_ID,
      shopId: SHOP_ID,
      categoryId: CATEGORY_ID,
      name: 'Inventory Burger',
      description: null,
      priceMinor: moneyMinor(10_000),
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
  recipeLines: [
    {
      shopId: SHOP_ID,
      productId: PRODUCT_ID,
      inventoryItemId: INVENTORY_ITEM_ID,
      quantityMicros: stockQuantityMicros(500_000),
    },
  ],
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
    },
  ],
  deliveryZones: [],
};

function draft(intentKey: string, shopId: ShopId = SHOP_ID, priceMinor = 10_000): OrderDraft {
  return {
    shopId,
    businessDayId: DAY_ID,
    draftScopeId: 'inventory-lifecycle',
    revision: 0,
    updatedAt: AT,
    checkoutIntentKey: intentKey,
    orderTypeId: ORDER_TYPE_ID,
    lines: [
      {
        id: parseEntityId<DraftLineId>('99999999-9999-4999-8999-999999999999'),
        productId: PRODUCT_ID,
        productName: 'Inventory Burger',
        unitPriceMinor: moneyMinor(priceMinor),
        quantity: 1,
        modifiers: [],
        comboBeverages: [],
        itemNote: null,
        addedSequence: 1,
      },
    ],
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
    payment: {
      mode: 'SINGLE',
      methodId: PAYMENT_ID,
      cashReceivedMinor: moneyMinor(priceMinor),
    },
  };
}

async function fixture(
  initialStockMicros = 5_000_000,
  shopId: ShopId = SHOP_ID,
  unitCostMinor?: number,
  priceMinor = 10_000,
) {
  const directory = await mkdtemp(join(tmpdir(), 'tux-order-inventory-lifecycle-'));
  temporaryDirectories.push(directory);
  const databasePath = join(directory, 'operations.sqlite3');
  const database = new SqliteOperationsDatabase(databasePath);
  await database.initialize();

  await database.transaction(async (transaction) => {
    await transaction.shops.put({ id: shopId, name: 'TUX', active: true });
    await transaction.workers.put({
      id: WORKER_ID,
      shopId,
      displayName: 'Worker',
      pinHash: 'test-only',
      active: true,
    });
    await transaction.businessDays.put({
      id: DAY_ID,
      shopId,
      status: 'OPEN',
      startedAt: AT,
      endedAt: null,
      startedByWorkerId: WORKER_ID,
      endedByWorkerId: null,
      lastAllocatedDisplayOrderNo: 0,
    });
    await transaction.workerSessions.put({
      id: parseEntityId<WorkerSessionId>('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
      shopId,
      businessDayId: DAY_ID,
      workerId: WORKER_ID,
      startedAt: AT,
      endedAt: null,
    });
    await transaction.configuration.put({
      ...CONFIGURATION,
      shopId,
      categories: CONFIGURATION.categories.map((item) => ({ ...item, shopId })),
      products: CONFIGURATION.products.map((item) => ({
        ...item,
        shopId,
        priceMinor: moneyMinor(priceMinor),
      })),
      recipeLines: CONFIGURATION.recipeLines.map((item) => ({ ...item, shopId })),
      orderTypes: CONFIGURATION.orderTypes.map((item) => ({ ...item, shopId })),
      paymentMethods: CONFIGURATION.paymentMethods.map((item) => ({ ...item, shopId })),
    });
    await transaction.inventory.putItem({
      id: INVENTORY_ITEM_ID,
      shopId,
      name: 'Beef',
      unitLabel: 'g',
      trackingMode: 'RECIPE_TRACKED',
      active: true,
    });
    await transaction.inventory.appendMovement({
      id: parseEntityId<InventoryMovementId>('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
      shopId,
      businessDayId: DAY_ID,
      itemId: INVENTORY_ITEM_ID,
      movementType: 'BULK_STOCK_RECEIVED',
      quantityDeltaMicros: stockQuantityMicros(initialStockMicros),
      idempotencyKey: 'seed-stock',
      workerId: WORKER_ID,
      orderId: null,
      createdAt: AT,
      compensatesMovementId: null,
    });
    if (unitCostMinor !== undefined) {
      await transaction.inventory.putWeightedUnitCost(
        shopId,
        INVENTORY_ITEM_ID,
        moneyMinor(unitCostMinor),
      );
    }
  });

  const readModel = new SqliteOperatorSessionReadModel(databasePath);
  const draftStore = new SqliteOrderDraftStore(databasePath);
  await draftStore.initialize();
  let sequence = 0;
  const runtime = {
    now: () => instant('2026-09-19T02:01:00.000Z'),
    createUuid: () => `cccccccc-cccc-4ccc-8ccc-${String(++sequence).padStart(12, '0')}`,
  };
  const coordinator = new ApplicationCommandCoordinator();
  const orders = new OperationsOrdersService(
    database,
    readModel,
    draftStore,
    runtime,
    coordinator,
    { print: async () => ({ ok: true as const }) },
  );
  const board = new OperationsOrdersBoardService(database, readModel, runtime, coordinator);

  return { database, readModel, draftStore, orders, board };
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

describe('Operations order inventory lifecycle', () => {
  it('reserves on ACTIVE, consumes on DONE, and restores reservation on undo DONE', async () => {
    const test = await fixture();
    try {
      const placed = await test.orders.placeOrder(draft('dddddddd-dddd-4ddd-8ddd-dddddddddddd'));
      expect(placed.ok).toBe(true);
      if (!placed.ok) return;

      let orderMovements = await test.database.transaction((transaction) =>
        transaction.inventory.listMovementsForOrder(placed.value.order.id),
      );
      expect(orderMovements).toHaveLength(1);
      expect(orderMovements[0]).toMatchObject({
        movementType: 'ORDER_RESERVATION',
        quantityDeltaMicros: 0,
        reservedDeltaMicros: 500_000,
      });

      const done = await test.board.markDone(placed.value.order.id);
      expect(done.ok).toBe(true);
      orderMovements = await test.database.transaction((transaction) =>
        transaction.inventory.listMovementsForOrder(placed.value.order.id),
      );
      expect(orderMovements.map((movement) => movement.movementType)).toEqual([
        'ORDER_RESERVATION',
        'ORDER_CONSUMPTION',
      ]);
      expect(orderMovements[1]).toMatchObject({
        quantityDeltaMicros: -500_000,
        reservedDeltaMicros: -500_000,
      });

      const undone = await test.board.undoDone(placed.value.order.id);
      expect(undone.ok).toBe(true);
      orderMovements = await test.database.transaction((transaction) =>
        transaction.inventory.listMovementsForOrder(placed.value.order.id),
      );
      expect(orderMovements.map((movement) => movement.movementType)).toEqual([
        'ORDER_RESERVATION',
        'ORDER_CONSUMPTION',
        'ORDER_CONSUMPTION_REVERSAL',
      ]);
      expect(orderMovements[2]).toMatchObject({
        quantityDeltaMicros: 500_000,
        reservedDeltaMicros: 500_000,
      });

      const doneAgain = await test.board.markDone(placed.value.order.id);
      expect(doneAgain.ok).toBe(true);
      orderMovements = await test.database.transaction((transaction) =>
        transaction.inventory.listMovementsForOrder(placed.value.order.id),
      );
      expect(orderMovements.map((movement) => movement.movementType)).toEqual([
        'ORDER_RESERVATION',
        'ORDER_CONSUMPTION',
        'ORDER_CONSUMPTION_REVERSAL',
        'ORDER_CONSUMPTION',
      ]);
      expect(orderMovements[3]).toMatchObject({
        quantityDeltaMicros: -500_000,
        reservedDeltaMicros: -500_000,
      });
      expect(orderMovements[3]?.idempotencyKey).not.toBe(orderMovements[1]?.idempotencyKey);
    } finally {
      await closeFixture(test);
    }
  });

  it('does not debit or restore an already Owner-compensated rejected consumption during subsequent Done and Undo', async () => {
    const test = await fixture(5_000_000);
    try {
      const placed = await test.orders.placeOrder(draft('75757575-7575-4757-8757-757575757576'));
      if (!placed.ok) throw Error(placed.error.message);
      const id = placed.value.order.id;
      const done = await test.board.markDone(id);
      if (!done.ok) throw Error(done.error.message);
      const rejected = await test.database.transaction(async (tx) =>
        (await tx.inventory.listMovementsForOrder(id)).find(
          (m) => m.movementType === 'ORDER_CONSUMPTION',
        ),
      );
      if (!rejected) throw Error('missing rejected movement');
      const generation = '79000000-0000-4000-8000-000000000001';
      await test.database.transaction(async (tx) => {
        await tx.inventory.appendMovement({
          ...rejected,
          id: parseEntityId<InventoryMovementId>('79000000-0000-4000-8000-000000000002'),
          movementType: 'ADMIN_ADJUSTMENT',
          quantityDeltaMicros: stockQuantityMicros(-rejected.quantityDeltaMicros),
          reservedDeltaMicros: stockQuantityMicros(-(rejected.reservedDeltaMicros ?? 0)),
          idempotencyKey: `owner-review-local-compensation:${generation}:${rejected.id}`,
          workerId: null,
          compensatesMovementId: rejected.id,
        });
        await tx.orders.updateOperationalState({
          ...done.value,
          status: 'ACTIVE',
          lifecycle: {
            revision: 1,
            doneAt: null,
            cancellation: null,
            returned: null,
            ownerReviewGeneration: generation,
          },
        });
      });
      expect(
        await test.database.transaction((tx) => tx.inventory.getBalance(INVENTORY_ITEM_ID)),
      ).toMatchObject({ onHandMicros: 5_000_000, reservedMicros: 500_000 });
      expect((await test.board.markDone(id)).ok).toBe(true);
      expect((await test.board.undoDone(id)).ok).toBe(true);
      const movements = await test.database.transaction((tx) =>
        tx.inventory.listMovementsForOrder(id),
      );
      const reversals = movements.filter((m) => m.movementType === 'ORDER_CONSUMPTION_REVERSAL');
      expect(reversals).toHaveLength(1);
      expect(reversals[0]?.compensatesMovementId).not.toBe(rejected.id);
      expect(
        await test.database.transaction((tx) => tx.inventory.getBalance(INVENTORY_ITEM_ID)),
      ).toMatchObject({ onHandMicros: 5_000_000, reservedMicros: 500_000 });
    } finally {
      await closeFixture(test);
    }
  });

  it('can perform a valid Undo after Owner compensated an earlier rejected Undo instead of ignoring the real consumption', async () => {
    const test = await fixture(5_000_000);
    try {
      const placed = await test.orders.placeOrder(draft('75757575-7575-4757-8757-757575757577'));
      if (!placed.ok) throw Error(placed.error.message);
      const id = placed.value.order.id;
      const done = await test.board.markDone(id);
      if (!done.ok) throw Error(done.error.message);
      const undone = await test.board.undoDone(id);
      if (!undone.ok) throw Error(undone.error.message);
      const rejected = await test.database.transaction(async (tx) =>
        (await tx.inventory.listMovementsForOrder(id)).find(
          (m) => m.movementType === 'ORDER_CONSUMPTION_REVERSAL',
        ),
      );
      if (!rejected) throw Error('missing rejected reversal');
      const generation = '79000000-0000-4000-8000-000000000003';
      await test.database.transaction(async (tx) => {
        await tx.inventory.appendMovement({
          ...rejected,
          id: parseEntityId<InventoryMovementId>('79000000-0000-4000-8000-000000000004'),
          movementType: 'ADMIN_ADJUSTMENT',
          quantityDeltaMicros: stockQuantityMicros(-rejected.quantityDeltaMicros),
          reservedDeltaMicros: stockQuantityMicros(-(rejected.reservedDeltaMicros ?? 0)),
          idempotencyKey: `owner-review-local-compensation:${generation}:${rejected.id}`,
          workerId: null,
          compensatesMovementId: rejected.id,
        });
        await tx.orders.updateOperationalState({
          ...done.value,
          lifecycle: {
            revision: 1,
            doneAt: done.value.lifecycle!.doneAt,
            cancellation: null,
            returned: null,
            ownerReviewGeneration: generation,
          },
        });
      });
      expect(
        await test.database.transaction((tx) => tx.inventory.getBalance(INVENTORY_ITEM_ID)),
      ).toMatchObject({ onHandMicros: 4_500_000, reservedMicros: 0 });
      expect((await test.board.undoDone(id)).ok).toBe(true);
      const movements = await test.database.transaction((tx) =>
        tx.inventory.listMovementsForOrder(id),
      );
      const reversals = movements.filter((m) => m.movementType === 'ORDER_CONSUMPTION_REVERSAL');
      expect(reversals).toHaveLength(2);
      expect(reversals[1]?.compensatesMovementId).toBe(rejected.compensatesMovementId);
      expect(reversals[1]?.idempotencyKey).not.toBe(rejected.idempotencyKey);
      expect(
        await test.database.transaction((tx) => tx.inventory.getBalance(INVENTORY_ITEM_ID)),
      ).toMatchObject({ onHandMicros: 5_000_000, reservedMicros: 500_000 });
    } finally {
      await closeFixture(test);
    }
  });

  it.each([undefined, 0, 125])(
    'does not fabricate COGS when weighted inventory cost is %s',
    async (cost) => {
      const test = await fixture(5_000_000, SHOP_ID, cost);
      try {
        const placed = await test.orders.placeOrder(draft('75757575-7575-4757-8757-757575757575'));
        expect(placed.ok).toBe(true);
        if (!placed.ok) throw Error(placed.error.message);
        expect((await test.board.markDone(placed.value.order.id)).ok).toBe(true);
        const movements = await test.database.transaction((tx) =>
          tx.inventory.listMovementsForOrder(placed.value.order.id),
        );
        expect(movements.at(-1)?.unitCostMinor).toBe(cost);
        expect((await test.board.undoDone(placed.value.order.id)).ok).toBe(true);
        const reversed = await test.database.transaction((tx) =>
          tx.inventory.listMovementsForOrder(placed.value.order.id),
        );
        expect(reversed.at(-1)?.unitCostMinor).toBe(cost);
      } finally {
        await closeFixture(test);
      }
    },
  );

  it('does not consume at stale paid cost after a versioned unknown-cost invalidation; preserves earlier consumption and reversal', async () => {
    const test = await fixture(5_000_000, SHOP_ID, 125);
    try {
      const old = await test.orders.placeOrder(draft('74747474-7474-4747-8747-747474747474'));
      if (!old.ok) throw Error(old.error.message);
      expect((await test.board.markDone(old.value.order.id)).ok).toBe(true);
      await test.database.transaction(async (tx) => {
        await tx.inventory.clearWeightedUnitCost(SHOP_ID, INVENTORY_ITEM_ID);
        await tx.inventory.putWeightedUnitCostRevision(SHOP_ID, INVENTORY_ITEM_ID, 2, null);
      });
      expect((await test.board.undoDone(old.value.order.id)).ok).toBe(true);
      const historic = await test.database.transaction((tx) =>
        tx.inventory.listMovementsForOrder(old.value.order.id),
      );
      expect(
        historic
          .filter(
            (m) =>
              m.movementType === 'ORDER_CONSUMPTION' ||
              m.movementType === 'ORDER_CONSUMPTION_REVERSAL',
          )
          .map((m) => m.unitCostMinor),
      ).toEqual([125, 125]);
      const current = await test.orders.placeOrder(draft('74747474-7474-4747-8747-747474747475'));
      if (!current.ok) throw Error(current.error.message);
      expect((await test.board.markDone(current.value.order.id)).ok).toBe(true);
      const currentMovements = await test.database.transaction((tx) =>
        tx.inventory.listMovementsForOrder(current.value.order.id),
      );
      expect(
        currentMovements.find((m) => m.movementType === 'ORDER_CONSUMPTION')?.unitCostMinor,
      ).toBeUndefined();
    } finally {
      await closeFixture(test);
    }
  });

  it('retains the original reservation when catalog price and recipe change during an ACTIVE order', async () => {
    const test = await fixture(5_000_000, SHOP_ID, 125, 10_000);
    try {
      const first = await test.orders.placeOrder(draft('78787878-7878-4787-8787-787878787878'));
      expect(first.ok).toBe(true);
      if (!first.ok) throw Error(first.error.message);
      await test.database.transaction((tx) =>
        tx.configuration.put({
          ...CONFIGURATION,
          version: 2,
          products: CONFIGURATION.products.map((product) => ({
            ...product,
            priceMinor: moneyMinor(11_000),
          })),
          recipeLines: CONFIGURATION.recipeLines.map((line) => ({
            ...line,
            quantityMicros: stockQuantityMicros(750_000),
          })),
        }),
      );
      const done = await test.board.markDone(first.value.order.id);
      expect(done.ok).toBe(true);
      if (!done.ok) throw Error(done.error.message);
      expect(done.value.totalMinor).toBe(10_000);
      let balance = await test.database.transaction((tx) =>
        tx.inventory.getBalance(INVENTORY_ITEM_ID),
      );
      expect(balance).toMatchObject({ onHandMicros: 4_500_000, reservedMicros: 0 });
      const second = await test.orders.placeOrder(
        draft('79797979-7979-4797-8797-797979797979', SHOP_ID, 11_000),
      );
      expect(second.ok).toBe(true);
      if (!second.ok) throw Error(second.error.message);
      expect(second.value.order.totalMinor).toBe(11_000);
      expect((await test.board.markDone(second.value.order.id)).ok).toBe(true);
      balance = await test.database.transaction((tx) => tx.inventory.getBalance(INVENTORY_ITEM_ID));
      expect(balance).toMatchObject({ onHandMicros: 3_750_000, reservedMicros: 0 });
      const originalMovements = await test.database.transaction((tx) =>
        tx.inventory.listMovementsForOrder(first.value.order.id),
      );
      const nextMovements = await test.database.transaction((tx) =>
        tx.inventory.listMovementsForOrder(second.value.order.id),
      );
      expect(originalMovements.at(-1)).toMatchObject({
        quantityDeltaMicros: -500_000,
        unitCostMinor: 125,
      });
      expect(nextMovements.at(-1)).toMatchObject({
        quantityDeltaMicros: -750_000,
        unitCostMinor: 125,
      });
    } finally {
      await closeFixture(test);
    }
  });

  it('blocks placement when initialized available stock is below the recipe requirement', async () => {
    const test = await fixture(250_000);
    try {
      const placed = await test.orders.placeOrder(draft('abababab-abab-4bab-8bab-abababababab'));
      expect(placed.ok).toBe(false);
      if (placed.ok) return;
      expect(placed.error.code).toBe('CONFLICT_ERROR');
      expect(placed.error.message).toMatch(/insufficient available stock/i);
      expect(placed.error.message).not.toContain(INVENTORY_ITEM_ID);
      expect(placed.error.message).toContain('Beef');

      const balance = await test.database.transaction((transaction) =>
        transaction.inventory.getBalance(INVENTORY_ITEM_ID),
      );
      expect(balance).toMatchObject({
        onHandMicros: 250_000,
        reservedMicros: 0,
        availableMicros: 250_000,
      });
    } finally {
      await closeFixture(test);
    }
  });

  it('consumes an ACTIVE reservation on cancellation when foodPrepared is true', async () => {
    const test = await fixture();
    try {
      const placed = await test.orders.placeOrder(draft('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'));
      expect(placed.ok).toBe(true);
      if (!placed.ok) return;

      const cancelled = await test.board.cancelOrder({
        orderId: placed.value.order.id,
        foodPrepared: true,
        reason: 'Customer changed mind',
      });
      expect(cancelled.ok).toBe(true);

      const orderMovements = await test.database.transaction((transaction) =>
        transaction.inventory.listMovementsForOrder(placed.value.order.id),
      );
      expect(orderMovements.map((movement) => movement.movementType)).toEqual([
        'ORDER_RESERVATION',
        'ORDER_CONSUMPTION',
      ]);
      expect(orderMovements[1]).toMatchObject({
        quantityDeltaMicros: -500_000,
        reservedDeltaMicros: -500_000,
      });
      const balance = await test.database.transaction((transaction) =>
        transaction.inventory.getBalance(INVENTORY_ITEM_ID),
      );
      expect(balance).toMatchObject({
        onHandMicros: 4_500_000,
        reservedMicros: 0,
        availableMicros: 4_500_000,
      });
    } finally {
      await closeFixture(test);
    }
  });

  it('accepts modern pickup unpaid then records changed split once and independent POS number', async () => {
    const test = await fixture();
    const digital = parseEntityId<PaymentMethodId>('88888888-8888-4888-8888-888888888889');
    try {
      await test.database.transaction(async (tx) => {
        const cfg = (await tx.configuration.getForShop(SHOP_ID))!;
        await tx.configuration.put({
          ...cfg,
          paymentMethods: [
            ...cfg.paymentMethods,
            {
              id: digital,
              shopId: SHOP_ID,
              displayName: 'InstaPay',
              logicType: 'DIGITAL',
              requiresReconciliation: true,
              active: true,
              sortOrder: 1,
            },
          ],
        });
      });
      const intent = {
        requestedTotalMinor: 10000,
        paymentPreference: 'CASH' as const,
        paymentAllocations: [{ method: 'CASH' as const, amountMinor: 10000 }],
      };
      const placed = await test.orders.placeOrder(
        { ...draft('11111111-aaaa-4aaa-8aaa-111111111111'), payment: { mode: 'NONE' } },
        {
          source: 'ONLINE',
          orderId: parseEntityId<OrderId>('14141414-1414-4414-8414-141414141414'),
          onlineOrderNumber: 'ON-9',
          onlinePaymentIntent: intent,
          onlineCustomer: { name: 'QA customer', normalizedPhone: '01012345678' },
        },
      );
      expect(placed).toMatchObject({
        ok: true,
        value: { order: { payments: [], onlinePaymentIntent: intent, displayOrderLabel: 'ON-9' } },
      });
      if (!placed.ok) throw new Error(JSON.stringify(placed.error));
      const id = placed.value.order.id;
      expect((await test.board.markDone(id)).ok).toBe(false);
      expect((await test.board.readyForPickup(id)).ok).toBe(true);
      expect(await test.database.transaction((tx) => tx.orders.getById(id))).toMatchObject({
        payments: [],
        onlinePaymentIntent: intent,
        status: 'ACTIVE',
      });
      expect(
        (
          await test.board.markDone(id, {
            mode: 'SPLIT',
            methodAId: PAYMENT_ID,
            amountAMinor: moneyMinor(0),
            methodBId: digital,
          })
        ).ok,
      ).toBe(false);
      expect(await test.database.transaction((tx) => tx.orders.getById(id))).toMatchObject({
        payments: [],
        status: 'ACTIVE',
      });
      const done = await test.board.markDone(id, {
        mode: 'SPLIT',
        methodAId: PAYMENT_ID,
        amountAMinor: moneyMinor(4001),
        methodBId: digital,
      });
      expect(done).toMatchObject({
        ok: true,
        value: {
          status: 'DONE',
          onlinePaymentIntent: intent,
          onlinePaymentSettlement: { workerId: WORKER_ID },
          payments: [
            { allocatedMinor: 4001, receivedMinor: 4001, changeMinor: 0 },
            { allocatedMinor: 5999, receivedMinor: null, changeMinor: null },
          ],
        },
      });
      expect(await test.database.transaction((tx) => tx.orders.getById(id))).toEqual(
        done.ok ? done.value : null,
      );
      expect(
        (
          await test.board.markDone(id, {
            mode: 'SINGLE',
            methodId: PAYMENT_ID,
            cashReceivedMinor: moneyMinor(10000),
          })
        ).ok,
      ).toBe(false);
      const pos = await test.orders.placeOrder(draft('22222222-bbbb-4bbb-8bbb-222222222222'));
      expect(pos).toMatchObject({
        ok: true,
        value: { order: { displayOrderNo: 2, posOrderNumber: 1, displayOrderLabel: 'POS-1' } },
      });
      const pending = await test.orders.placeOrder(
        { ...draft('33333333-aaaa-4aaa-8aaa-333333333333'), payment: { mode: 'NONE' } },
        {
          source: 'ONLINE',
          orderId: parseEntityId<OrderId>('14141414-1414-4414-8414-141414141415'),
          onlineOrderNumber: 'ON-10',
          onlinePaymentIntent: intent,
          onlineCustomer: { name: 'Second QA customer', normalizedPhone: '01012345679' },
        },
      );
      if (!pending.ok) throw new Error(JSON.stringify(pending.error));
      const cancelled = await test.board.cancelOrder({
        orderId: pending.value.order.id,
        foodPrepared: false,
        reason: 'Customer cancelled before collection',
      });
      expect(cancelled).toMatchObject({
        ok: true,
        value: { status: 'CANCELLED', payments: [], onlinePaymentIntent: intent },
      });
      expect((await test.board.markDone(pending.value.order.id)).ok).toBe(false);
    } finally {
      await closeFixture(test);
    }
  });
  it('isolates two worker-device shops across POS/ONLINE payment, recipe reservation and costed COGS', async () => {
    // Separate offline Operations stores are required: each device must have exactly one active shop.
    // This deliberately exercises the actual application placement and DONE transition services,
    // not mock order snapshots or uncommitted catalog staging.
    const shopA = await fixture(5_000_000, SHOP_ID, 125, 10_000);
    const shopB = await fixture(650_000, OTHER_SHOP_ID, 275, 18_000);
    try {
      const alienDraft = await shopA.orders.placeOrder(
        draft('12121212-1212-4212-8212-121212121212', OTHER_SHOP_ID, 18_000),
      );
      expect(alienDraft.ok).toBe(false);
      if (!alienDraft.ok) {
        expect(alienDraft.error.code).toBe('CONFLICT_ERROR');
      }

      // A POS worker and a B worker-confirmed ONLINE reservation can reuse the
      // same checkout intent without leaking between independent shop scopes.
      const intent = '13131313-1313-4313-8313-131313131313';
      const pos = await shopA.orders.placeOrder(draft(intent));
      const online = await shopB.orders.placeOrder(draft(intent, OTHER_SHOP_ID, 18_000), {
        source: 'ONLINE',
        onlineOrderNumber: 'ON-1234',
        orderId: parseEntityId<OrderId>('14141414-1414-4414-8414-141414141414'),
      });
      expect(pos.ok).toBe(true);
      expect(online.ok).toBe(true);
      if (!pos.ok || !online.ok) return;
      expect(pos.value.order.source).toBe('POS');
      expect(online.value.order.source).toBe('ONLINE');
      expect(online.value.order.onlineOrderNumber).toBe('ON-1234');
      expect(online.value.order.displayOrderNo).toBe(1);
      expect(
        await shopB.database.transaction((tx) => tx.orders.getById(online.value.order.id)),
      ).toMatchObject({ onlineOrderNumber: 'ON-1234', displayOrderNo: 1 });
      expect(pos.value.order.shopId).toBe(SHOP_ID);
      expect(online.value.order.shopId).toBe(OTHER_SHOP_ID);

      for (const [scope, placed] of [
        [shopA, pos],
        [shopB, online],
      ] as const) {
        const reservations = await scope.database.transaction((tx) =>
          tx.inventory.listMovementsForOrder(placed.value.order.id),
        );
        expect(reservations).toMatchObject([
          { movementType: 'ORDER_RESERVATION', reservedDeltaMicros: 500_000 },
        ]);
      }

      // Foreign order identifiers must not be executable on a different device/shop.
      const foreignCompletion = await shopB.board.markDone(pos.value.order.id);
      expect(foreignCompletion.ok).toBe(false);
      const foreignMovements = await shopB.database.transaction((tx) =>
        tx.inventory.listMovementsForOrder(pos.value.order.id),
      );
      expect(foreignMovements).toHaveLength(0);
      expect(
        await shopB.database.transaction((tx) => tx.inventory.getBalance(INVENTORY_ITEM_ID)),
      ).toMatchObject({ onHandMicros: 650_000, reservedMicros: 500_000 });

      const firstDone = await shopA.board.markDone(pos.value.order.id);
      expect(firstDone.ok).toBe(true);
      expect(
        await shopB.database.transaction((tx) => tx.inventory.getBalance(INVENTORY_ITEM_ID)),
      ).toMatchObject({ onHandMicros: 650_000, reservedMicros: 500_000 });

      expect((await shopB.board.markDone(online.value.order.id)).ok).toBe(false);
      const ready = await shopB.board.readyForPickup(online.value.order.id);
      expect(ready.ok).toBe(true);
      expect((await shopB.board.readyForPickup(online.value.order.id)).ok).toBe(false);
      expect(
        await shopB.database.transaction((tx) => tx.inventory.getBalance(INVENTORY_ITEM_ID)),
      ).toMatchObject({ onHandMicros: 650_000, reservedMicros: 500_000 });
      const secondDone = await shopB.board.markDone(online.value.order.id);
      expect(secondDone.ok).toBe(true);
      if (secondDone.ok) expect(secondDone.value.onlineOrderNumber).toBe('ON-1234');
      const secondDoneAgain = await shopB.board.markDone(online.value.order.id);
      expect(secondDoneAgain.ok).toBe(false);

      const a = await shopA.database.transaction(async (tx) => ({
        stock: await tx.inventory.getBalance(INVENTORY_ITEM_ID),
        movements: await tx.inventory.listMovementsForOrder(pos.value.order.id),
      }));
      const b = await shopB.database.transaction(async (tx) => ({
        stock: await tx.inventory.getBalance(INVENTORY_ITEM_ID),
        movements: await tx.inventory.listMovementsForOrder(online.value.order.id),
      }));
      expect(a.stock).toMatchObject({ onHandMicros: 4_500_000, reservedMicros: 0 });
      expect(b.stock).toMatchObject({ onHandMicros: 150_000, reservedMicros: 0 });
      expect(a.movements.map((move) => move.movementType)).toEqual([
        'ORDER_RESERVATION',
        'ORDER_CONSUMPTION',
      ]);
      expect(b.movements.map((move) => move.movementType)).toEqual([
        'ORDER_RESERVATION',
        'ORDER_CONSUMPTION',
      ]);
      expect(a.movements[1]).toMatchObject({
        quantityDeltaMicros: -500_000,
        unitCostMinor: 125,
      });
      expect(b.movements[1]).toMatchObject({
        quantityDeltaMicros: -500_000,
        unitCostMinor: 275,
      });

      // One shop's sold recipe and cost state cannot change the other shop.
      expect(a.stock.onHandMicros - b.stock.onHandMicros).toBe(4_350_000);
    } finally {
      await closeFixture(shopA);
      await closeFixture(shopB);
    }
  });
});
