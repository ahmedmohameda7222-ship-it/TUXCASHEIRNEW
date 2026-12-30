import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ApplicationCommandCoordinator,
  OperationsOrdersService,
  OperationsOnlineOrderAcceptanceService,
  OperationsOrdersBoardService,
  OperationsEndDayService,
  type OrderPrinter,
} from '@tux/application';
import {
  createOpenBusinessDay,
  instant,
  moneyMinor,
  parseEntityId,
  stockQuantityMicros,
  type BusinessDayId,
  type DeliveryZoneId,
  type DraftLineId,
  type InventoryItemId,
  type InventoryMovementId,
  type MenuCategoryId,
  type OperationsConfigurationSnapshot,
  type OrderDraft,
  type OrderSnapshot,
  type OrderTypeId,
  type PaymentMethodId,
  type ProductId,
  type ShopId,
  type WorkerId,
  type WorkerSessionId,
} from '@tux/domain';
import type { OperationsDatabase, OperationsTransaction } from '@tux/persistence';
import {
  SqliteOperationsDatabase,
  SqliteExpenseLedgerStore,
  SqliteOperatorSessionReadModel,
  SqliteOrderDraftStore,
} from '@tux/persistence/sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { startupUpdateReadiness } from './startupUpdateDatabase';

const SHOP_ID = parseEntityId<ShopId>('10000000-0000-4000-8000-000000000001');
const WORKER_ID = parseEntityId<WorkerId>('20000000-0000-4000-8000-000000000001');
const SESSION_ID = parseEntityId<WorkerSessionId>('30000000-0000-4000-8000-000000000001');
const BUSINESS_DAY_ID = parseEntityId<BusinessDayId>('40000000-0000-4000-8000-000000000001');
const CATEGORY_ID = parseEntityId<MenuCategoryId>('50000000-0000-4000-8000-000000000001');
const PRODUCT_ID = parseEntityId<ProductId>('60000000-0000-4000-8000-000000000001');
const INVENTORY_ITEM_ID = parseEntityId<InventoryItemId>('70000000-0000-4000-8000-000000000001');
const TAKE_AWAY_ID = parseEntityId<OrderTypeId>('80000000-0000-4000-8000-000000000001');
const DELIVERY_ID = parseEntityId<OrderTypeId>('80000000-0000-4000-8000-000000000002');
const CASH_ID = parseEntityId<PaymentMethodId>('90000000-0000-4000-8000-000000000001');
const DIGITAL_ID = parseEntityId<PaymentMethodId>('90000000-0000-4000-8000-000000000002');
const ZONE_ID = parseEntityId<DeliveryZoneId>('a0000000-0000-4000-8000-000000000001');
const DRAFT_LINE_ID = parseEntityId<DraftLineId>('b0000000-0000-4000-8000-000000000001');

const DRAFT_SCOPE = 'desktop-main-window';
const STARTED_AT = instant('2026-08-18T13:00:00.000Z');
const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) {
    await close();
  }
});

