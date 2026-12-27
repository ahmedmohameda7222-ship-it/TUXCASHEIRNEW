import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  buildRemoteMaterializationPlanV1,
  HttpOutboxTransport,
  OutboxSyncService,
} from '@tux/sync';
import {
  ApplicationCommandCoordinator,
  OperationsSessionService,
  OperationsOrdersService,
  OperationsOrdersBoardService,
  OperationsEndDayService,
  OperationsExpensesService,
} from '@tux/application';
import {
  calculateEndDayFinancialProjection,
  instant,
  moneyMinor,
  parseEntityId,
  parseStoredCatalogId,
  toOperationsSyncEnvelopeV1,
  stockQuantityMicros,
  type ShopId,
  type WorkerId,
  type MenuCategoryId,
  type ProductId,
  type InventoryItemId,
  type ModifierId,
  type InventoryMovementId,
  type OrderTypeId,
  type PaymentMethodId,
  type DraftLineId,
  type DeliveryZoneId,
  type PaymentDraft,
  type OperationsConfigurationSnapshot,
} from '@tux/domain';
import {
  SqliteOperationsDatabase,
  SqliteOperatorSessionReadModel,
  SqliteOrderDraftStore,
  SqliteExpenseLedgerStore,
} from '@tux/persistence/sqlite';
const shopId = parseEntityId<ShopId>(randomUUID());
const workerId = parseEntityId<WorkerId>(randomUUID());
const categoryId = parseEntityId<MenuCategoryId>(randomUUID());
const productId = parseEntityId<ProductId>(randomUUID());
const itemId = parseStoredCatalogId<InventoryItemId>('a0020000-0000-0000-1000-000000000001');
const modifierId = parseStoredCatalogId<ModifierId>('a0010000-0000-3000-1000-000000000001');
const takeAway = parseEntityId<OrderTypeId>(randomUUID());
const deliveryId = parseEntityId<OrderTypeId>(randomUUID());
const zoneId = parseEntityId<DeliveryZoneId>(randomUUID());
const cash = parseEntityId<PaymentMethodId>(randomUUID());
const digital = parseEntityId<PaymentMethodId>(randomUUID());
const scope = 'strict-week-fixture';
const first = instant('2026-12-20T10:00:00Z');
const cfg: OperationsConfigurationSnapshot = {
  shopId,
  version: 1,
  updatedAt: first,
  categories: [{ id: categoryId, shopId, name: 'Meal', active: true, sortOrder: 0 }],
  products: [
    {
      id: productId,
      shopId,
      categoryId,
      name: 'Test meal',
      description: null,
      priceMinor: moneyMinor(16000),
      imageKey: null,
      active: true,
      soldOut: false,
      isCombo: false,
      sortOrder: 0,
    },
  ],
  modifiers: [
    {
      id: modifierId,
      shopId,
      name: 'Extra',
      priceMinor: moneyMinor(500),
      standaloneProductId: null,
      active: true,
      sortOrder: 0,
    },
  ],
  productModifierLinks: [{ shopId, productId, modifierId, maxQuantity: 2, sortOrder: 0 }],
  comboBeverageOptions: [],
  recipeLines: [
    { shopId, productId, inventoryItemId: itemId, quantityMicros: stockQuantityMicros(500000) },
  ],
  orderTypes: [
    { id: takeAway, shopId, name: 'Pickup', behavior: 'TAKE_AWAY', active: true, sortOrder: 0 },
    { id: deliveryId, shopId, name: 'Delivery', behavior: 'DELIVERY', active: true, sortOrder: 1 },
  ],
  paymentMethods: [
    {
      id: cash,
      shopId,
      displayName: 'Cash',
      logicType: 'CASH',
      requiresReconciliation: true,
      active: true,
      sortOrder: 0,
    },
    {
      id: digital,
      shopId,
      displayName: 'InstaPay',
      logicType: 'DIGITAL',
      requiresReconciliation: true,
      active: true,
      sortOrder: 1,
    },
  ],
  deliveryZones: [
    {
      id: zoneId,
      shopId,
      name: 'Fixture zone',
      feeMinor: moneyMinor(3000),
      active: true,
      sortOrder: 0,
    },
  ],
};
function scalar(path: string, query: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return Number((db.prepare(query).get() as { value: number }).value);
  } finally {
    db.close();
  }
}
function value<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw Error(result.error.message);
  return result.value;
}

