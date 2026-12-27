import 'fake-indexeddb/auto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OperationsBulkStockService } from '@tux/application';
import {
  createOpenBusinessDay,
  instant,
  parseEntityId,
  wholeStockUnits,
  stockQuantityMicros,
  operationsSyncPayloadJson,
  type ShopId,
  type WorkerId,
  type BusinessDayId,
  type InventoryItemId,
  type InventoryMovement,
  type InventoryMovementId,
  type WorkerSessionId,
  type AuditEventId,
  type OutboxEventId,
} from '@tux/domain';
import {
  IndexedDbBulkStockStore,
  IndexedDbOperationsDatabase,
  IndexedDbOperatorSessionReadModel,
} from '@tux/persistence/browser';
import {
  SqliteBulkStockStore,
  SqliteOperationsDatabase,
  SqliteOperatorSessionReadModel,
} from '@tux/persistence/sqlite';
import { HttpOutboxTransport } from './httpTransport';
import { OutboxSyncService } from './outboxSync';
const SHOP = parseEntityId<ShopId>(crypto.randomUUID()),
  WORKER = parseEntityId<WorkerId>(crypto.randomUUID()),
  DAY = parseEntityId<BusinessDayId>(crypto.randomUUID()),
  ITEM = parseEntityId<InventoryItemId>(crypto.randomUUID()),
  NOW = instant('2026-12-27T15:00:00Z');
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function movement(type: InventoryMovement['movementType'], units: number): InventoryMovement {
  const id = parseEntityId<InventoryMovementId>(crypto.randomUUID());
  return {
    id,
    shopId: SHOP,
    businessDayId: DAY,
    itemId: ITEM,
    workerId: WORKER,
    orderId: null,
    createdAt: NOW,
    movementType: type,
    quantityDeltaMicros: wholeStockUnits(units),
    idempotencyKey: `fixture:${id}`,
    compensatesMovementId: null,
  };
}
async function fixture(kind: 'SQLite' | 'IndexedDB') {
  const path =
      kind === 'SQLite'
        ? await mkdtemp(join(tmpdir(), 'bulk-atomic-'))
        : `bulk-${crypto.randomUUID()}`,
    name = kind === 'SQLite' ? join(path, 'local.sqlite') : path;
  const db =
    kind === 'SQLite' ? new SqliteOperationsDatabase(name) : new IndexedDbOperationsDatabase(name);
  await db.initialize();
  const stores =
    kind === 'SQLite'
      ? [new SqliteBulkStockStore(name), new SqliteBulkStockStore(name)]
      : [new IndexedDbBulkStockStore(name), new IndexedDbBulkStockStore(name)];
  const reader =
    kind === 'SQLite'
      ? new SqliteOperatorSessionReadModel(name)
      : new IndexedDbOperatorSessionReadModel(name);
  if (reader instanceof IndexedDbOperatorSessionReadModel) await reader.initialize();
  await Promise.all(stores.map((s) => s.initialize()));
  cleanup.push(async () => {
    await Promise.all(stores.map((s) => s.close()));
    await reader.close();
    await db.close();
    if (kind === 'SQLite') await rm(path, { recursive: true, force: true });
    else
      await new Promise<void>((resolve, reject) => {
        const r = indexedDB.deleteDatabase(name);
        r.onsuccess = () => resolve();
        r.onerror = () => reject(r.error);
      });
  });
  await db.transaction(async (tx) => {
    await tx.shops.put({ id: SHOP, name: 'Test shop', active: true });
    await tx.workers.put({
      id: WORKER,
      shopId: SHOP,
      displayName: 'Worker',
      pinHash: 'fixture',
      active: true,
    });
    await tx.businessDays.put(
      createOpenBusinessDay({ id: DAY, shopId: SHOP, startedAt: NOW, startedByWorkerId: WORKER }),
    );
    await tx.workerSessions.put({
      id: parseEntityId<WorkerSessionId>(crypto.randomUUID()),
      shopId: SHOP,
      businessDayId: DAY,
      workerId: WORKER,
      startedAt: NOW,
      endedAt: null,
    });
    await tx.inventory.putItem({
      id: ITEM,
      shopId: SHOP,
      name: 'Fries bag',
      unitLabel: 'bag',
      trackingMode: 'BULK_MANUAL',
      active: true,
    });
  });
  const first = new OperationsBulkStockService(db, reader, stores[0]!, {
    now: () => NOW,
    createUuid: () => crypto.randomUUID(),
  });
  return {
    db,
    first,
    stores,
    store: stores[0]!,
    balance: () => db.transaction((tx) => tx.inventory.getBalance(ITEM)),
  };
}
describe.each(['SQLite', 'IndexedDB'] as const)(
  'Bulk Stock %s atomic capacity and convergence',
  (kind) => {
    it('rejects zero, handles independent commands racing for last unit, and exact replay', async () => {
      const fx = await fixture(kind);
      expect(
        await fx.first.finishOne({ itemId: ITEM, commandId: crypto.randomUUID() }),
      ).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
      expect(await fx.store.listMovements(ITEM)).toHaveLength(0);
      await fx.db.transaction((tx) => tx.inventory.appendMovement(movement('PURCHASE_RECEIPT', 1)));
      const entries = [movement('BULK_UNIT_FINISHED', -1), movement('BULK_UNIT_FINISHED', -1)];
      const results = await Promise.allSettled(
        entries.map((entry, i) =>
          fx.stores[i]!.commitMovement({
            expectedBusinessDayId: DAY,
            expectedWorkerId: WORKER,
            expectedShopId: SHOP,
            expectedCompensatedMovementId: null,
            movement: entry,
            audit: {
              id: parseEntityId<AuditEventId>(crypto.randomUUID()),
              shopId: SHOP,
              businessDayId: DAY,
              aggregateType: 'INVENTORY_ITEM',
              aggregateId: ITEM,
              eventType: 'INVENTORY_MOVEMENT_RECORDED',
              workerId: WORKER,
              createdAt: NOW,
              details: { movementId: entry.id },
            },
            outbox: {
              id: parseEntityId<OutboxEventId>(crypto.randomUUID()),
              shopId: SHOP,
              businessDayId: DAY,
              aggregateType: 'INVENTORY_ITEM',
              aggregateId: ITEM,
              aggregateRevision: null,
              eventType: 'INVENTORY_MOVEMENT_RECORDED',
              idempotencyKey: `inventory-movement:${entry.id}`,
              payloadVersion: 1,
              payload: operationsSyncPayloadJson({
                eventType: 'INVENTORY_MOVEMENT_RECORDED',
                version: 1,
                movement: entry,
              }),
              createdAt: NOW,
              attemptCount: 0,
              nextAttemptAt: null,
              lastError: null,
              deliveredAt: null,
            },
          }),
        ),
      );
      expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((x) => x.status === 'rejected')).toEqual([
        expect.objectContaining({
          status: 'rejected',
          reason: expect.objectContaining({
            message: expect.stringContaining('Not enough available stock'),
          }),
        }),
      ]);
      const accepted = entries[results.findIndex((x) => x.status === 'fulfilled')]!.id;
      expect(await fx.first.finishOne({ itemId: ITEM, commandId: accepted })).toMatchObject({
        ok: true,
      });
      expect((await fx.balance()).availableMicros).toBe(0);
      expect(await fx.store.listMovements(ITEM)).toHaveLength(2);
      expect(await fx.db.transaction((tx) => tx.outbox.getDeliveryStatus(SHOP))).toMatchObject({
        pendingCount: 1,
      });
    });
    it('prevents fractional overshoot and Undo receipt below zero, while positive receipts recover old negative history', async () => {
      const fx = await fixture(kind);
      await fx.db.transaction((tx) =>
        tx.inventory.appendMovement({
          ...movement('ADMIN_ADJUSTMENT', -1),
          quantityDeltaMicros: stockQuantityMicros(-500000),
        }),
      );
      expect(await fx.first.loadBoard()).toMatchObject({
        ok: true,
        value: { items: [{ currentWholeUnits: -0.5 }] },
      });
      const receipt = crypto.randomUUID();
      expect(await fx.first.addStock({ itemId: ITEM, commandId: receipt, units: 1 })).toMatchObject(
        { ok: true },
      );
      expect((await fx.balance()).availableMicros).toBe(500000);
      expect(
        await fx.first.finishOne({ itemId: ITEM, commandId: crypto.randomUUID() }),
      ).toMatchObject({ ok: false });
      expect(
        await fx.first.undoMovement({
          movementId: parseEntityId<InventoryMovementId>(receipt),
          commandId: crypto.randomUUID(),
        }),
      ).toMatchObject({ ok: false });
      expect((await fx.balance()).availableMicros).toBe(500000);
    });
    it('quarantines stale offline Undo receipt, retains original receipt and refreshes effective board', async () => {
      const fx = await fixture(kind),
        receipt = crypto.randomUUID(),
        undo = crypto.randomUUID();
      expect(await fx.first.addStock({ itemId: ITEM, commandId: receipt, units: 1 })).toMatchObject(
        { ok: true },
      );
      expect(
        await fx.first.undoMovement({
          movementId: parseEntityId<InventoryMovementId>(receipt),
          commandId: undo,
        }),
      ).toMatchObject({ ok: true });
      const seen: string[] = [];
      const transport = new HttpOutboxTransport({
        endpoint: 'https://fixture.invalid',
        fetcher: (async (_url, init) => {
          const envelope = JSON.parse(String(init?.body));
          seen.push(envelope.payload.movement.id);
          return new Response(
            JSON.stringify({ error: 'bulk_stock_insufficient', eventId: envelope.eventId }),
            { status: 422 },
          );
        }) as typeof fetch,
      });
      const events = await fx.db.transaction((tx) => tx.outbox.listPending(NOW, 20, SHOP));
      await fx.db.transaction((tx) =>
        tx.outbox.markDelivered(
          events.find((e) => e.idempotencyKey === `inventory-movement:${receipt}`)!.id,
          NOW,
        ),
      );
      const sync = new OutboxSyncService(fx.db, transport, { now: () => NOW }, SHOP);
      expect(await sync.syncOnce()).toMatchObject({ pendingCount: 0, quarantinedCount: 1 });
      expect(seen).toEqual([undo]);
      expect((await fx.balance()).availableMicros).toBe(1000000);
      expect(
        await fx.store.getMovementById(parseEntityId<InventoryMovementId>(undo)),
      ).toMatchObject({ localRejectedAt: NOW, quantityDeltaMicros: -1000000 });
      expect(
        await fx.first.undoMovement({
          movementId: parseEntityId<InventoryMovementId>(receipt),
          commandId: undo,
        }),
      ).toMatchObject({ ok: false });
    });
  },
);
