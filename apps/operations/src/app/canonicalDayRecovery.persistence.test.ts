import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  SqliteOperationsDatabase,
  SqliteOperatorSessionReadModel,
  SqliteExpenseLedgerStore,
  SqliteOrderDraftStore,
} from '@tux/persistence/sqlite';
import {
  IndexedDbOperationsDatabase,
  IndexedDbOperatorSessionReadModel,
  IndexedDbExpenseLedgerStore,
  IndexedDbOrderDraftStore,
} from '@tux/persistence/browser';
import {
  calculateEndDayFinancialProjection,
  moneyMinor,
  createOpenBusinessDay,
  instant,
  parseEntityId,
  operationsSyncPayloadJson,
  type OutboxEvent,
  type OutboxEventId,
  type ShopId,
  type BusinessDayId,
  type WorkerId,
  type WorkerSessionId,
} from '@tux/domain';
import { HttpOutboxTransport, OutboxSyncService } from '@tux/sync';
import {
  parseCanonicalDayState,
  cacheVerifiedPurchaseProjection,
  OperationsEndDayService,
  reconcileCanonicalDayRecovery,
  assertSafeOfflineDay,
} from '@tux/application';
const id = () => randomUUID();
const shopId = parseEntityId<ShopId>(id());
const workerId = parseEntityId<WorkerId>(id());
const stamp = instant('2026-12-27T13:00:00Z');
const day = {
  ...createOpenBusinessDay({
    id: parseEntityId<BusinessDayId>(id()),
    shopId,
    startedByWorkerId: workerId,
    startedAt: stamp,
  }),
  lastAllocatedDisplayOrderNo: 1,
};
const order = {
  id: id(),
  shopId,
  businessDayId: day.id,
  displayOrderNo: 1,
  idempotencyKey: 'recover-940',
  source: 'POS',
  status: 'DONE',
  operatorWorkerId: workerId,
  operatorName: 'Worker QA',
  createdAt: stamp,
  fulfillment: {
    orderTypeId: id(),
    orderTypeLabel: 'Take Away',
    behavior: 'TAKE_AWAY',
    delivery: null,
  },
  items: [
    {
      id: id(),
      productId: id(),
      productName: 'Recovery Burger',
      unitPriceMinor: 94000,
      quantity: 1,
      modifiers: [],
      comboBeverages: [],
      itemNote: null,
    },
  ],
  orderNote: null,
  itemsSubtotalMinor: 94000,
  discountMinor: 0,
  deliveryFeeMinor: 0,
  totalMinor: 94000,
  payments: [
    {
      id: id(),
      method: { id: id(), label: 'Cash', logicType: 'CASH' },
      allocatedMinor: 94000,
      receivedMinor: 100000,
      changeMinor: 6000,
    },
  ],
  lifecycle: { revision: 1, doneAt: '2026-12-27T13:01:00Z', cancellation: null, returned: null },
};
const canonical = () =>
  parseCanonicalDayState(
    {
      shopId,
      openDayId: day.id,
      openDay: day,
      openWorkerCount: 0,
      localDayStatus: null,
      snapshot: {
        version: 1,
        dayId: day.id,
        revision: '100',
        fingerprint: 'a'.repeat(64),
        orders: [order],
        expenses: [],
        sessions: [],
        workers: [{ id: workerId, shopId, displayName: 'Worker QA', active: true }],
        reconciliation: null,
      },
    },
    shopId,
  );
