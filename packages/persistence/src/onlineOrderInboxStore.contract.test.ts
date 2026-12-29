import 'fake-indexeddb/auto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { instant, parseEntityId, type DeliveryZoneId, type ShopId } from '@tux/domain';
import { IndexedDbOnlineOrderInboxStore } from './browser/IndexedDbOnlineOrderInboxStore';
import {
  parseCachedOnlineOrderRequest,
  type CachedOnlineOrderRequest,
} from './onlineOrderInboxStore';
import { SqliteOnlineOrderInboxStore } from './sqlite/SqliteOnlineOrderInboxStore';

const shopId = parseEntityId<ShopId>('11111111-1111-4111-8111-111111111111');
const otherShopId = parseEntityId<ShopId>('22222222-2222-4222-8222-222222222222');
const deliveryZoneId = parseEntityId<DeliveryZoneId>('66666666-6666-4666-8666-666666666666');
const requestId = '33333333-3333-4333-8333-333333333333';
const secondRequestId = '44444444-4444-4444-8444-444444444444';
const processingOrderId = '55555555-5555-4555-8555-555555555555';
const processingDeviceId = '77777777-7777-4777-8777-777777777777';
const directories: string[] = [];
const indexedDbNames = new Set<string>();

function pending(
  id = requestId,
  requestShopId = shopId,
  createdAt = '2026-09-08T10:00:00.000Z',
): CachedOnlineOrderRequest {
  return {
    requestId: id,
    shopId: requestShopId,
    status: 'PENDING',
    catalogRevision: 'a'.repeat(64),
    fulfillmentPreference: 'DELIVERY',
    paymentPreference: 'CASH',
    customerName: 'Ahmed Mohamed',
    normalizedPhone: '01001234567',
    deliveryAddress: 'Nasr City, Cairo',
    requestedShopId: requestShopId,
    deliveryZoneId,
    deliveryZoneName: 'Nasr City',
    deliveryFeeMinor: 3_000,
    deliveryMinimumOrderMinor: 15_000,
    deliveryFallbackUsed: false,
    trustedItems: [
      {
        productId: '66666666-6666-4666-8666-666666666666',
        productName: 'TUX Burger',
        unitPriceMinor: 19_000,
        quantity: 1,
        modifiers: [],
        comboBeverage: null,
        note: null,
      },
    ],
    itemsSubtotalMinor: 19_000,
    orderNote: null,
    createdAt: instant(createdAt),
    processingOrderId: null,
    processingStartedAt: null,
    processingExpiresAt: null,
  };
}

function processing(): CachedOnlineOrderRequest {
  return {
    ...pending(),
    status: 'PROCESSING',
    processingOrderId,
    processingStartedAt: instant('2026-09-08T10:05:00.000Z'),
    processingExpiresAt: instant('2026-09-08T22:05:00.000Z'),
    processingDeviceId,
    reservationOriginDeviceId: processingDeviceId,
  };
}

function sqlitePath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'tux-online-inbox-'));
  directories.push(directory);
  return join(directory, 'inbox.sqlite3');
}

function indexedDbName(): string {
  const name = `tux-online-inbox-${crypto.randomUUID()}`;
  indexedDbNames.add(name);
  return name;
}

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
  for (const name of indexedDbNames) {
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  }
  indexedDbNames.clear();
});

describe('SqliteOnlineOrderInboxStore', () => {
  it('persists an omission-safe, idempotent, shop-scoped pending request projection across restart', async () => {
    const path = sqlitePath();
    const store = new SqliteOnlineOrderInboxStore(path);
    await store.initialize();
    await store.upsertMany([pending(), pending(requestId, otherShopId)]);
    await store.upsertMany([processing()]);

    expect(await store.list(shopId)).toEqual([processing()]);
    expect((await store.list(otherShopId)).map((request) => request.shopId)).toEqual([otherShopId]);
    await store.close();

    const reopened = new SqliteOnlineOrderInboxStore(path);
    await reopened.initialize();
    await reopened.upsertMany([pending(secondRequestId, shopId, '2026-09-08T10:10:00.000Z')]);
    expect((await reopened.list(shopId)).map((request) => request.requestId)).toEqual([
      requestId,
      secondRequestId,
    ]);

    await reopened.remove(otherShopId, requestId);
    expect((await reopened.list(shopId)).map((request) => request.requestId)).toContain(requestId);
    await reopened.remove(shopId, requestId);
    expect((await reopened.list(shopId)).map((request) => request.requestId)).toEqual([
      secondRequestId,
    ]);
    await reopened.close();
  });
});

