import 'fake-indexeddb/auto';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  instant,
  parseEntityId,
  parseStoredCatalogId,
  stockQuantityMicros,
  type InventoryItem,
  type InventoryMovementId,
  type ShopId,
} from '@tux/domain';
import { IndexedDbOperationsDatabase } from '@tux/persistence/browser';
import { SqliteOperationsDatabase } from '@tux/persistence/sqlite';
import { expect, it, describe } from 'vitest';
import { inventoryCostProjection } from '../../../supabase/functions/operations-inventory/costProjection';
import { HttpInventoryFeedTransport, InventoryConvergenceService } from './inventoryConvergence';

const SHOP = parseEntityId<ShopId>('21000000-0000-4000-8000-000000000001');
const OTHER_SHOP = parseEntityId<ShopId>('21000000-0000-4000-8000-000000000002');
// Imported PostgreSQL catalog identity with non-RFC UUID version: existing data only.
const UNKNOWN = parseStoredCatalogId<InventoryItem['id']>('abcdabcd-abcd-abcd-abcd-abcdabcdabcd');
const FREE = parseStoredCatalogId<InventoryItem['id']>('21000000-0000-4000-8000-000000000003');
const OTHER = parseStoredCatalogId<InventoryItem['id']>('21000000-0000-4000-8000-000000000004');
const MOVEMENT = parseEntityId<InventoryMovementId>('21000000-0000-4000-8000-000000000005');
const AT = instant('2026-12-27T09:00:00Z');
function item(id: InventoryItem['id'], shopId = SHOP): InventoryItem {
  return {
    id,
    shopId,
    name: 'fixture',
    trackingMode: 'RECIPE_TRACKED',
    unitLabel: 'kg',
    active: true,
  };
}
const items = [item(UNKNOWN), item(FREE)];
const cost = (itemId: InventoryItem['id'], weightedUnitCostMinor: number) => ({
  itemId,
  weightedUnitCostMinor,
});
const row = (
  inventory_item_id: InventoryItem['id'],
  version: number,
  weighted_unit_cost_minor: number | null,
) => ({ inventory_item_id, version, weighted_unit_cost_minor });
const page = (cursor: string, rows: ReturnType<typeof row>[]) => ({
  shopId: SHOP,
  items,
  movements: [],
  nextCursor: cursor,
  hasMore: false,
  ...inventoryCostProjection(items, rows),
});

async function legacyMovementCost(kind: 'sqlite' | 'indexeddb', path: string): Promise<unknown> {
  if (kind === 'sqlite') {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return db
        .prepare('SELECT unit_cost_minor FROM inventory_movements WHERE id=?')
        .get(MOVEMENT)?.['unit_cost_minor'];
    } finally {
      db.close();
    }
  }
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(path);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const request = db
        .transaction('inventoryMovements')
        .objectStore('inventoryMovements')
        .get(MOVEMENT);
      request.onerror = () => {
        db.close();
        reject(request.error);
      };
      request.onsuccess = () => {
        db.close();
        resolve(request.result?.unitCostMinor);
      };
    };
  });
}

