import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteOperationsDatabase } from '@tux/persistence/sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createOpenBusinessDay,
  instant,
  moneyMinor,
  parseEntityId,
  type OrderId,
  type OrderSnapshot,
  type ShopId,
} from '@tux/domain';
import type { OperationsDatabase, OperationsTransaction } from '@tux/persistence';
import {
  HttpOrderLifecycleFeedTransport,
  OrderLifecycleConvergenceService,
  OrderLifecycleConflictError,
  type OrderLifecycleFeedPage,
  type OrderLifecycleFeedTransport,
} from './orderLifecycleConvergence';

const shopId = parseEntityId<ShopId>('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
const orderId = parseEntityId<OrderId>('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

afterEach(() => {
  vi.unstubAllGlobals();
});

function order(): OrderSnapshot {
  return {
    id: orderId,
    shopId,
    businessDayId: parseEntityId('cccccccc-cccc-4ccc-8ccc-cccccccccccc'),
    displayOrderNo: 42,
    idempotencyKey: 'order-42',
    status: 'ACTIVE',
    lifecycle: {
      revision: 0,
      doneAt: null,
      cancellation: null,
      returned: null,
    },
    source: 'POS',
    operatorWorkerId: parseEntityId('dddddddd-dddd-4ddd-8ddd-dddddddddddd'),
    operatorName: 'Ahmed',
    createdAt: instant('2026-09-21T03:00:00.000Z'),
    fulfillment: {
      orderTypeId: parseEntityId('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'),
      orderTypeLabel: 'Take away',
      behavior: 'TAKE_AWAY',
      delivery: null,
    },
    items: [
      {
        id: parseEntityId('ffffffff-ffff-4fff-8fff-ffffffffffff'),
        productId: parseEntityId('11111111-1111-4111-8111-111111111111'),
        productName: 'Burger',
        unitPriceMinor: moneyMinor(10000),
        quantity: 1,
        modifiers: [],
        comboBeverages: [],
        itemNote: null,
      },
    ],
    orderNote: null,
    itemsSubtotalMinor: moneyMinor(10000),
    discountMinor: moneyMinor(0),
    deliveryFeeMinor: moneyMinor(0),
    totalMinor: moneyMinor(10000),
    payments: [
      {
        id: parseEntityId('22222222-2222-4222-8222-222222222222'),
        method: {
          id: parseEntityId('33333333-3333-4333-8333-333333333333'),
          label: 'Cash',
          logicType: 'CASH',
        },
        allocatedMinor: moneyMinor(10000),
        receivedMinor: moneyMinor(10000),
        changeMinor: moneyMinor(0),
      },
    ],
  };
}

function fakeDatabase(initial = order()) {
  let stored = initial;
  let cursor: string | null = null;
  const transaction = {
    orders: {
      async getById(id: OrderId) {
        return id === stored.id ? stored : null;
      },
      async updateOperationalState(next: OrderSnapshot) {
        stored = next;
      },
      async getLifecycleSyncCursor(shopId: ShopId) {
        void shopId;
        return cursor;
      },
      async setLifecycleSyncCursor(shopId: ShopId, next: string) {
        void shopId;
        cursor = next;
      },
    },
  } as unknown as OperationsTransaction;
  const database: OperationsDatabase = {
    transaction: async (work) => work(transaction),
  };
  return {
    database,
    get order() {
      return stored;
    },
    get cursor() {
      return cursor;
    },
  };
}

describe('OrderLifecycleConvergenceService', () => {
  it('invokes the default browser fetch with the global receiver', async () => {
    const nativeFetch = vi.fn(function (this: unknown) {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      return Promise.resolve(
        new Response(
          JSON.stringify({
            shopId,
            events: [],
            nextCursor: null,
            hasMore: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', nativeFetch);
    const transport = new HttpOrderLifecycleFeedTransport({
      endpoint: 'https://operations.example.test/api/operations-order-lifecycle',
    });

    await expect(transport.pull(shopId, null)).resolves.toMatchObject({ shopId });
  });

  it('converges a remote dispatch without recognizing DONE or modifying payment facts, then settles with preserved timestamp', async () => {
    const initial: OrderSnapshot = {
      ...order(),
      fulfillment: {
        ...order().fulfillment,
        behavior: 'DELIVERY',
        delivery: {
          customerName: 'Customer',
          customerContactId: null,
          normalizedPhone: '01012345678',
          address: 'Cairo',
          zoneId: parseEntityId('44444444-4444-4444-8444-444444444444'),
          zoneLabel: 'Zone',
          configuredFeeMinor: moneyMinor(0),
          finalFeeMinor: moneyMinor(0),
        },
      },
    };
    const state = fakeDatabase(initial);
    const dispatchedAt = instant('2026-09-21T03:02:00.000Z');
    const transport: OrderLifecycleFeedTransport = {
      pull: async (_shop, cursor) => ({
        shopId,
        events: [
          {
            sequence: cursor === null ? 1 : 2,
            orderId,
            operationalRevision: cursor === null ? 1 : 2,
            status: cursor === null ? 'ACTIVE' : 'DONE',
            eventType: cursor === null ? 'DISPATCHED' : 'MARKED_DONE',
            occurredAt: cursor === null ? dispatchedAt : instant('2026-09-21T03:15:00.000Z'),
            workerId: state.order.operatorWorkerId,
            workerName: 'Ahmed',
            adminEmployeeId: null,
            foodPrepared: null,
            reason: null,
            note: null,
          },
        ],
        nextCursor: cursor === null ? '1' : '2',
        hasMore: false,
      }),
    };
    const service = new OrderLifecycleConvergenceService(state.database, transport);
    await service.syncShop(shopId);
    expect(state.order.status).toBe('ACTIVE');
    expect(state.order.lifecycle).toMatchObject({ revision: 1, dispatchedAt, doneAt: null });
    expect(state.order.payments).toEqual(initial.payments);
    await service.syncShop(shopId);
    expect(state.order.status).toBe('DONE');
    expect(state.order.lifecycle).toMatchObject({
      revision: 2,
      dispatchedAt,
      doneAt: '2026-09-21T03:15:00.000Z',
    });
    expect(state.order.payments).toEqual(initial.payments);
  });
  it('applies an Admin cancellation and advances the durable cursor atomically', async () => {
    const state = fakeDatabase();
    const page: OrderLifecycleFeedPage = {
      shopId,
      events: [
        {
          sequence: 11,
          orderId,
          operationalRevision: 1,
          status: 'CANCELLED',
          eventType: 'CANCELLED',
          occurredAt: instant('2026-09-21T03:05:00.000Z'),
          workerId: null,
          workerName: 'Admin',
          adminEmployeeId: '44444444-4444-4444-8444-444444444444',
          foodPrepared: false,
          reason: {
            id: '55555555-5555-4555-8555-555555555555',
            key: 'customer_cancelled',
            family: 'CANCELLATION',
            label: 'Customer cancelled',
            version: 3,
            scope: 'BUSINESS',
          },
          note: 'Called shop',
        },
      ],
      nextCursor: '11',
      hasMore: false,
    };
    const transport: OrderLifecycleFeedTransport = {
      async pull(requestShopId, cursor) {
        expect(requestShopId).toBe(shopId);
        expect(cursor).toBeNull();
        return page;
      },
    };

    const applied = await new OrderLifecycleConvergenceService(state.database, transport).syncShop(
      shopId,
    );

    expect(applied).toBe(1);
    expect(state.cursor).toBe('11');
    expect(state.order.status).toBe('CANCELLED');
    expect(state.order.lifecycle?.revision).toBe(1);
    expect(state.order.lifecycle?.cancellation).toMatchObject({
      workerId: null,
      workerName: 'Admin',
      adminEmployeeId: '44444444-4444-4444-8444-444444444444',
      reason: 'Customer cancelled',
      stockRestored: true,
    });
  });

  it('ignores older canonical events while still advancing the feed cursor', async () => {
    const state = fakeDatabase();
    const existing = {
      ...state.order,
      status: 'DONE' as const,
      lifecycle: {
        revision: 2,
        doneAt: instant('2026-09-21T03:02:00.000Z'),
        cancellation: null,
        returned: null,
      },
    };
    await state.database.transaction((tx) => tx.orders.updateOperationalState(existing));

    const transport: OrderLifecycleFeedTransport = {
      async pull() {
        return {
          shopId,
          events: [
            {
              sequence: 12,
              orderId,
              operationalRevision: 1,
              status: 'CANCELLED',
              eventType: 'CANCELLED',
              occurredAt: instant('2026-09-21T03:01:00.000Z'),
              workerId: null,
              workerName: 'Admin',
              adminEmployeeId: '44444444-4444-4444-8444-444444444444',
              foodPrepared: false,
              reason: null,
              note: null,
            },
          ],
          nextCursor: '12',
          hasMore: false,
        };
      },
    };

    expect(
      await new OrderLifecycleConvergenceService(state.database, transport).syncShop(shopId),
    ).toBe(0);
    expect(state.order.status).toBe('DONE');
    expect(state.order.lifecycle?.revision).toBe(2);
    expect(state.cursor).toBe('12');
  });

  it('preserves actual SQLite history and cursor across conflicting equal-revision lifecycle and restart, but accepts an identical echo', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tux-lifecycle-conflict-'));
    const path = join(dir, 'orders.sqlite');
    let db = new SqliteOperationsDatabase(path);
    const initial = order();
    const doneAt = instant('2026-09-21T03:02:00.000Z');
    const local: OrderSnapshot = {
      ...initial,
      status: 'DONE',
      lifecycle: { revision: 1, doneAt, cancellation: null, returned: null },
    };
    const event = {
      sequence: 11,
      orderId,
      operationalRevision: 1,
      status: 'DONE' as const,
      eventType: 'MARKED_DONE' as const,
      occurredAt: doneAt,
      workerId: initial.operatorWorkerId,
      workerName: initial.operatorName,
      adminEmployeeId: null,
      foodPrepared: null,
      reason: null,
      note: null,
    };
    const echo: OrderLifecycleFeedTransport = {
      pull: async () => ({ shopId, events: [event], nextCursor: '11', hasMore: false }),
    };
    const conflict: OrderLifecycleFeedTransport = {
      pull: async () => ({
        shopId,
        events: [
          {
            ...event,
            sequence: 12,
            status: 'CANCELLED',
            eventType: 'CANCELLED',
            occurredAt: instant('2026-09-21T03:03:00.000Z'),
            reasonLabel: 'Admin cancellation',
          },
        ],
        nextCursor: '12',
        hasMore: false,
      }),
    };
    try {
      await db.initialize();
      await db.transaction(async (tx) => {
        await tx.shops.put({ id: shopId, name: 'Fixture', active: true });
        await tx.workers.put({
          id: initial.operatorWorkerId,
          shopId,
          displayName: initial.operatorName,
          pinHash: 'fixture',
          active: true,
        });
        await tx.businessDays.put(
          createOpenBusinessDay({
            id: initial.businessDayId,
            shopId,
            startedAt: initial.createdAt,
            startedByWorkerId: initial.operatorWorkerId,
          }),
        );
        await tx.orders.insert(local);
      });
      expect(await new OrderLifecycleConvergenceService(db, echo).syncShop(shopId)).toBe(0);
      expect(await db.transaction((tx) => tx.orders.getLifecycleSyncCursor(shopId))).toBe('11');
      await expect(
        new OrderLifecycleConvergenceService(db, conflict).syncShop(shopId),
      ).rejects.toBeInstanceOf(OrderLifecycleConflictError);
      await db.close();
      db = new SqliteOperationsDatabase(path);
      await db.initialize();
      expect(await db.transaction((tx) => tx.orders.getLifecycleSyncCursor(shopId))).toBe('11');
      expect(await db.transaction((tx) => tx.orders.getById(orderId))).toEqual(local);
      await expect(
        new OrderLifecycleConvergenceService(db, conflict).syncShop(shopId),
      ).rejects.toThrow(/Owner reconciliation is required/);
      expect(await db.transaction((tx) => tx.orders.getLifecycleSyncCursor(shopId))).toBe('11');
    } finally {
      await db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects a cross-shop feed before mutating local state or cursor', async () => {
    const state = fakeDatabase();
    const wrongShop = parseEntityId<ShopId>('66666666-6666-4666-8666-666666666666');
    const transport: OrderLifecycleFeedTransport = {
      async pull() {
        return { shopId: wrongShop, events: [], nextCursor: '20', hasMore: false };
      },
    };

    await expect(
      new OrderLifecycleConvergenceService(state.database, transport).syncShop(shopId),
    ).rejects.toThrow(/shop mismatch/i);
    expect(state.cursor).toBeNull();
    expect(state.order.status).toBe('ACTIVE');
  });
});