describe('IndexedDbOnlineOrderInboxStore', () => {
  it('persists an omission-safe, idempotent, shop-scoped pending request projection across restart', async () => {
    const name = indexedDbName();
    const store = new IndexedDbOnlineOrderInboxStore(name);
    await store.initialize();
    await store.upsertMany([pending(), pending(requestId, otherShopId)]);
    await store.upsertMany([processing()]);

    expect(await store.list(shopId)).toEqual([processing()]);
    expect((await store.list(otherShopId)).map((request) => request.shopId)).toEqual([otherShopId]);
    await store.close();

    const reopened = new IndexedDbOnlineOrderInboxStore(name);
    await reopened.initialize();
    await reopened.upsertMany([pending(secondRequestId, shopId, '2026-09-08T10:10:00.000Z')]);
    expect((await reopened.list(shopId)).map((request) => request.requestId)).toEqual([
      requestId,
      secondRequestId,
    ]);

    await reopened.remove(otherShopId, requestId);
    expect((await reopened.list(shopId)).map((request) => request.requestId)).toContain(requestId);
    await reopened.remove(shopId, requestId);
    expect((await reopened.list(shopId)).map((request) => request.requestId)).toEqual([
      secondRequestId,
    ]);
    await reopened.close();
  });
});

describe('accepted online-order tombstones', () => {
  it('SQLite keeps a locally accepted request hidden across restart and remote re-upsert', async () => {
    const path = sqlitePath();
    const store = new SqliteOnlineOrderInboxStore(path);
    await store.initialize();
    await store.upsertMany([processing()]);
    await store.markAccepted(shopId, requestId, processingOrderId);
    expect(await store.get(shopId, requestId)).toBeNull();
    expect(await store.list(shopId)).toEqual([]);
    await store.close();

    const reopened = new SqliteOnlineOrderInboxStore(path);
    await reopened.initialize();
    await reopened.upsertMany([processing()]);
    expect(await reopened.get(shopId, requestId)).toBeNull();
    expect(await reopened.list(shopId)).toEqual([]);
    await reopened.close();
  });

  it('IndexedDB keeps a locally accepted request hidden across restart and remote re-upsert', async () => {
    const name = indexedDbName();
    const store = new IndexedDbOnlineOrderInboxStore(name);
    await store.initialize();
    await store.upsertMany([processing()]);
    await store.markAccepted(shopId, requestId, processingOrderId);
    expect(await store.get(shopId, requestId)).toBeNull();
    expect(await store.list(shopId)).toEqual([]);
    await store.close();

    const reopened = new IndexedDbOnlineOrderInboxStore(name);
    await reopened.initialize();
    await reopened.upsertMany([processing()]);
    expect(await reopened.get(shopId, requestId)).toBeNull();
    expect(await reopened.list(shopId)).toEqual([]);
    await reopened.close();
  });
});