function configuration(): OperationsConfigurationSnapshot {
  return {
    shopId: SHOP_ID,
    version: 1,
    updatedAt: STARTED_AT,
    categories: [
      {
        id: CATEGORY_ID,
        shopId: SHOP_ID,
        name: 'Burgers',
        sortOrder: 0,
        active: true,
      },
    ],
    products: [
      {
        id: PRODUCT_ID,
        shopId: SHOP_ID,
        categoryId: CATEGORY_ID,
        name: 'Double Smash',
        description: 'Two smashed patties.',
        priceMinor: moneyMinor(16_000),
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
      {
        id: DIGITAL_ID,
        shopId: SHOP_ID,
        displayName: 'Instapay',
        logicType: 'DIGITAL',
        requiresReconciliation: true,
        active: true,
        sortOrder: 1,
      },
    ],
    deliveryZones: [
      {
        id: ZONE_ID,
        shopId: SHOP_ID,
        name: 'Zone A',
        feeMinor: moneyMinor(3_000),
        active: true,
        sortOrder: 0,
      },
    ],
  };
}

async function fixture(
  databaseOverride?: (base: SqliteOperationsDatabase) => OperationsDatabase,
  printer?: OrderPrinter,
  coordinator = new ApplicationCommandCoordinator(),
) {
  const directory = await mkdtemp(path.join(tmpdir(), 'tux-orders-'));
  const databasePath = path.join(directory, 'operations.sqlite3');
  const database = new SqliteOperationsDatabase(databasePath);
  await database.initialize();

  await database.transaction(async (transaction) => {
    await transaction.shops.put({ id: SHOP_ID, name: 'TUX Test Shop', active: true });
    await transaction.workers.put({
      id: WORKER_ID,
      shopId: SHOP_ID,
      displayName: 'Ahmed',
      pinHash: 'fixture-only',
      active: true,
    });
    await transaction.businessDays.put(
      createOpenBusinessDay({
        id: BUSINESS_DAY_ID,
        shopId: SHOP_ID,
        startedAt: STARTED_AT,
        startedByWorkerId: WORKER_ID,
      }),
    );
    await transaction.workerSessions.put({
      id: SESSION_ID,
      shopId: SHOP_ID,
      businessDayId: BUSINESS_DAY_ID,
      workerId: WORKER_ID,
      startedAt: STARTED_AT,
      endedAt: null,
    });
    await transaction.configuration.put(configuration());
    await transaction.inventory.putItem({
      id: INVENTORY_ITEM_ID,
      shopId: SHOP_ID,
      name: 'Beef',
      unitLabel: 'g',
      trackingMode: 'RECIPE_TRACKED',
      active: true,
    });
    await transaction.inventory.appendMovement({
      id: parseEntityId<InventoryMovementId>('71000000-0000-4000-8000-000000000001'),
      shopId: SHOP_ID,
      businessDayId: BUSINESS_DAY_ID,
      itemId: INVENTORY_ITEM_ID,
      movementType: 'BULK_STOCK_RECEIVED',
      quantityDeltaMicros: stockQuantityMicros(100_000_000),
      idempotencyKey: 'fixture-opening-stock',
      workerId: WORKER_ID,
      orderId: null,
      createdAt: STARTED_AT,
      compensatesMovementId: null,
    });
  });

  const readModel = new SqliteOperatorSessionReadModel(databasePath);
  const draftStore = new SqliteOrderDraftStore(databasePath);
  await draftStore.initialize();
  const serviceDatabase = databaseOverride?.(database) ?? database;
  let now = instant('2026-08-18T14:00:00.000Z');
  const service = new OperationsOrdersService(
    serviceDatabase,
    readModel,
    draftStore,
    {
      now: () => now,
      createUuid: () => randomUUID(),
    },
    coordinator,
    printer,
  );

  cleanup.push(async () => {
    await readModel.close();
    await draftStore.close();
    await database.close();
    await rm(directory, { recursive: true, force: true });
  });

  return {
    databasePath,
    database,
    draftStore,
    readModel,
    service,
    coordinator,
    setNow(value: string) {
      now = instant(value);
    },
  };
}

function withSingleBurger(draft: OrderDraft): OrderDraft {
  return {
    ...draft,
    lines: [
      {
        id: DRAFT_LINE_ID,
        productId: PRODUCT_ID,
        productName: 'Double Smash',
        unitPriceMinor: moneyMinor(16_000),
        quantity: 1,
        modifiers: [],
        comboBeverages: [],
        itemNote: null,
        addedSequence: 1,
      },
    ],
  };
}

function withCashPayment(draft: OrderDraft): OrderDraft {
  return {
    ...draft,
    payment: {
      mode: 'SINGLE',
      methodId: CASH_ID,
      cashReceivedMinor: moneyMinor(20_000),
    },
  };
}

async function saveDraft(service: OperationsOrdersService, draft: OrderDraft): Promise<OrderDraft> {
  const result = await service.saveDraft(draft);
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.value;
}

function scalar(databasePath: string, sql: string): number {
  const inspector = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const result = inspector.prepare(sql).get() as Record<string, unknown> | undefined;
    return Number(result?.['value'] ?? 0);
  } finally {
    inspector.close();
  }
}