describe.each(['sqlite', 'indexeddb'] as const)(
  'canonical recovery through %s persistence',
  (kind) => {
    it('recovers terminal EGP 940 order without creating a local START, preserves history across reopening and restricts offline', async () => {
      const temp = await mkdtemp(join(tmpdir(), 'tux-canonical-recovery-'));
      const sqlitePath = join(temp, 'local.sqlite');
      const name = 'tux-canonical-' + id();
      const open = () =>
        kind === 'sqlite'
          ? new SqliteOperationsDatabase(sqlitePath)
          : new IndexedDbOperationsDatabase(name);
      let db = open();
      await db.initialize();
      try {
        await db.transaction((tx) =>
          tx.shops.put({ id: shopId, name: 'Recovery fixture', active: true }),
        );
        await expect(
          reconcileCanonicalDayRecovery({
            database: db,
            shopId,
            drainLocalOutbox: async () => {},
            readCanonicalState: async () => canonical(),
          }),
        ).resolves.toEqual({ existingDay: true });
        const result = await db.transaction(async (tx) => ({
          orders: await tx.orders.listByBusinessDay(day.id),
          outbox: await tx.outbox.getDeliveryStatus(shopId),
          marker: await tx.businessDays.getCanonicalVerification(day.id),
          worker: await tx.workers.getById(workerId),
        }));
        expect(result.orders).toHaveLength(1);
        expect(result.orders[0]?.totalMinor).toBe(94000);
        const projection = calculateEndDayFinancialProjection({
          orders: result.orders,
          expenses: [],
          configuration: {
            shopId,
            version: 1,
            updatedAt: stamp,
            categories: [],
            products: [],
            modifiers: [],
            productModifierLinks: [],
            comboBeverageOptions: [],
            recipeLines: [],
            orderTypes: [],
            deliveryZones: [],
            paymentMethods: [
              {
                id: result.orders[0]!.payments[0]!.method.id,
                shopId,
                displayName: 'Cash',
                logicType: 'CASH',
                requiresReconciliation: true,
                active: true,
                sortOrder: 0,
              },
            ],
          },
        });
        expect(projection.recognizedSalesMinor).toBe(94000);
        expect(projection.expectedPayments[0]?.expectedMinor).toBe(94000);
        expect(result.outbox.pendingCount).toBe(0);
        expect(result.marker).toBe('RECOVERY_ONLY:' + 'a'.repeat(64));
        expect(result.worker?.active).toBe(false);
        await cacheVerifiedPurchaseProjection(db, day.id, {
          totalMinor: moneyMinor(23000),
          cashMinor: moneyMinor(7000),
        });
        await db.close();
        db = open();
        await db.initialize();
        expect(
          await db.transaction((tx) => tx.businessDays.getCanonicalPurchaseProjection!(day.id)),
        ).toEqual({ totalMinor: 23000, cashMinor: 7000 });
        expect(await db.transaction((tx) => tx.orders.listByBusinessDay(day.id))).toHaveLength(1);
        await expect(assertSafeOfflineDay(db, shopId)).rejects.toThrow(/verify/);
        await expect(
          reconcileCanonicalDayRecovery({
            database: db,
            shopId,
            drainLocalOutbox: async () => {},
            readCanonicalState: async () => canonical(),
          }),
        ).resolves.toEqual({ existingDay: true });
        expect(await db.transaction((tx) => tx.orders.listByBusinessDay(day.id))).toHaveLength(1);
      } finally {
        await db.close();
        await rm(temp, { recursive: true, force: true });
      }
    });
  },
);

