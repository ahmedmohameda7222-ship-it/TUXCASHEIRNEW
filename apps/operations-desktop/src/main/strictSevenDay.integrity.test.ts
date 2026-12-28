import { createHash, randomUUID } from 'node:crypto';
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
  assertSafeOfflineDay,
  reconcileCanonicalDayRecovery,
  parseCanonicalDayState,
  fetchCanonicalResponse,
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
  type OrderId,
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
  type OpenBusinessDay,
  type WorkerSession,
  type OrderSnapshot,
  businessDayRequiresRecovery,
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

describe.each([false, true])('7 days, SQLite, normal=%s', (normalSingleTerminal) => {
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
        await tx.shops.put({
          id: shopId,
          name: 'Synthetic independent restaurant',
          active: true,
        });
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
                    ? [
                        {
                          modifierId,
                          label: 'Extra',
                          unitPriceMinor: moneyMinor(500),
                          quantity: 1,
                        },
                      ]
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
          if (normalSingleTerminal && day === 1 && i === 0) {
            now = instant(`${date}T11:00:04Z`);
            expect(value(await board.undoDone(placed.order.id)).status).toBe('ACTIVE');
            now = instant(`${date}T11:00:05Z`);
            expect(value(await board.markDone(placed.order.id)).status).toBe('DONE');
          }
          if (normalSingleTerminal && isDelivery) {
            expect(
              value(
                await board.returnDelivery({
                  orderId: placed.order.id,
                  reason: 'Courier returned without settlement',
                }),
              ).status,
            ).toBe('RETURNED');
            expect(
              (await board.returnDelivery({ orderId: placed.order.id, reason: 'Repeated click' }))
                .ok,
            ).toBe(false);
          }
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
            {
              paymentMethodId: cash,
              actualMinor: moneyMinor(day === 4 ? (normalSingleTerminal ? 6000 : 25000) : 22000),
            },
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
      expect(scalar(file, "SELECT COUNT(*) AS value FROM orders WHERE status='DONE'")).toBe(
        normalSingleTerminal ? 20 : 21,
      );
      expect(scalar(file, "SELECT sum(total_minor) AS value FROM orders WHERE status='DONE'")).toBe(
        normalSingleTerminal ? 320500 : 339500,
      );
      expect(scalar(file, 'SELECT COUNT(*) AS value FROM reconciliations')).toBe(7);
      expect(scalar(file, 'SELECT COUNT(*) AS value FROM expenses')).toBe(
        normalSingleTerminal ? 8 : 7,
      );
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
      expect(consumed).toHaveLength(normalSingleTerminal ? 22 : 21);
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
      if (normalSingleTerminal) {
        // Real persisted sender, ordinary queued lifecycle and end-day events, no conflicting writer.
        const transport = new HttpOutboxTransport({
          endpoint: 'https://sync.example.test/events',
          fetcher: (async (_url, init) => {
            const body = String(init?.body);
            const plan = buildRemoteMaterializationPlanV1(JSON.parse(body));
            attempts.push(plan.eventId);
            const prior = receipts.get(plan.eventId);
            if (prior !== undefined) {
              expect(body).toBe(prior);
              return new Response(JSON.stringify({ status: 'REPLAY' }));
            }
            receipts.set(plan.eventId, body);
            if (plan.eventId === lostEventId) throw new TypeError('connection reset after commit');
            return new Response(JSON.stringify({ status: 'APPLIED' }));
          }) as typeof fetch,
        });
        const sender = () => new OutboxSyncService(db, transport, runtime, shopId);
        expect((await sender().syncOnce(500)).failed).toBe(1);
        const receiverCount = receipts.size;
        expect(
          scalar(
            file,
            'SELECT COUNT(*) AS value FROM outbox_events WHERE delivered_at IS NOT NULL',
          ),
        ).toBe(receiverCount - 1);
        await db.close();
        db = new SqliteOperationsDatabase(file);
        await db.initialize();
        expect((await sender().syncOnce(500)).attempted).toBe(0);
        now = instant('2026-12-27T06:00:00Z');
        expect(await sender().syncOnce(500)).toMatchObject({
          failed: 0,
          quarantined: 0,
          pendingCount: 0,
          quarantinedCount: 0,
        });
        expect(attempts.filter((id) => id === lostEventId)).toHaveLength(2);
        expect([...receipts.keys()]).toEqual(pending.map((event) => event.id));
        expect(
          scalar(
            file,
            'SELECT COUNT(*) AS value FROM outbox_events WHERE delivered_at IS NOT NULL',
          ),
        ).toBe(pending.length);
        expect(
          scalar(
            file,
            "SELECT COUNT(*) AS value FROM expenses WHERE kind='DELIVERY_FAILED' AND amount_minor IS NULL",
          ),
        ).toBe(1);
        expect(
          scalar(file, 'SELECT SUM(reserved_delta_micros) AS value FROM inventory_movements'),
        ).toBe(0);
        expect(
          scalar(file, 'SELECT SUM(quantity_delta_micros) AS value FROM inventory_movements'),
        ).toBe(89500000);
        expect((await sender().syncOnce(500)).attempted).toBe(0);
        return;
      }
      const conflictEvent = pending.filter((event) => event.eventType === 'ORDER_PLACED')[1]!;
      const conflictEvents = pending.filter(
        (event) =>
          event.aggregateId === conflictEvent.aggregateId && event.aggregateType === 'ORDER',
      );
      const lifecycleEvent = pending.filter((event) => event.eventType === 'ORDER_MARKED_DONE')[2]!;
      const lifecycleEvents = pending.filter(
        (event) =>
          event.aggregateId === lifecycleEvent.aggregateId &&
          event.aggregateRevision !== null &&
          event.aggregateRevision >= lifecycleEvent.aggregateRevision!,
      );
      const lifecycleOrderId = parseEntityId<OrderId>(lifecycleEvent.aggregateId);
      const lifecycleEnvelope = toOperationsSyncEnvelopeV1(lifecycleEvent);
      if (!('inventoryMovements' in lifecycleEnvelope.payload))
        throw new Error('Missing local consumed stock evidence.');
      const rejectedMovement = lifecycleEnvelope.payload.inventoryMovements[0]!;
      const ownerId = randomUUID();
      let ownerResolved = false;
      let reportCalls = 0;
      const stableJson = (value: unknown): string => {
        if (value === null || typeof value !== 'object') return JSON.stringify(value);
        if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
        const object = value as Record<string, unknown>;
        return (
          '{' +
          Object.keys(object)
            .sort()
            .map((key) => JSON.stringify(key) + ':' + stableJson(object[key]))
            .join(',') +
          '}'
        );
      };

      const transport = new HttpOutboxTransport({
        endpoint: 'https://sync.example.test/events',
        fetcher: (async (_url, init) => {
          const body = String(init?.body);
          const request = JSON.parse(body);
          if (request.action === 'REPORT_OFFLINE_CONFLICT_V1') {
            reportCalls += 1;
            const canonicalReview = request.conflictId === lifecycleEvent.id;
            expect(request.conflictId).toBe(canonicalReview ? lifecycleEvent.id : conflictEvent.id);
            expect(request.events.map((event: { eventId: string }) => event.eventId)).toEqual(
              (canonicalReview ? lifecycleEvents : conflictEvents).map((event) => event.id),
            );
            const acks = request.events.map((env: { eventId: string }) => {
              const payloadSha256 = createHash('sha256').update(stableJson(env)).digest('hex');
              if (ownerResolved && !canonicalReview) receipts.set(env.eventId, JSON.stringify(env));
              return {
                eventId: env.eventId,
                payloadSha256,
                accepted: ownerResolved && !canonicalReview,
                canonicalMovementIds: [],
              };
            });
            return new Response(
              JSON.stringify({
                ok: true,
                conflictId: request.conflictId,
                status: ownerResolved ? 'RESOLVED' : 'UNRESOLVED',
                decision: ownerResolved
                  ? canonicalReview
                    ? 'CONFIRM_CANONICAL'
                    : 'CONFIRM_LOCAL_SALE_FROM_COUNT'
                  : null,
                ownerEmployeeId: ownerResolved ? ownerId : null,
                resolvedAt: ownerResolved ? now : null,
                canonicalResolution:
                  canonicalReview && ownerResolved
                    ? {
                        status: 'CANCELLED',
                        revision: lifecycleEvent.aggregateRevision,
                        dispatchedAt: null,
                        doneAt: null,
                        cancellation: {
                          at: lifecycleEvent.createdAt,
                          workerId: null,
                          workerName: 'Owner',
                          adminEmployeeId: ownerId,
                          foodPrepared: false,
                          stockRestored: true,
                          reason: 'Verified cancellation',
                        },
                        returned: null,
                      }
                    : null,
                events: acks,
              }),
            );
          }
          const plan = buildRemoteMaterializationPlanV1(JSON.parse(body));
          attempts.push(plan.eventId);
          const previous = receipts.get(plan.eventId);
          if (previous !== undefined) {
            expect(body).toBe(previous);
            return new Response(JSON.stringify({ status: 'REPLAY' }));
          }
          if (plan.eventId === conflictEvent.id)
            return new Response(
              JSON.stringify({
                error: 'inventory_reservation_rejected',
                conflictId: conflictEvent.id,
              }),
              { status: 422 },
            );
          if (plan.eventId === lifecycleEvent.id)
            return new Response(
              JSON.stringify({
                error: 'stale_operational_revision',
                canonicalStatus: 'CANCELLED',
                canonicalOperationalRevision: lifecycleEvent.aggregateRevision,
                conflictId: lifecycleEvent.id,
              }),
              { status: 409 },
            );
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
      expect(secondPass).toMatchObject({
        failed: 0,
        quarantined: 2,
        pendingCount: 0,
        quarantinedCount: conflictEvents.length + lifecycleEvents.length,
      });
      expect(reportCalls).toBe(2);
      expect(receipts.size).toBe(pending.length - conflictEvents.length - lifecycleEvents.length);
      // Exact conflict stream survives reopening; owner decision appears on next
      // report, without retransmitting stale placement or inventing stock.
      await db.close();
      db = new SqliteOperationsDatabase(file);
      await db.initialize();
      expect(
        (await db.transaction((tx) => tx.outbox.listOfflineConflictReviews!(shopId)))
          .find((review) => review.conflictId === conflictEvent.id)
          ?.events.map((event) => event.id),
      ).toEqual(conflictEvents.map((event) => event.id));
      expect(
        await db.transaction((tx) => tx.outbox.hasUnresolvedOwnerReview!(shopId, lifecycleOrderId)),
      ).toBe(true);
      // Canonical cancellation feed releases the reservation; local DONE consumption
      // already consumed it. Subsequent Owner decision must reverse only the exact
      // rejected local movement, leaving canonical release and original facts.
      await db.transaction((tx) =>
        tx.inventory.upsertCanonicalMovement({
          ...rejectedMovement,
          id: parseEntityId<InventoryMovementId>(randomUUID()),
          movementType: 'ORDER_RESERVATION_RELEASE',
          quantityDeltaMicros: stockQuantityMicros(0),
          reservedDeltaMicros: stockQuantityMicros(rejectedMovement.reservedDeltaMicros ?? 0),
          idempotencyKey: 'fixture-canonical-cancel-release',
          compensatesMovementId: null,
        }),
      );
      // A corrupted/different local movement with the same quantities must not
      // be reversed or acknowledged merely because its ID matches.
      await db.transaction((tx) =>
        tx.inventory.upsertCanonicalMovement({
          ...rejectedMovement,
          movementType: 'ADMIN_ADJUSTMENT',
        }),
      );
      ownerResolved = true;
      const thirdPass = await syncing().syncOnce(500);
      expect(thirdPass.quarantinedCount).toBe(lifecycleEvents.length);
      expect(
        await db.transaction((tx) => tx.outbox.hasUnresolvedOwnerReview!(shopId, lifecycleOrderId)),
      ).toBe(true);
      expect((await db.transaction((tx) => tx.orders.getById(lifecycleOrderId)))?.status).toBe(
        'DONE',
      );
      expect(
        scalar(
          file,
          'SELECT COUNT(*) AS value FROM outbox_events WHERE owner_review_resolved_at IS NOT NULL',
        ),
      ).toBe(0);
      // Restore fixture's exact evidence and retry the same verified Owner decision.
      await db.transaction((tx) => tx.inventory.upsertCanonicalMovement(rejectedMovement));
      const fourthPass = await syncing().syncOnce(500);
      expect(fourthPass).toMatchObject({
        failed: 0,
        quarantined: 0,
        pendingCount: 0,
        quarantinedCount: 0,
      });
      expect(reportCalls).toBe(5);
      expect(attempts.filter((id) => id === lostEventId)).toHaveLength(2);
      expect(attempts.filter((id) => id === conflictEvent.id)).toHaveLength(1);
      expect(receipts.size).toBe(pending.length - lifecycleEvents.length);
      expect(
        scalar(file, 'SELECT COUNT(*) AS value FROM outbox_events WHERE delivered_at IS NOT NULL'),
      ).toBe(pending.length - lifecycleEvents.length);
      expect(
        scalar(
          file,
          'SELECT COUNT(*) AS value FROM outbox_events WHERE owner_review_resolved_at IS NOT NULL AND delivered_at IS NULL',
        ),
      ).toBe(lifecycleEvents.length);
      const reviewedOrder = await db.transaction((tx) => tx.orders.getById(lifecycleOrderId));
      expect(reviewedOrder?.status).toBe('CANCELLED');
      expect(reviewedOrder?.lifecycle?.ownerReviewGeneration).toBe(lifecycleEvent.id);
      expect(
        await db.transaction((tx) => tx.outbox.hasUnresolvedOwnerReview!(shopId, lifecycleOrderId)),
      ).toBe(false);
      expect(
        scalar(file, 'SELECT sum(quantity_delta_micros) AS value FROM inventory_movements'),
      ).toBe(90000000);
      expect(
        scalar(file, 'SELECT sum(reserved_delta_micros) AS value FROM inventory_movements'),
      ).toBe(0);
      expect(scalar(file, 'SELECT SUM(total_minor) AS value FROM orders')).toBe(339500);
    } finally {
      await reader.close();
      await drafts.close();
      await expense.close();
      await db.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

/** Real SQLite + actual sender/plan/parser, isolated simulated receiver. This
 * exercises the same-device guard across restart, cutoff, lost ACK and close. */
it('same laptop preserves original day and all receipts across disconnect, 06:00, explained 409, close and next day', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'tux-same-device-recovery-')),
    file = join(folder, 'operations.sqlite');
  let db = new SqliteOperationsDatabase(file),
    reader = new SqliteOperatorSessionReadModel(file),
    drafts = new SqliteOrderDraftStore(file),
    expense = new SqliteExpenseLedgerStore(file);
  let now = instant('2026-12-28T00:46:03Z'),
    offline = false,
    lostPlacement = false,
    lostClose = false,
    explainConflict = false;
  const runtime = { now: () => now, createUuid: randomUUID },
    deviceId = randomUUID();
  const receipts = new Map<string, string>(),
    attempts = new Map<string, number>(),
    remoteOrders = new Map<string, OrderSnapshot>(),
    remoteSessions = new Map<string, WorkerSession>();
  let remoteDay: OpenBusinessDay | null = null,
    closedDay: string | null = null;
  const transport = new HttpOutboxTransport({
    endpoint: 'https://fixture.invalid/events',
    fetcher: (async (_url, init) => {
      if (offline) throw new TypeError('Fixture connection unavailable');
      const body = String(init?.body),
        envelope = JSON.parse(body) as ReturnType<typeof toOperationsSyncEnvelopeV1>,
        plan = buildRemoteMaterializationPlanV1(envelope),
        payload = envelope.payload;
      attempts.set(plan.eventId, (attempts.get(plan.eventId) ?? 0) + 1);
      if (receipts.has(plan.eventId)) {
        expect(receipts.get(plan.eventId)).toBe(body);
        return new Response(JSON.stringify({ status: 'REPLAY' }));
      }
      switch (payload.eventType) {
        case 'BUSINESS_DAY_STARTED':
          remoteDay = payload.businessDay as OpenBusinessDay;
          break;
        case 'WORKER_SIGNED_IN':
        case 'WORKER_SWITCHED':
        case 'WORKER_SIGNED_OUT':
          remoteSessions.set(payload.session.id, payload.session);
          if (payload.previousSession)
            remoteSessions.set(payload.previousSession.id, payload.previousSession);
          break;
        case 'ORDER_PLACED':
          if (!remoteDay) throw Error('Missing canonical day');
          remoteOrders.set(payload.order.id, payload.order);
          remoteDay = { ...remoteDay, lastAllocatedDisplayOrderNo: payload.order.displayOrderNo };
          break;
        case 'ORDER_MARKED_DONE':
          remoteOrders.set(payload.order.id, payload.order);
          break;
        case 'BUSINESS_DAY_CLOSED':
          closedDay = envelope.businessDayId;
          remoteDay = null;
          break;
      }
      receipts.set(plan.eventId, body);
      if (payload.eventType === 'ORDER_PLACED' && !lostPlacement) {
        lostPlacement = true;
        throw new TypeError('Fixture lost ACK after commit');
      }
      if (payload.eventType === 'BUSINESS_DAY_CLOSED' && !lostClose) {
        lostClose = true;
        throw new TypeError('Fixture lost close ACK after commit');
      }
      return new Response(JSON.stringify({ status: 'APPLIED' }));
    }) as typeof fetch,
  });
  const drain = async () => {
    await new OutboxSyncService(db, transport, runtime, shopId).syncOnce(500);
  };
  const readCanonical = async (localDayId: string | null) => {
    const response = await fetchCanonicalResponse(async () => {
      if (offline) throw new TypeError('Fixture snapshot unavailable');
      if (explainConflict)
        return new Response(
          JSON.stringify({
            error: 'canonical_snapshot_incomplete',
            reason: 'missing_or_stale_canonical_records',
          }),
          { status: 409 },
        );
      const day = remoteDay;
      if (day && localDayId !== day.id)
        throw Error('Same device must present its original local day identity');
      const sessions = [...remoteSessions.values()]
          .filter((x) => x.businessDayId === day?.id)
          .map((x) => ({ ...x, deviceId })),
        orders = [...remoteOrders.values()].filter((x) => x.businessDayId === day?.id);
      const facts = {
        orders,
        expenses: [],
        sessions,
        workers: [{ id: workerId, shopId, displayName: 'Fixture cashier', active: true }],
        reconciliation: null,
      };
      return new Response(
        JSON.stringify({
          shopId,
          openDayId: day?.id ?? null,
          openDay: day,
          openWorkerCount: day ? sessions.filter((x) => x.endedAt === null).length : 0,
          localDayStatus: localDayId === closedDay ? 'CLOSED' : day ? 'OPEN' : null,
          openingConfigurationAuthority: day ? 'CAPTURED' : 'NONE',
          openingConfigurationVersion: day ? 1 : null,
          snapshot: day
            ? {
                version: 1,
                dayId: day.id,
                revision: String(receipts.size),
                fingerprint: createHash('sha256').update(JSON.stringify(facts)).digest('hex'),
                ...facts,
              }
            : null,
        }),
      );
    });
    return parseCanonicalDayState(await response.json(), shopId);
  };
  const verify = () =>
    reconcileCanonicalDayRecovery({
      database: db,
      shopId,
      readCanonicalState: readCanonical,
      drainLocalOutbox: drain,
      requireOpeningAuthority: true,
    });
  const services = () => {
    const c = new ApplicationCommandCoordinator();
    return {
      session: new OperationsSessionService(
        db,
        reader,
        { verify: async (pin, stored) => stored === 'fixture:' + pin },
        runtime,
      ),
      orders: new OperationsOrdersService(db, reader, drafts, runtime, c),
      board: new OperationsOrdersBoardService(db, reader, runtime, c),
      expenses: new OperationsExpensesService(db, reader, expense, runtime, c),
      endDay: new OperationsEndDayService(db, reader, drafts, expense, runtime, c),
    };
  };
  const init = async () => {
    await db.initialize();
    await drafts.initialize();
    await expense.initialize();
  };
  const closeHandles = async () => {
    await reader.close();
    await drafts.close();
    await expense.close();
    await db.close();
  };
  const reopen = async () => {
    await closeHandles();
    db = new SqliteOperationsDatabase(file);
    reader = new SqliteOperatorSessionReadModel(file);
    drafts = new SqliteOrderDraftStore(file);
    expense = new SqliteExpenseLedgerStore(file);
    await init();
  };
  try {
    await init();
    await db.transaction(async (tx) => {
      await tx.shops.put({ id: shopId, name: 'Fixture single restaurant', active: true });
      await tx.workers.put({
        id: workerId,
        shopId,
        displayName: 'Fixture cashier',
        pinHash: 'fixture:4821',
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
      await tx.inventory.appendMovement({
        id: parseEntityId<InventoryMovementId>(randomUUID()),
        shopId,
        businessDayId: null,
        itemId,
        movementType: 'ADMIN_ADJUSTMENT',
        quantityDeltaMicros: stockQuantityMicros(10000000),
        idempotencyKey: 'fixture-opening-stock',
        workerId,
        orderId: null,
        createdAt: now,
        compensatesMovementId: null,
      });
    });
    let { session, orders, board, expenses, endDay } = services();
    expect(await verify()).toEqual({ existingDay: false });
    const state = value(await session.submitPin('4821'));
    if (state.status !== 'ACTIVE') throw Error('Expected day');
    const dayId = state.businessDayId;
    expect(await verify()).toEqual({ existingDay: true });
    now = instant('2026-12-28T03:50:00Z');
    const workspace = value(await orders.loadWorkspace(scope));
    const draft = value(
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
        payment: {
          mode: 'SPLIT',
          methodAId: cash,
          amountAMinor: moneyMinor(7000),
          methodBId: digital,
        },
      }),
    );
    const placed = value(await orders.placeOrder(draft)).order;
    await drain();
    expect(lostPlacement).toBe(true);
    expect(remoteOrders.size).toBe(1);
    expect(await db.transaction((tx) => tx.outbox.getDeliveryStatus(shopId))).toMatchObject({
      pendingCount: 1,
    });
    offline = true;
    await reopen();
    ({ session, orders, board, expenses, endDay } = services());
    now = instant('2026-12-28T03:59:59Z');
    await expect(assertSafeOfflineDay(db, shopId)).resolves.toBeUndefined();
    const resumed = value(await session.submitPin('4821'));
    expect(resumed).toMatchObject({ status: 'ACTIVE', businessDayId: dayId });
    expect(businessDayRequiresRecovery(state.businessDayStartedAt, now)).toBe(false);
    expect(value(await board.loadBoard()).orders).toMatchObject([
      { id: placed.id, status: 'ACTIVE' },
    ]);
    now = instant('2026-12-28T04:00:00Z');
    expect(businessDayRequiresRecovery(state.businessDayStartedAt, now)).toBe(true);
    const stale = { ...draft, checkoutIntentKey: randomUUID() };
    expect((await orders.placeOrder(stale)).ok).toBe(false);
    expect(
      (
        await expenses.createExpense({
          commandId: randomUUID(),
          description: 'Late expense',
          amountMinor: moneyMinor(1000),
          paidFrom: 'CASH',
          note: null,
        })
      ).ok,
    ).toBe(false);
    expect(scalar(file, 'SELECT COUNT(*) AS value FROM orders')).toBe(1);
    expect(value(await board.markDone(placed.id)).status).toBe('DONE');
    offline = false;
    now = instant('2026-12-28T04:01:00Z');
    expect(await verify()).toEqual({ existingDay: true });
    expect(remoteOrders.get(placed.id)?.status).toBe('DONE');
    expect(remoteOrders.size).toBe(1);
    expect([...attempts.values()].filter((x) => x === 2).length).toBe(1);
    const before = scalar(file, 'SELECT COUNT(*) AS value FROM outbox_events');
    explainConflict = true;
    await expect(verify()).rejects.toThrow(/complete Business Day history/);
    await expect(assertSafeOfflineDay(db, shopId)).rejects.toThrow();
    expect(scalar(file, 'SELECT COUNT(*) AS value FROM outbox_events')).toBe(before);
    explainConflict = false;
    expect(await verify()).toEqual({ existingDay: true });
    const close = {
      businessDayId: dayId,
      draftScopeId: scope,
      actualPayments: [
        { paymentMethodId: cash, actualMinor: moneyMinor(7000) },
        { paymentMethodId: digital, actualMinor: moneyMinor(9000) },
      ],
      varianceReasons: [
        { paymentMethodId: cash, reason: null },
        { paymentMethodId: digital, reason: null },
      ],
    };
    expect(value(await endDay.closeDay(close)).replayed).toBe(false);
    await drain();
    expect(lostClose).toBe(true);
    await reopen();
    ({ session, orders, board, expenses, endDay } = services());
    await expect(assertSafeOfflineDay(db, shopId)).rejects.toThrow(/starting a new Business Day/);
    now = instant('2026-12-28T04:04:00Z');
    expect(await verify()).toEqual({ existingDay: false });
    expect(value(await session.submitPin('4821'))).toMatchObject({ status: 'ACTIVE' });
    const next = await db.transaction((tx) => tx.businessDays.getOpenForShop(shopId));
    expect(next?.id).not.toBe(dayId);
    expect(scalar(file, "SELECT COUNT(*) AS value FROM business_days WHERE status='CLOSED'")).toBe(
      1,
    );
    expect(scalar(file, 'SELECT COUNT(*) AS value FROM reconciliations')).toBe(1);
    expect(scalar(file, 'SELECT COUNT(*) AS value FROM orders')).toBe(1);
    expect(
      scalar(file, 'SELECT SUM(quantity_delta_micros) AS value FROM inventory_movements'),
    ).toBe(9500000);
  } finally {
    await closeHandles();
    await rm(folder, { recursive: true, force: true });
  }
});