function failingInventoryDatabase(base: SqliteOperationsDatabase): OperationsDatabase {
  return {
    transaction: <Result>(
      work: (transaction: OperationsTransaction) => Promise<Result>,
    ): Promise<Result> =>
      base.transaction((transaction) =>
        work({
          ...transaction,
          inventory: {
            ...transaction.inventory,
            appendMovement: async () => {
              throw new Error('Injected inventory movement failure.');
            },
          },
        }),
      ),
  };
}

class RecordingOrderPrinter implements OrderPrinter {
  readonly orders: OrderSnapshot[] = [];
  fail = false;

  async print(order: OrderSnapshot) {
    this.orders.push(order);
    return this.fail
      ? ({ ok: false, message: 'Injected receipt print failure.' } as const)
      : ({ ok: true } as const);
  }
}

class DelayedOrderPrinter implements OrderPrinter {
  readonly orders: OrderSnapshot[] = [];
  readonly started: Promise<void>;
  #signalStarted = (): void => undefined;
  #release = (): void => undefined;

  constructor() {
    this.started = new Promise<void>((resolve) => {
      this.#signalStarted = resolve;
    });
  }

  async print(order: OrderSnapshot) {
    this.orders.push(order);
    this.#signalStarted();
    await new Promise<void>((resolve) => {
      this.#release = resolve;
    });
    return { ok: true as const };
  }

  release(): void {
    this.#release();
  }
}