describe.each(['sqlite', 'indexeddb'] as const)(
  'owner-reviewed stale order snapshot through %s',
  (kind) => {
    it.each([false, true])(
      'preserves the local evidence and reconciles only lifecycle (stored immutable drift: %s)',
      async (storedDrift) => {
        const temp = await mkdtemp(join(tmpdir(), 'tux-stale-snapshot-'));
        const name = 'tux-stale-snapshot-' + id();
        const open = () =>
          kind === 'sqlite'
            ? new SqliteOperationsDatabase(join(temp, 'local.sqlite'))
            : new IndexedDbOperationsDatabase(name);
        let db = open();
        await db.initialize();
        try {
          const state = canonical();
          const completed = state.snapshot!.orders[0]!;
          const stale = {
            ...completed,
            orderNote: 'Stale local receipt note',
            items: completed.items.map((item) => ({
              ...item,
              productName: 'Private fixture item',
            })),
            payments: completed.payments.map((payment) =>
              payment.receivedMinor === null
                ? payment
                : {
                    ...payment,
                    receivedMinor: moneyMinor(110000),
                    changeMinor: moneyMinor(16000),
                  },
            ),
          };
          const stored = storedDrift ? stale : completed;
          const canonicalActive = {
            ...completed,
            status: 'ACTIVE' as const,
            lifecycle: { revision: 0, doneAt: null, cancellation: null, returned: null },
          };
          const remote = { ...state, snapshot: { ...state.snapshot!, orders: [canonicalActive] } };
          const event: OutboxEvent = {
            id: parseEntityId<OutboxEventId>(id()),
            shopId,
            businessDayId: day.id,
            aggregateType: 'ORDER',
            aggregateId: completed.id,
            aggregateRevision: 1,
            eventType: 'ORDER_MARKED_DONE',
            idempotencyKey: 'stale-event-only',
            payloadVersion: 1,
            payload: operationsSyncPayloadJson({
              eventType: 'ORDER_MARKED_DONE',
              version: 1,
              order: stale,
              transition: {
                eventType: 'ORDER_MARKED_DONE',
                revision: 1,
                fromStatus: 'ACTIVE',
                toStatus: 'DONE',
                at: completed.lifecycle!.doneAt!,
                workerId,
                workerName: 'Worker QA',
                reason: null,
                foodPrepared: null,
                stockRestored: null,
              },
              inventoryMovements: [],
              deliveryFailedExpense: null,
            }),
            createdAt: completed.lifecycle!.doneAt!,
            attemptCount: 0,
            nextAttemptAt: null,
            lastError: null,
            deliveredAt: null,
          };
          await db.transaction(async (tx) => {
            await tx.shops.put({ id: shopId, name: 'Stale fixture shop', active: true });
            await tx.workers.put({
              id: workerId,
              shopId,
              displayName: 'Worker QA',
              active: true,
              pinHash: 'fixture',
            });
            await tx.businessDays.put(day);
            await tx.orders.insert(stored);
            await tx.outbox.append(event);
            await tx.businessDays.putCanonicalVerification(day.id, 'a'.repeat(64));
          });
          const transport = new HttpOutboxTransport({
            endpoint: 'https://sync.example.test/operations-sync',
            fetcher: async () =>
              new Response(
                JSON.stringify({
                  error: 'stale_operational_revision',
                  canonicalStatus: 'ACTIVE',
                  canonicalOperationalRevision: 0,
                  conflictId: event.id,
                }),
                { status: 409 },
              ),
          });
          let confirmed = false;
          const runtime = { now: () => instant('2026-12-27T13:05:00Z') };
          const run = () =>
            new OutboxSyncService(
              db,
              {
                deliver: (e) => transport.deliver(e),
                reportOfflineConflict: async () =>
                  confirmed
                    ? {
                        resolved: true,
                        acceptedEventIds: [],
                        decision: 'CONFIRM_CANONICAL',
                        resolvedAt: runtime.now(),
                        ownerEmployeeId: id(),
                        canonicalResolution: {
                          status: 'ACTIVE',
                          lifecycle: canonicalActive.lifecycle,
                        },
                        canonicalMovementIds: {},
                      }
                    : { resolved: false, acceptedEventIds: [], decision: null },
              },
              runtime,
              shopId,
            ).syncOnce();
          expect((await run()).quarantinedCount).toBe(1);
          expect(
            await db.transaction((tx) => tx.outbox.hasUnresolvedOwnerReview!(shopId, completed.id)),
          ).toBe(true);
          expect(
            (await db.transaction((tx) => tx.outbox.listOfflineConflictReviews!(shopId)))[0]
              ?.events[0]?.payload,
          ).toEqual(event.payload);
          expect((await db.transaction((tx) => tx.orders.getById(completed.id)))?.status).toBe(
            'DONE',
          );
          await db.close();
          db = open();
          await db.initialize();
          expect(
            (await db.transaction((tx) => tx.outbox.listOfflineConflictReviews!(shopId)))[0]
              ?.events[0]?.payload,
          ).toEqual(event.payload);
          confirmed = true;
          expect((await run()).quarantinedCount).toBe(0);
          expect(await db.transaction((tx) => tx.orders.getById(completed.id))).toMatchObject({
            status: 'ACTIVE',
            orderNote: stored.orderNote,
            payments: stored.payments,
          });
          const check = () =>
            reconcileCanonicalDayRecovery({
              database: db,
              shopId,
              drainLocalOutbox: async () => {},
              readCanonicalState: async () => remote,
            });
          if (storedDrift) {
            await expect(check()).rejects.toThrow(
              /history differs.*order payments, order items, order metadata.*Do not reset/,
            );
            await expect(check()).rejects.toThrow(
              /history differs.*order payments, order items, order metadata.*Do not reset/,
            );
            expect(
              await db.transaction((tx) => tx.businessDays.getCanonicalVerification(day.id)),
            ).toBe('CONFLICT');
            await check().catch((cause: Error) => {
              expect(cause.message).toContain(day.id);
              expect(cause.message).toContain(completed.id);
              expect(cause.message).not.toContain('Private fixture item');
              expect(cause.message).not.toContain(stale.orderNote);
              expect(cause.message).not.toContain('110000');
            });
            expect(await db.transaction((tx) => tx.orders.getById(completed.id))).toMatchObject({
              orderNote: stale.orderNote,
              items: stale.items,
              payments: stale.payments,
            });
          } else {
            await expect(check()).resolves.toEqual({ existingDay: true });
          }
        } finally {
          await db.close();
          await rm(temp, { recursive: true, force: true });
        }
      },
    );
  },
);