describe('Seven consecutive restaurant business days, actual SQLite', () => {
  it('signs in, places and completes three mixed-payment orders daily, retries safely, closes all days and proves totals/stock/history', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tux-strict-week-'));
    const file = join(dir, 'week.sqlite');
    let db = new SqliteOperationsDatabase(file);
    let reader = new SqliteOperatorSessionReadModel(file);
    let drafts = new SqliteOrderDraftStore(file);
    let expense = new SqliteExpenseLedgerStore(file);
    let now = first;
    const runtime = { now: () => now, createUuid: randomUUID };
    let coordinator = new ApplicationCommandCoordinator();
    try {
      await db.initialize();
      await drafts.initialize();
      await expense.initialize();
      await db.transaction(async (tx) => {
        await tx.shops.put({ id: shopId, name: 'Synthetic independent restaurant', active: true });
        await tx.workers.put({
          id: workerId,
          shopId,
          displayName: 'Fixture cashier',
          pinHash: 'synthetic-fixture:4821',
          active: true,
        });
        await tx.configuration.put(cfg);
        await tx.inventory.putItem({
          id: itemId,
          shopId,
          name: 'Ingredient',
          unitLabel: 'kg',
          trackingMode: 'RECIPE_TRACKED',
          active: true,
        });
      });
      const services = () => ({
        session: new OperationsSessionService(
          db,
          reader,
          { verify: async (pin, stored) => stored === `synthetic-fixture:${pin}` },
          runtime,
        ),
        orders: new OperationsOrdersService(db, reader, drafts, runtime, coordinator),
        board: new OperationsOrdersBoardService(db, reader, runtime, coordinator),
        expenses: new OperationsExpensesService(db, reader, expense, runtime, coordinator),
        endDay: new OperationsEndDayService(db, reader, drafts, expense, runtime, coordinator),
      });
      let { session, orders, board, expenses, endDay } = services();
      const dayIds = new Set<string>();
      const allOrders = new Set<string>();
      const payments: PaymentDraft[] = [
        { mode: 'SINGLE', methodId: cash, cashReceivedMinor: moneyMinor(20000) },
        { mode: 'SINGLE', methodId: digital, cashReceivedMinor: null },
        { mode: 'SPLIT', methodAId: cash, amountAMinor: moneyMinor(7000), methodBId: digital },
      ];
      for (let day = 0; day < 7; day++) {
        const date = `2026-12-${20 + day}`;
        now = instant(`${date}T10:00:00Z`);
        expect((await session.submitPin('0000')).ok).toBe(false);
        const active = value(await session.submitPin('4821'));
        if (active.status !== 'ACTIVE') throw Error('No worker session');
        const dayId = active.businessDayId;
        expect(dayIds.has(dayId)).toBe(false);
        dayIds.add(dayId);
        if (day === 0)
          await db.transaction((tx) =>
            tx.inventory.appendMovement({
              id: parseEntityId<InventoryMovementId>(randomUUID()),
              shopId,
              businessDayId: dayId,
              itemId,
              movementType: 'BULK_STOCK_RECEIVED',
              quantityDeltaMicros: stockQuantityMicros(100000000),
              idempotencyKey: 'strict-week-initial',
              workerId,
              orderId: null,
              createdAt: now,
              compensatesMovementId: null,
            }),
          );
        for (let i = 0; i < payments.length; i++) {
          now = instant(`${date}T${11 + i}:00:00Z`);
          const workspace = value(await orders.loadWorkspace(scope));
          const isDelivery = day === 4 && i === 0;
          const hasExtra = day === 2 && i === 1;
          const draft = value(
            await orders.saveDraft({
              ...workspace.draft,
              ...(isDelivery
                ? {
                    orderTypeId: deliveryId,
                    delivery: {
                      displayPhone: '+20 100 000 0001',
                      normalizedPhone: '',
                      customerName: 'Synthetic customer',
                      address: 'Fixture only',
                      zoneId,
                      zoneLabel: 'Fixture zone',
                      configuredFeeMinor: moneyMinor(3000),
                      finalFeeMinor: moneyMinor(3000),
                    },
                  }
                : {}),
              lines: [
                {
                  id: parseEntityId<DraftLineId>(randomUUID()),
                  productId,
                  productName: 'Test meal',
                  unitPriceMinor: moneyMinor(16000),
                  quantity: 1,
                  modifiers: hasExtra
                    ? [{ modifierId, label: 'Extra', unitPriceMinor: moneyMinor(500), quantity: 1 }]
                    : [],
                  comboBeverages: [],
                  itemNote: null,
                  addedSequence: 1,
                },
              ],
              payment: payments[i]!,
            }),
          );
          const submissions =
            day === 2 && i === 0
              ? await Promise.all([orders.placeOrder(draft), orders.placeOrder(draft)])
              : [await orders.placeOrder(draft)];
          const placed = value(submissions[0]!);
          if (submissions[1]) {
            const concurrent = value(submissions[1]);
            expect(concurrent.replayed).toBe(true);
            expect(concurrent.order.id).toBe(placed.order.id);
            expect(concurrent.nextDraft.checkoutIntentKey).toBe(placed.nextDraft.checkoutIntentKey);
            expect(concurrent.postCommitWarnings).not.toContain('DRAFT_RESET_FAILED');
            expect(placed.postCommitWarnings).not.toContain('DRAFT_RESET_FAILED');
          }
          expect(placed.order.businessDayId).toBe(dayId);
          expect(placed.order.displayOrderNo).toBe(i + 1);
          expect(placed.order.totalMinor).toBe(isDelivery ? 19000 : hasExtra ? 16500 : 16000);
          expect(allOrders.has(placed.order.id)).toBe(false);
          allOrders.add(placed.order.id);
          if (day === 3 && i === 0) {
            // Simulate process restart after commit but before the order is completed.
            const outboxBefore = scalar(
              file,
              "SELECT COUNT(*) AS value FROM outbox_events WHERE event_type='ORDER_PLACED'",
            );
            await reader.close();
            await drafts.close();
            await expense.close();
            await db.close();
            db = new SqliteOperationsDatabase(file);
            await db.initialize();
            reader = new SqliteOperatorSessionReadModel(file);
            drafts = new SqliteOrderDraftStore(file);
            await drafts.initialize();
            expense = new SqliteExpenseLedgerStore(file);
            await expense.initialize();
            coordinator = new ApplicationCommandCoordinator();
            ({ session, orders, board, expenses, endDay } = services());
            const recovered = value(await session.getState());
            expect(recovered.status).toBe('ACTIVE');
            if (recovered.status === 'ACTIVE') expect(recovered.businessDayId).toBe(dayId);
            expect(
              value(await board.loadBoard()).orders.some(
                (order) => order.id === placed.order.id && order.status === 'ACTIVE',
              ),
            ).toBe(true);
            expect(
              scalar(
                file,
                "SELECT COUNT(*) AS value FROM outbox_events WHERE event_type='ORDER_PLACED'",
              ),
            ).toBe(outboxBefore);
          }
          const replay = value(await orders.placeOrder(draft));
          expect(replay.replayed).toBe(true);
          expect(replay.order.id).toBe(placed.order.id);
          if (isDelivery) {
            expect((await board.markDone(placed.order.id)).ok).toBe(false);
            const dispatch = value(await board.dispatchDelivery(placed.order.id));
            expect(dispatch.status).toBe('ACTIVE');
            expect(
              calculateEndDayFinancialProjection({
                orders: [dispatch],
                expenses: [],
                configuration: cfg,
              }).recognizedSalesMinor,
            ).toBe(0);
            expect((await board.dispatchDelivery(placed.order.id)).ok).toBe(false);
          }
          expect(value(await board.markDone(placed.order.id)).status).toBe('DONE');
        }
        now = instant(`${date}T20:00:00Z`);
        const expenseInput = {
          commandId: randomUUID(),
          description: 'Synthetic daily supplies',
          amountMinor: moneyMinor(1000),
          paidFrom: 'CASH' as const,
          note: null,
        };
        const paid = value(await expenses.createExpense(expenseInput));
        expect(value(await expenses.createExpense(expenseInput)).id).toBe(paid.id);
        now = instant(`${date}T21:00:00Z`);
        if (day === 0) {
          // Worker forgot End Day. The next normal service morning must not add sales to yesterday.
          now = instant('2026-12-21T07:00:00Z');
          const stale = value(await session.submitPin('4821'));
          if (stale.status !== 'ACTIVE')
            throw Error('Recovery still needs an authenticated operator.');
          expect(stale.businessDayId).toBe(dayId);
          const workspace = value(await orders.loadWorkspace(scope));
          const staleDraft = value(
            await orders.saveDraft({
              ...workspace.draft,
              lines: [
                {
                  id: parseEntityId<DraftLineId>(randomUUID()),
                  productId,
                  productName: 'Test meal',
                  unitPriceMinor: moneyMinor(16000),
                  quantity: 1,
                  modifiers: [],
                  comboBeverages: [],
                  itemNote: null,
                  addedSequence: 1,
                },
              ],
              payment: payments[0]!,
            }),
          );
          const rejected = await orders.placeOrder(staleDraft);
          expect(rejected.ok).toBe(false);
          if (rejected.ok) throw Error('New sale accepted on a forgotten business day');
          expect(rejected.error.message).toMatch(/End Day/i);
          expect(scalar(file, 'SELECT COUNT(*) AS value FROM orders')).toBe(3);
          const staleExpense = await expenses.createExpense({
            ...expenseInput,
            commandId: randomUUID(),
          });
          expect(staleExpense.ok).toBe(false);
          expect(value(await expenses.createExpense(expenseInput)).id).toBe(paid.id);
          expect(scalar(file, 'SELECT COUNT(*) AS value FROM expenses')).toBe(1);
          expect(value(await endDay.discardDraft(scope))).toBe(true);
        }
        const close = {
          businessDayId: dayId,
          draftScopeId: scope,
          actualPayments: [
            { paymentMethodId: cash, actualMinor: moneyMinor(day === 4 ? 25000 : 22000) },
            { paymentMethodId: digital, actualMinor: moneyMinor(day === 2 ? 25500 : 25000) },
          ],
          varianceReasons: [
            { paymentMethodId: cash, reason: null },
            { paymentMethodId: digital, reason: null },
          ],
        };
        expect(value(await endDay.closeDay(close)).replayed).toBe(false);
        expect(value(await endDay.closeDay(close)).replayed).toBe(true);
        expect(await db.transaction((tx) => tx.businessDays.getOpenForShop(shopId))).toBeNull();
      }
      expect(dayIds.size).toBe(7);
      expect(allOrders.size).toBe(21);
      expect(
        scalar(file, "SELECT COUNT(*) AS value FROM business_days WHERE status='CLOSED'"),
      ).toBe(7);
      expect(
        scalar(file, 'SELECT COUNT(*) AS value FROM worker_sessions WHERE ended_at IS NOT NULL'),
      ).toBe(7);
      expect(scalar(file, "SELECT COUNT(*) AS value FROM orders WHERE status='DONE'")).toBe(21);
      expect(scalar(file, "SELECT sum(total_minor) AS value FROM orders WHERE status='DONE'")).toBe(
        339500,
      );
      expect(scalar(file, 'SELECT COUNT(*) AS value FROM reconciliations')).toBe(7);
      expect(scalar(file, 'SELECT COUNT(*) AS value FROM expenses')).toBe(7);
      expect(scalar(file, 'SELECT SUM(amount_minor) AS value FROM expenses')).toBe(7000);
      expect(
        scalar(file, 'SELECT sum(quantity_delta_micros) AS value FROM inventory_movements'),
      ).toBe(89500000);
      expect(
        scalar(file, "SELECT COUNT(*) AS value FROM outbox_events WHERE event_type='ORDER_PLACED'"),
      ).toBe(21);
      expect(
        scalar(
          file,
          "SELECT COUNT(*) AS value FROM outbox_events WHERE event_type='BUSINESS_DAY_CLOSED'",
        ),
      ).toBe(7);
      // Actual persisted SQLite outbox is the shared boundary consumed by the Edge materializer.
      const pending = await db.transaction((tx) => tx.outbox.listPending(now, 1000, shopId));
      expect(pending.length).toBe(scalar(file, 'SELECT COUNT(*) AS value FROM outbox_events'));
      const plans = pending.map((event) => {
        try {
          return buildRemoteMaterializationPlanV1(toOperationsSyncEnvelopeV1(event));
        } catch (error) {
          throw new Error(
            `Failed persisted ${event.eventType}, aggregate revision ${event.aggregateRevision}`,
            { cause: error },
          );
        }
      });
      // This fixture has stock quantity but no supplier cost; the actual SQLite
      // outbox must carry unknown cost through the remote write, never zero.
      const consumed = plans
        .flatMap((plan) => plan.mutations)
        .filter(
          (m) => m.table === 'inventory_movements' && m.row.movement_type === 'ORDER_CONSUMPTION',
        );
      expect(consumed).toHaveLength(21);
      expect(consumed.every((m) => m.row.unit_cost_minor === null)).toBe(true);
      expect(
        plans.some((plan) => plan.mutations.some((m) => m.row.modifier_id === modifierId)),
      ).toBe(true);
      expect(
        plans.some((plan) => plan.mutations.some((m) => m.row.inventory_item_id === itemId)),
      ).toBe(true);
      // Exercise the real transport and durable outbox against a deliberately simulated
      // receipt server. This proves loss/retry/restart on the sender, not PostgreSQL materialization.
      const receipts = new Map<string, string>();
      const attempts: string[] = [];
      const lostEventId = pending.find((event) => event.eventType === 'ORDER_PLACED')!.id;
      const transport = new HttpOutboxTransport({
        endpoint: 'https://sync.example.test/events',
        fetcher: (async (_url, init) => {
          const body = String(init?.body);
          const plan = buildRemoteMaterializationPlanV1(JSON.parse(body));
          attempts.push(plan.eventId);
          const previous = receipts.get(plan.eventId);
          if (previous !== undefined) {
            expect(body).toBe(previous);
            return new Response(JSON.stringify({ status: 'REPLAY' }));
          }
          receipts.set(plan.eventId, body);
          // Receiver committed but sender never saw a response.
          if (plan.eventId === lostEventId) throw new TypeError('connection reset after commit');
          return new Response(JSON.stringify({ status: 'APPLIED' }));
        }) as typeof fetch,
      });
      const syncing = () => new OutboxSyncService(db, transport, runtime, shopId);
      const firstPass = await syncing().syncOnce(500);
      expect(firstPass.failed).toBe(1);
      expect(attempts.at(-1)).toBe(lostEventId);
      const receiverCount = receipts.size;
      expect(
        scalar(file, 'SELECT COUNT(*) AS value FROM outbox_events WHERE delivered_at IS NOT NULL'),
      ).toBe(receiverCount - 1);
      // Remain offline for hours, then restart the sender process and replay the pending event.
      await db.close();
      db = new SqliteOperationsDatabase(file);
      await db.initialize();
      expect((await syncing().syncOnce(500)).attempted).toBe(0);
      now = instant('2026-12-27T06:00:00Z');
      const secondPass = await syncing().syncOnce(500);
      expect(secondPass).toMatchObject({ failed: 0, quarantined: 0, pendingCount: 0 });
      expect(attempts.filter((id) => id === lostEventId)).toHaveLength(2);
      expect(receipts.size).toBe(pending.length);
      expect(attempts).toHaveLength(pending.length + 1);
      expect(
        scalar(file, 'SELECT COUNT(*) AS value FROM outbox_events WHERE delivered_at IS NOT NULL'),
      ).toBe(pending.length);
      expect(scalar(file, 'SELECT SUM(total_minor) AS value FROM orders')).toBe(339500);
    } finally {
      await reader.close();
      await drafts.close();
      await expense.close();
      await db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