describe('nullable versioned inventory cost feed', () => {
  it('keeps old wire costs numeric, emits explicit unknown ids and fences DB v0 versus no row', () => {
    expect(
      inventoryCostProjection(items, [row(UNKNOWN, 2, null), row(FREE, 0, 0), row(OTHER, 1, 100)]),
    ).toEqual({
      costs: [cost(FREE, 0)],
      unknownCostItemIds: [UNKNOWN],
      costVersions: [
        { itemId: UNKNOWN, version: 3 },
        { itemId: FREE, version: 1 },
      ],
    });
    expect(inventoryCostProjection(items, [])).toEqual({
      costs: [],
      unknownCostItemIds: [UNKNOWN, FREE],
      costVersions: [
        { itemId: UNKNOWN, version: 0 },
        { itemId: FREE, version: 0 },
      ],
    });
    expect(() => inventoryCostProjection(items, [row(FREE, 0, -1)])).toThrow();
  });

  it.each(['sqlite', 'indexeddb'] as const)(
    'hydrates, rejects stale/legacy resurrection, persists real tombstones and preserves movement history in %s',
    async (kind) => {
      const directory = await mkdtemp(join(tmpdir(), 'tux-inventory-cost-'));
      const path =
        kind === 'sqlite' ? join(directory, 'ops.sqlite') : `cost-${crypto.randomUUID()}`;
      const createDatabase = () =>
        kind === 'sqlite'
          ? new SqliteOperationsDatabase(path)
          : new IndexedDbOperationsDatabase(path);
      let db = createDatabase();
      let response: unknown;
      const queries: string[] = [];
      const server = createServer((req, res) => {
        if (req.headers.authorization !== 'Bearer synthetic-device-token') {
          res.writeHead(401).end();
          return;
        }
        queries.push(req.url ?? '');
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response));
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('Fixture HTTP address unavailable');
      const transport = new HttpInventoryFeedTransport({
        endpoint: `http://127.0.0.1:${address.port}/inventory`,
        headerProvider: () => ({ authorization: 'Bearer synthetic-device-token' }),
      });
      const sync = () => new InventoryConvergenceService(db, transport).syncShop(SHOP);
      const expectCurrent = async (
        value: number | undefined,
        revision: number | null,
        cursor: string,
      ) => {
        await db.transaction(async (tx) => {
          expect(await tx.inventory.getWeightedUnitCost(UNKNOWN)).toBe(value);
          expect(await tx.inventory.getWeightedUnitCostRevision(SHOP, UNKNOWN)).toEqual(
            revision === null ? null : { version: revision, weightedUnitCostMinor: value ?? null },
          );
          expect(await tx.inventory.getWeightedUnitCost(FREE)).toBe(0);
          expect(await tx.inventory.getWeightedUnitCost(OTHER)).toBe(42);
          expect(await tx.inventory.getInventorySyncCursor(SHOP)).toBe(cursor);
          expect(await tx.inventory.getBalance(UNKNOWN)).toEqual({
            onHandMicros: 1_500_000,
            reservedMicros: 0,
            availableMicros: 1_500_000,
          });
        });
      };
      try {
        await db.initialize();
        await db.transaction(async (tx) => {
          for (const id of [SHOP, OTHER_SHOP])
            await tx.shops.put({ id, name: 'fixture', active: true });
          for (const entry of [...items, item(OTHER, OTHER_SHOP)])
            await tx.inventory.putItem(entry);
          await tx.inventory.putWeightedUnitCost(SHOP, UNKNOWN, 8000);
          await tx.inventory.putWeightedUnitCost(SHOP, FREE, 0);
          await tx.inventory.putWeightedUnitCost(OTHER_SHOP, OTHER, 42);
          await tx.inventory.appendMovement({
            id: MOVEMENT,
            shopId: SHOP,
            itemId: UNKNOWN,
            businessDayId: null,
            movementType: 'ADMIN_ADJUSTMENT',
            quantityDeltaMicros: stockQuantityMicros(1_500_000),
            idempotencyKey: 'historical-cost',
            workerId: null,
            unitCostMinor: 8000,
            orderId: null,
            createdAt: AT,
            compensatesMovementId: null,
          });
        });
        // Old feed has no tombstones/revisions; omission must not invalidate prior known state.
        response = {
          shopId: SHOP,
          items,
          movements: [],
          costs: [cost(FREE, 0)],
          nextCursor: '1',
          hasMore: false,
        };
        await sync();
        await expectCurrent(8000, null, '1');
        // Canonical cost becomes unknown, free cost remains genuine zero.
        response = page('2', [row(UNKNOWN, 2, null), row(FREE, 0, 0)]);
        await sync();
        await db.close();
        db = createDatabase();
        await db.initialize();
        await expectCurrent(undefined, 3, '2');
        expect(await legacyMovementCost(kind, path)).toBe(8000);
        // A stale v1 paid-cost response or an old server cannot revive the tombstone.
        response = page('3', [row(UNKNOWN, 0, 8000), row(FREE, 0, 0)]);
        await sync();
        await expectCurrent(undefined, 3, '3');
        response = {
          shopId: SHOP,
          items,
          movements: [],
          costs: [cost(UNKNOWN, 8000), cost(FREE, 0)],
          nextCursor: '4',
          hasMore: false,
        };
        await sync();
        await expectCurrent(undefined, 3, '4');
        await db.transaction(async (tx) => {
          await tx.inventory.clearWeightedUnitCost(SHOP, OTHER); // out-of-scope no-op
          await tx.inventory.replaceConfigurationItems(SHOP, items);
        });
        await expectCurrent(undefined, 3, '4');
        // Same revision with contradictory value, foreign tombstone and invalid array must not advance.
        response = page('5', [row(UNKNOWN, 2, 9000), row(FREE, 0, 0)]);
        await expect(sync()).rejects.toThrow(/same revision/);
        await expectCurrent(undefined, 3, '4');
        response = {
          ...page('5', [row(UNKNOWN, 3, null), row(FREE, 0, 0)]),
          unknownCostItemIds: [UNKNOWN, OTHER],
        };
        await expect(sync()).rejects.toThrow(/out of scope/);
        await expectCurrent(undefined, 3, '4');
        response = {
          ...page('5', [row(UNKNOWN, 3, null), row(FREE, 0, 0)]),
          unknownCostItemIds: null,
        };
        await expect(sync()).rejects.toThrow(/array/);
        await expectCurrent(undefined, 3, '4');
        // A genuine higher canonical revision may supply a known weighted cost again.
        response = page('5', [row(UNKNOWN, 3, 7500), row(FREE, 0, 0)]);
        await sync();
        await db.close();
        db = createDatabase();
        await db.initialize();
        await expectCurrent(7500, 4, '5');
        expect(await legacyMovementCost(kind, path)).toBe(8000);
        expect(queries.some((q) => q.includes('cursor=4'))).toBe(true);
      } finally {
        await db.close();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        if (kind === 'indexeddb')
          await new Promise<void>((resolve, reject) => {
            const request = indexedDB.deleteDatabase(path);
            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
          });
        await rm(directory, { force: true, recursive: true });
      }
    },
  );
});