describe('OperationsOrdersService with SQLite', () => {
  it('keeps validation failure mutation-free and preserves the durable draft', async () => {
    const { databasePath, draftStore, service } = await fixture();
    const workspace = await service.loadWorkspace(DRAFT_SCOPE);
    if (!workspace.ok) throw new Error(workspace.error.message);

    const saved = await saveDraft(service, withSingleBurger(workspace.value.draft));
    const result = await service.placeOrder(saved);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected checkout validation to fail.');
    expect(result.error.code).toBe('VALIDATION_ERROR');
    expect(result.error.validationIssues?.some((issue) => issue.path === 'payment')).toBe(true);
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM orders')).toBe(0);
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM inventory_movements')).toBe(1);
    expect(
      scalar(
        databasePath,
        "SELECT COUNT(*) AS value FROM outbox_events WHERE event_type = 'ORDER_PLACED'",
      ),
    ).toBe(0);
    expect(
      scalar(
        databasePath,
        'SELECT last_allocated_display_order_no AS value FROM business_days LIMIT 1',
      ),
    ).toBe(0);

    const persisted = await draftStore.get({
      shopId: SHOP_ID,
      businessDayId: BUSINESS_DAY_ID,
      draftScopeId: DRAFT_SCOPE,
    });
    expect(persisted?.checkoutIntentKey).toBe(saved.checkoutIntentKey);
    expect(persisted?.lines).toHaveLength(1);
  });

  it('commits a Cash order, exact inventory usage, audit and outbox exactly once', async () => {
    const { databasePath, service } = await fixture();
    const workspace = await service.loadWorkspace(DRAFT_SCOPE);
    if (!workspace.ok) throw new Error(workspace.error.message);

    const saved = await saveDraft(
      service,
      withCashPayment(withSingleBurger(workspace.value.draft)),
    );
    const result = await service.placeOrder(saved);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.replayed).toBe(false);
    expect(result.value.order.displayOrderNo).toBe(1);
    expect(result.value.order.operatorWorkerId).toBe(WORKER_ID);
    expect(result.value.order.operatorName).toBe('Ahmed');
    expect(result.value.order.totalMinor).toBe(moneyMinor(16_000));
    expect(result.value.order.payments).toHaveLength(1);
    const payment = result.value.order.payments[0];
    expect(payment?.method.logicType).toBe('CASH');
    expect(payment?.allocatedMinor).toBe(moneyMinor(16_000));
    expect(payment?.receivedMinor).toBe(moneyMinor(20_000));
    expect(payment?.changeMinor).toBe(moneyMinor(4_000));

    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM orders')).toBe(1);
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM inventory_movements')).toBe(2);
    expect(
      scalar(
        databasePath,
        "SELECT COUNT(*) AS value FROM audit_events WHERE event_type = 'ORDER_PLACED'",
      ),
    ).toBe(1);
    expect(
      scalar(
        databasePath,
        "SELECT COUNT(*) AS value FROM outbox_events WHERE event_type = 'ORDER_PLACED'",
      ),
    ).toBe(1);
    expect(
      scalar(
        databasePath,
        'SELECT last_allocated_display_order_no AS value FROM business_days LIMIT 1',
      ),
    ).toBe(1);
    expect(
      scalar(
        databasePath,
        'SELECT quantity_delta_micros AS value FROM inventory_movements WHERE order_id IS NOT NULL LIMIT 1',
      ),
    ).toBe(0);
    expect(
      scalar(
        databasePath,
        'SELECT reserved_delta_micros AS value FROM inventory_movements WHERE order_id IS NOT NULL LIMIT 1',
      ),
    ).toBe(500_000);
    expect(result.value.nextDraft.lines).toHaveLength(0);
    expect(result.value.nextDraft.payment).toEqual({ mode: 'NONE' });
    expect(result.value.nextDraft.orderTypeId).toBe(TAKE_AWAY_ID);
    expect(result.value.nextDraft.checkoutIntentKey).not.toBe(saved.checkoutIntentKey);
  });

  it('replays a stale committed intent without duplicating effects or deleting a newer draft', async () => {
    const { databasePath, draftStore, service } = await fixture();
    const workspace = await service.loadWorkspace(DRAFT_SCOPE);
    if (!workspace.ok) throw new Error(workspace.error.message);

    const committedDraft = await saveDraft(
      service,
      withCashPayment(withSingleBurger(workspace.value.draft)),
    );
    const first = await service.placeOrder(committedDraft);
    if (!first.ok) throw new Error(first.error.message);

    const newerDraft = await saveDraft(service, withSingleBurger(first.value.nextDraft));
    const replay = await service.placeOrder(committedDraft);

    expect(replay.ok).toBe(true);
    if (!replay.ok) throw new Error(replay.error.message);
    expect(replay.value.replayed).toBe(true);
    expect(replay.value.order.id).toBe(first.value.order.id);
    expect(replay.value.nextDraft.checkoutIntentKey).toBe(newerDraft.checkoutIntentKey);
    expect(replay.value.nextDraft.lines).toHaveLength(1);
    expect(replay.value.postCommitWarnings).toContain('DRAFT_SCOPE_ADVANCED');
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM orders')).toBe(1);
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM inventory_movements')).toBe(2);
    expect(
      scalar(
        databasePath,
        "SELECT COUNT(*) AS value FROM outbox_events WHERE event_type = 'ORDER_PLACED'",
      ),
    ).toBe(1);
    expect(
      scalar(
        databasePath,
        'SELECT last_allocated_display_order_no AS value FROM business_days LIMIT 1',
      ),
    ).toBe(1);

    const persisted = await draftStore.get({
      shopId: SHOP_ID,
      businessDayId: BUSINESS_DAY_ID,
      draftScopeId: DRAFT_SCOPE,
    });
    expect(persisted?.checkoutIntentKey).toBe(newerDraft.checkoutIntentKey);
    expect(persisted?.lines).toHaveLength(1);
  });

  it('rolls back order allocation and all business effects when inventory persistence fails', async () => {
    const { databasePath, draftStore, service } = await fixture(failingInventoryDatabase);
    const workspace = await service.loadWorkspace(DRAFT_SCOPE);
    if (!workspace.ok) throw new Error(workspace.error.message);

    const saved = await saveDraft(
      service,
      withCashPayment(withSingleBurger(workspace.value.draft)),
    );
    const result = await service.placeOrder(saved);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected durable checkout to fail.');
    expect(result.error.code).toBe('LOCAL_PERSISTENCE_ERROR');
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM orders')).toBe(0);
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM inventory_movements')).toBe(1);
    expect(
      scalar(
        databasePath,
        "SELECT COUNT(*) AS value FROM audit_events WHERE event_type = 'ORDER_PLACED'",
      ),
    ).toBe(0);
    expect(
      scalar(
        databasePath,
        "SELECT COUNT(*) AS value FROM outbox_events WHERE event_type = 'ORDER_PLACED'",
      ),
    ).toBe(0);
    expect(
      scalar(
        databasePath,
        'SELECT last_allocated_display_order_no AS value FROM business_days LIMIT 1',
      ),
    ).toBe(0);

    const persisted = await draftStore.get({
      shopId: SHOP_ID,
      businessDayId: BUSINESS_DAY_ID,
      draftScopeId: DRAFT_SCOPE,
    });
    expect(persisted?.checkoutIntentKey).toBe(saved.checkoutIntentKey);
    expect(persisted?.lines).toHaveLength(1);
  });

  it('learns a normalized Delivery contact only after the durable order commit succeeds', async () => {
    const { database, databasePath, service } = await fixture();
    const workspace = await service.loadWorkspace(DRAFT_SCOPE);
    if (!workspace.ok) throw new Error(workspace.error.message);

    const deliveryDraft: OrderDraft = {
      ...withSingleBurger(workspace.value.draft),
      orderTypeId: DELIVERY_ID,
      delivery: {
        displayPhone: '+20 100 123 4567',
        normalizedPhone: '',
        customerName: 'Mona',
        address: '12 Test Street',
        zoneId: ZONE_ID,
        zoneLabel: 'Zone A',
        configuredFeeMinor: moneyMinor(3_000),
        finalFeeMinor: moneyMinor(3_000),
      },
      payment: { mode: 'SINGLE', methodId: DIGITAL_ID, cashReceivedMinor: null },
    };
    const saved = await saveDraft(service, deliveryDraft);

    const before = await database.transaction((transaction) =>
      transaction.customerContacts.getByNormalizedPhone(SHOP_ID, '01001234567'),
    );
    expect(before).toBeNull();

    const result = await service.placeOrder(saved);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.order.fulfillment.behavior).toBe('DELIVERY');
    if (result.value.order.fulfillment.behavior !== 'DELIVERY') {
      throw new Error('Expected Delivery fulfillment.');
    }
    expect(result.value.order.fulfillment.delivery.normalizedPhone).toBe('01001234567');
    expect(result.value.order.fulfillment.delivery.configuredFeeMinor).toBe(moneyMinor(3_000));
    expect(result.value.order.fulfillment.delivery.finalFeeMinor).toBe(moneyMinor(3_000));
    expect(result.value.order.totalMinor).toBe(moneyMinor(19_000));

    const contact = await database.transaction((transaction) =>
      transaction.customerContacts.getByNormalizedPhone(SHOP_ID, '01001234567'),
    );
    expect(contact?.name).toBe('Mona');
    expect(contact?.latestAddress).toBe('12 Test Street');
    expect(contact?.latestZoneId).toBe(ZONE_ID);
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM customer_contacts')).toBe(1);
  });

  it('releases the global business-command lock after durable commit while printing is still pending', async () => {
    const printer = new DelayedOrderPrinter();
    const coordinator = new ApplicationCommandCoordinator();
    const { databasePath, service } = await fixture(undefined, printer, coordinator);
    const workspace = await service.loadWorkspace(DRAFT_SCOPE);
    if (!workspace.ok) throw new Error(workspace.error.message);

    const saved = await saveDraft(
      service,
      withCashPayment(withSingleBurger(workspace.value.draft)),
    );
    const placement = service.placeOrder(saved);
    await printer.started;

    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM orders')).toBe(1);
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM inventory_movements')).toBe(2);
    expect(
      scalar(
        databasePath,
        "SELECT COUNT(*) AS value FROM outbox_events WHERE event_type = 'ORDER_PLACED'",
      ),
    ).toBe(1);

    const unrelatedCommand = await Promise.race([
      coordinator.runExclusive(async () => 'UNRELATED_COMMAND_COMPLETED'),
      new Promise<string>((resolve) => {
        setTimeout(() => resolve('BLOCKED_BY_PRINTER'), 100);
      }),
    ]);
    expect(unrelatedCommand).toBe('UNRELATED_COMMAND_COMPLETED');
    expect(printer.orders).toHaveLength(1);

    printer.release();
    const result = await placement;
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.postCommitWarnings).not.toContain('PRINT_FAILED');
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM orders')).toBe(1);
  });

  it('recovers a committed durable draft on workspace load before pending print housekeeping finishes', async () => {
    const printer = new DelayedOrderPrinter();
    const { databasePath, draftStore, service } = await fixture(undefined, printer);
    const workspace = await service.loadWorkspace(DRAFT_SCOPE);
    if (!workspace.ok) throw new Error(workspace.error.message);

    const saved = await saveDraft(
      service,
      withCashPayment(withSingleBurger(workspace.value.draft)),
    );
    const placement = service.placeOrder(saved);
    await printer.started;

    const stalePersisted = await draftStore.get({
      shopId: SHOP_ID,
      businessDayId: BUSINESS_DAY_ID,
      draftScopeId: DRAFT_SCOPE,
    });
    expect(stalePersisted?.checkoutIntentKey).toBe(saved.checkoutIntentKey);

    const recovered = await service.loadWorkspace(DRAFT_SCOPE);
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) throw new Error(recovered.error.message);
    expect(recovered.value.recoveryState).toBe('PREVIOUS_ORDER_ALREADY_SAVED');
    expect(recovered.value.draft.lines).toHaveLength(0);
    expect(recovered.value.draft.payment).toEqual({ mode: 'NONE' });
    expect(recovered.value.draft.orderTypeId).toBe(TAKE_AWAY_ID);
    expect(recovered.value.draft.checkoutIntentKey).not.toBe(saved.checkoutIntentKey);
    expect(printer.orders).toHaveLength(1);

    printer.release();
    const result = await placement;
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.postCommitWarnings).toContain('DRAFT_SCOPE_ADVANCED');
    expect(result.value.nextDraft.checkoutIntentKey).toBe(recovered.value.draft.checkoutIntentKey);
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM orders')).toBe(1);
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM inventory_movements')).toBe(2);
    expect(
      scalar(
        databasePath,
        "SELECT COUNT(*) AS value FROM audit_events WHERE event_type = 'ORDER_PLACED'",
      ),
    ).toBe(1);
    expect(
      scalar(
        databasePath,
        "SELECT COUNT(*) AS value FROM outbox_events WHERE event_type = 'ORDER_PLACED'",
      ),
    ).toBe(1);
  });

  it('prints a fresh durable order once and never auto-prints an idempotent replay', async () => {
    const printer = new RecordingOrderPrinter();
    const { service } = await fixture(undefined, printer);
    const workspace = await service.loadWorkspace(DRAFT_SCOPE);
    if (!workspace.ok) throw new Error(workspace.error.message);

    const saved = await saveDraft(
      service,
      withCashPayment(withSingleBurger(workspace.value.draft)),
    );
    const first = await service.placeOrder(saved);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.error.message);
    expect(first.value.postCommitWarnings).not.toContain('PRINT_FAILED');
    expect(printer.orders).toHaveLength(1);
    expect(printer.orders[0]?.id).toBe(first.value.order.id);

    const replay = await service.placeOrder(saved);
    expect(replay.ok).toBe(true);
    if (!replay.ok) throw new Error(replay.error.message);
    expect(replay.value.replayed).toBe(true);
    expect(replay.value.order.id).toBe(first.value.order.id);
    expect(replay.value.postCommitWarnings).toContain('PRINT_STATUS_UNKNOWN');
    expect(printer.orders).toHaveLength(1);
  });

  it('permits updater after real online acceptance, payment collection, End Day and acknowledged outbox', async () => {
    const fx = await fixture();
    const runtime = { now: () => instant('2026-08-18T14:00:00.000Z'), createUuid: randomUUID };
    const acceptance = new OperationsOnlineOrderAcceptanceService(fx.service, runtime);
    const orderId = randomUUID();
    const requestId = randomUUID();
    const result = await acceptance.accept(
      {
        requestId,
        onlineOrderNumber: 'ON-1',
        shopId: SHOP_ID,
        status: 'PROCESSING',
        catalogRevision: 'a'.repeat(64),
        fulfillmentPreference: 'PICKUP',
        paymentPreference: 'CASH',
        requestedTotalMinor: 16000,
        paymentAllocations: [{ method: 'CASH', amountMinor: moneyMinor(16000) }],
        customerName: 'Fixture customer',
        normalizedPhone: '01012345678',
        deliveryAddress: null,
        requestedShopId: SHOP_ID,
        deliveryZoneId: null,
        deliveryZoneName: null,
        deliveryFeeMinor: null,
        deliveryMinimumOrderMinor: null,
        deliveryFallbackUsed: false,
        trustedItems: [
          {
            productId: PRODUCT_ID,
            productName: 'Double Smash',
            unitPriceMinor: 16000,
            quantity: 1,
            modifiers: [],
            comboBeverage: null,
            note: null,
          },
        ],
        itemsSubtotalMinor: 16000,
        orderNote: null,
        createdAt: STARTED_AT,
        processingOrderId: orderId,
        processingStartedAt: STARTED_AT,
        processingExpiresAt: instant('2026-08-18T15:00:00.000Z'),
        processingDeviceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        reservationOriginDeviceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      },
      {
        orderTypeId: TAKE_AWAY_ID,
        deliveryZoneId: null,
        finalDeliveryFeeMinor: null,
        payment: { mode: 'NONE' },
      },
    );
    if (!result.ok) throw new Error(result.error.message);
    const accepted = result.value.order;
    const board = new OperationsOrdersBoardService(
      fx.database,
      fx.readModel,
      runtime,
      fx.coordinator,
    );
    expect(await board.readyForPickup(accepted.id)).toMatchObject({ ok: true });
    // Same workspace load used by the cashier collection dialog.
    expect(await fx.service.loadWorkspace('online-collection:' + accepted.id)).toMatchObject({
      ok: true,
    });
    expect(
      await board.markDone(accepted.id, {
        mode: 'SINGLE',
        methodId: CASH_ID,
        cashReceivedMinor: moneyMinor(16000),
      }),
    ).toMatchObject({ ok: true, value: { status: 'DONE' } });
    const expenses = new SqliteExpenseLedgerStore(fx.databasePath);
    await expenses.initialize();
    try {
      const endDay = new OperationsEndDayService(
        fx.database,
        fx.readModel,
        fx.draftStore,
        expenses,
        runtime,
        fx.coordinator,
      );
      const closed = await endDay.closeDay({
        businessDayId: BUSINESS_DAY_ID,
        draftScopeId: DRAFT_SCOPE,
        actualPayments: [
          { paymentMethodId: CASH_ID, actualMinor: moneyMinor(16000) },
          { paymentMethodId: DIGITAL_ID, actualMinor: moneyMinor(0) },
        ],
        varianceReasons: [
          { paymentMethodId: CASH_ID, reason: null },
          { paymentMethodId: DIGITAL_ID, reason: null },
        ],
      });
      if (!closed.ok) throw new Error(closed.error.message);
      expect(await startupUpdateReadiness(fx.databasePath)).toMatchObject({
        ready: false,
        reason: 'DEFERRED_PENDING_SYNC',
      });
      await fx.database.transaction(async (tx) => {
        for (const event of await tx.outbox.listPending(runtime.now(), 100))
          await tx.outbox.markDelivered(event.id, runtime.now());
      });
      expect(await startupUpdateReadiness(fx.databasePath)).toEqual({ ready: true });
      const scopes = await fx.draftStore.listByBusinessDay(SHOP_ID, BUSINESS_DAY_ID);
      expect(scopes.map((draft) => draft.draftScopeId).sort()).toEqual([
        'online-collection:' + accepted.id,
        'online-order:' + requestId,
      ]);
      expect(scopes.every((draft) => draft.lines.length === 0)).toBe(true);
      expect(scalar(fx.databasePath, 'SELECT COUNT(*) AS value FROM orders')).toBe(1);
    } finally {
      await expenses.close();
    }
  });

  it('keeps a failed print order durable and reprints without duplicating business effects', async () => {
    const printer = new RecordingOrderPrinter();
    printer.fail = true;
    const { databasePath, service } = await fixture(undefined, printer);
    const workspace = await service.loadWorkspace(DRAFT_SCOPE);
    if (!workspace.ok) throw new Error(workspace.error.message);

    const saved = await saveDraft(
      service,
      withCashPayment(withSingleBurger(workspace.value.draft)),
    );
    const placed = await service.placeOrder(saved);
    expect(placed.ok).toBe(true);
    if (!placed.ok) throw new Error(placed.error.message);
    expect(placed.value.postCommitWarnings).toContain('PRINT_FAILED');
    expect(printer.orders).toHaveLength(1);
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM orders')).toBe(1);
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM inventory_movements')).toBe(2);
    expect(
      scalar(
        databasePath,
        "SELECT COUNT(*) AS value FROM outbox_events WHERE event_type = 'ORDER_PLACED'",
      ),
    ).toBe(1);

    const failedRetry = await service.reprintOrder(placed.value.order.id);
    expect(failedRetry.ok).toBe(false);
    if (failedRetry.ok) throw new Error('Expected the injected reprint failure.');
    expect(failedRetry.error.code).toBe('PRINT_ERROR');

    printer.fail = false;
    const successfulRetry = await service.reprintOrder(placed.value.order.id);
    expect(successfulRetry.ok).toBe(true);
    if (!successfulRetry.ok) throw new Error(successfulRetry.error.message);
    expect(successfulRetry.value.id).toBe(placed.value.order.id);
    expect(printer.orders).toHaveLength(3);
    expect(printer.orders.every((order) => order.id === placed.value.order.id)).toBe(true);

    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM orders')).toBe(1);
    expect(scalar(databasePath, 'SELECT COUNT(*) AS value FROM inventory_movements')).toBe(2);
    expect(
      scalar(
        databasePath,
        "SELECT COUNT(*) AS value FROM audit_events WHERE event_type = 'ORDER_PLACED'",
      ),
    ).toBe(1);
    expect(
      scalar(
        databasePath,
        "SELECT COUNT(*) AS value FROM outbox_events WHERE event_type = 'ORDER_PLACED'",
      ),
    ).toBe(1);
    expect(
      scalar(
        databasePath,
        'SELECT last_allocated_display_order_no AS value FROM business_days LIMIT 1',
      ),
    ).toBe(1);
  });
});