describe.each(['sqlite', 'indexeddb'] as const)('offline close and restart through %s', (kind) => {
  it('queues immutable reconciliation, close and signout at 03:00 Cairo, blocks new day until accepted, preserves orders and purchase cache', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'tux-offline-close-'));
    const sqlitePath = join(temp, 'local.sqlite');
    const name = 'tux-offline-close-' + id();
    const open = () =>
      kind === 'sqlite'
        ? new SqliteOperationsDatabase(sqlitePath)
        : new IndexedDbOperationsDatabase(name);
    let db = open();
    await db.initialize();
    const readModel =
      kind === 'sqlite'
        ? new SqliteOperatorSessionReadModel(sqlitePath)
        : new IndexedDbOperatorSessionReadModel(name);
    if (readModel instanceof IndexedDbOperatorSessionReadModel) await readModel.initialize();
    const expenseStore =
      kind === 'sqlite'
        ? new SqliteExpenseLedgerStore(sqlitePath)
        : new IndexedDbExpenseLedgerStore(name);
    await expenseStore.initialize();
    const draftStore =
      kind === 'sqlite'
        ? new SqliteOrderDraftStore(sqlitePath)
        : new IndexedDbOrderDraftStore(name + '-drafts');
    await draftStore.initialize();
    try {
      const snapshot = canonical().snapshot!;
      const record = snapshot.orders[0]!;
      const paymentMethodId = record.payments[0]!.method.id;
      await db.transaction(async (tx) => {
        await tx.shops.put({ id: shopId, name: 'Offline fixture', active: true });
        await tx.workers.put({
          id: workerId,
          shopId,
          displayName: 'Worker QA',
          active: true,
          pinHash: 'fixture',
        });
        await tx.businessDays.put(day);
        await tx.workerSessions.put({
          id: parseEntityId<WorkerSessionId>(id()),
          shopId,
          businessDayId: day.id,
          workerId,
          startedAt: stamp,
          endedAt: null,
        });
        await tx.orders.insert(record);
        await tx.configuration.put({
          shopId,
          version: 1,
          updatedAt: stamp,
          categories: [],
          products: [],
          modifiers: [],
          productModifierLinks: [],
          comboBeverageOptions: [],
          recipeLines: [],
          orderTypes: [],
          deliveryZones: [],
          paymentMethods: [
            {
              id: paymentMethodId,
              shopId,
              displayName: 'Cash',
              logicType: 'CASH',
              requiresReconciliation: true,
              active: true,
              sortOrder: 0,
            },
          ],
        });
        await tx.businessDays.putCanonicalVerification(day.id, 'a'.repeat(64));
      });
      await cacheVerifiedPurchaseProjection(db, day.id, {
        totalMinor: moneyMinor(23000),
        cashMinor: moneyMinor(0),
      });
      let authorityChecks = 0;
      const service = new OperationsEndDayService(
        db,
        readModel,
        draftStore,
        expenseStore,
        { now: () => instant('2026-12-28T01:00:00Z'), createUuid: id },
        undefined,
        async () => {
          throw new Error('Offline network must not be used');
        },
        async () => {
          authorityChecks++;
          await assertSafeOfflineDay(db, shopId);
          return 'OFFLINE';
        },
      );
      const input = {
        businessDayId: day.id,
        draftScopeId: 'orders-main',
        actualPayments: [{ paymentMethodId, actualMinor: moneyMinor(94000) }],
      };
      const preview = await service.previewReconciliation(input);
      expect(preview).toMatchObject({
        ok: true,
        value: {
          recognizedSalesMinor: 94000,
          totalExpensesMinor: 23000,
          purchaseProjection: { totalMinor: 23000, cashMinor: 0 },
        },
      });
      const closed = await service.closeDay({
        ...input,
        varianceReasons: [],
        purchaseProjection: { totalMinor: moneyMinor(23000), cashMinor: moneyMinor(0) },
      });
      expect(closed.ok).toBe(true);
      expect(authorityChecks).toBe(2);
      const pending = await db.transaction((tx) =>
        tx.outbox.listPending(instant('9999-12-31T23:59:59Z'), 20, shopId),
      );
      expect(pending.map((event) => event.eventType)).toEqual([
        'RECONCILIATION_RECORDED',
        'BUSINESS_DAY_CLOSED',
        'WORKER_SIGNED_OUT',
      ]);
      await db.close();
      db = open();
      await db.initialize();
      expect((await db.transaction((tx) => tx.businessDays.getById(day.id)))?.status).toBe(
        'CLOSED',
      );
      await expect(
        reconcileCanonicalDayRecovery({
          database: db,
          shopId,
          drainLocalOutbox: async () => {},
          readCanonicalState: async () => canonical(),
        }),
      ).rejects.toThrow(/pending local|closed/);
      const after = await db.transaction((tx) =>
        tx.outbox.listPending(instant('9999-12-31T23:59:59Z'), 20, shopId),
      );
      expect(after).toEqual(pending);
      // Synthetic server receipts acknowledge each original event, with no rewritten ID.
      await db.transaction(async (tx) => {
        for (const event of pending)
          await tx.outbox.markDelivered(event.id, instant('2026-12-28T07:00:00Z'));
      });
      await expect(
        reconcileCanonicalDayRecovery({
          database: db,
          shopId,
          drainLocalOutbox: async () => {},
          readCanonicalState: async () => ({ day: null, openWorkerCount: 0, localDayStatus: null }),
        }),
      ).resolves.toEqual({ existingDay: false });
      expect(await db.transaction((tx) => tx.orders.listByBusinessDay(day.id))).toHaveLength(1);
    } finally {
      await readModel.close();
      await expenseStore.close();
      await draftStore.close();
      await db.close();
      await rm(temp, { recursive: true, force: true });
    }
  }, 30_000); // Native SQLite durable I/O and reopen can exceed 5s on a Windows CI runner.
});