/** Exact pre-delivery pickup projection as persisted by an older browser/desktop. */
function legacyPickup(id = requestId, scope = shopId): Record<string, unknown> {
  const raw: Record<string, unknown> = {
    ...pending(id, scope),
    fulfillmentPreference: 'PICKUP',
    deliveryAddress: null,
  };
  for (const key of [
    'requestedShopId',
    'deliveryZoneId',
    'deliveryZoneName',
    'deliveryFeeMinor',
    'deliveryMinimumOrderMinor',
    'deliveryFallbackUsed',
  ])
    delete raw[key];
  return raw;
}
async function rawIndexedDb<T>(
  name: string,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(name);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('requests', 'readwrite');
      const result = operation(tx.objectStore('requests'));
      tx.oncomplete = () => resolve(result.result);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

describe('persisted legacy pickup inbox authority', () => {
  it('restores a missing requestedShopId in IndexedDB only, without modifying original cached bytes', async () => {
    const name = indexedDbName();
    const store = new IndexedDbOnlineOrderInboxStore(name);
    await store.initialize();
    const raw = legacyPickup();
    await rawIndexedDb(name, (rows) => rows.put(raw));
    // Fresh wire input must remain strict.
    expect(() => parseCachedOnlineOrderRequest(raw)).toThrow('requestedShopId must be a UUID');
    expect(await store.list(shopId)).toMatchObject([
      {
        requestId,
        shopId,
        requestedShopId: shopId,
        fulfillmentPreference: 'PICKUP',
        deliveryZoneId: null,
        deliveryFeeMinor: null,
        deliveryFallbackUsed: false,
      },
    ]);
    expect(await store.get(shopId, requestId)).toMatchObject({ requestedShopId: shopId });
    expect(await rawIndexedDb(name, (rows) => rows.get([shopId, requestId]))).toEqual(raw);
    await store.close();
    const reopened = new IndexedDbOnlineOrderInboxStore(name);
    await reopened.initialize();
    expect(await reopened.get(shopId, requestId)).toMatchObject({ requestedShopId: shopId });
    await reopened.close();
  });
  it('restores a null requestedShopId in SQLite only, preserving original stored payload', async () => {
    const path = sqlitePath();
    const store = new SqliteOnlineOrderInboxStore(path);
    await store.initialize();
    const raw: Record<string, unknown> = { ...legacyPickup(), requestedShopId: null };
    const db = new DatabaseSync(path);
    const encoded = JSON.stringify(raw);
    try {
      db.prepare(
        'INSERT INTO online_order_inbox(shop_id,request_id,created_at,payload_json) VALUES(?,?,?,?)',
      ).run(shopId, requestId, String(raw.createdAt), encoded);
      expect(await store.list(shopId)).toMatchObject([
        { requestedShopId: shopId, deliveryZoneId: null, deliveryFallbackUsed: false },
      ]);
      expect(await store.get(shopId, requestId)).toMatchObject({ requestedShopId: shopId });
      expect(
        db
          .prepare('SELECT payload_json FROM online_order_inbox WHERE request_id=?')
          .get(requestId)?.['payload_json'],
      ).toBe(encoded);
    } finally {
      db.close();
      await store.close();
    }
  });
  it('does not parse malformed unrelated-shop or accepted-tombstoned rows before the current shop', async () => {
    const name = indexedDbName();
    const store = new IndexedDbOnlineOrderInboxStore(name);
    await store.initialize();
    const raw = legacyPickup();
    await rawIndexedDb(name, (rows) => rows.put(raw));
    await rawIndexedDb(name, (rows) =>
      rows.put({ ...legacyPickup(secondRequestId, otherShopId), requestedShopId: 'corrupt' }),
    );
    await store.markAccepted(shopId, secondRequestId, processingOrderId);
    await rawIndexedDb(name, (rows) =>
      rows.put({ ...legacyPickup(secondRequestId), requestedShopId: 'corrupt' }),
    );
    expect((await store.list(shopId)).map((row) => row.requestId)).toEqual([requestId]);
    expect(
      await rawIndexedDb(name, (rows) => rows.get([otherShopId, secondRequestId])),
    ).toMatchObject({ requestedShopId: 'corrupt' });
    expect(await rawIndexedDb(name, (rows) => rows.get([shopId, secondRequestId]))).toMatchObject({
      requestedShopId: 'corrupt',
    });
    await store.close();
  });
  it('does not trust a SQLite payload from another scoped shop or mismatched request key', async () => {
    const path = sqlitePath();
    const store = new SqliteOnlineOrderInboxStore(path);
    await store.initialize();
    const db = new DatabaseSync(path);
    try {
      for (const raw of [
        legacyPickup(requestId, otherShopId),
        legacyPickup(secondRequestId, shopId),
      ]) {
        const encoded = JSON.stringify(raw);
        db.prepare(
          'INSERT OR REPLACE INTO online_order_inbox(shop_id,request_id,created_at,payload_json) VALUES(?,?,?,?)',
        ).run(shopId, requestId, String(raw.createdAt), encoded);
        await expect(store.get(shopId, requestId)).rejects.toThrow('authority');
        expect(
          db
            .prepare('SELECT payload_json FROM online_order_inbox WHERE request_id=?')
            .get(requestId)?.['payload_json'],
        ).toBe(encoded);
      }
    } finally {
      db.close();
      await store.close();
    }
  });
  it.each([
    { requestedShopId: 'not-a-uuid' },
    { requestedShopId: otherShopId },
    { fulfillmentPreference: 'DELIVERY' },
    { deliveryFeeMinor: 123 },
    { deliveryFallbackUsed: true },
  ])(
    'does not invent missing or conflicting authority for invalid persisted row %#',
    async (changes) => {
      const name = indexedDbName();
      const store = new IndexedDbOnlineOrderInboxStore(name);
      await store.initialize();
      const raw = { ...legacyPickup(), ...changes };
      await rawIndexedDb(name, (rows) => rows.put(raw));
      await expect(store.get(shopId, requestId)).rejects.toThrow();
      expect(await rawIndexedDb(name, (rows) => rows.get([shopId, requestId]))).toEqual(raw);
      await store.close();
    },
  );
});
