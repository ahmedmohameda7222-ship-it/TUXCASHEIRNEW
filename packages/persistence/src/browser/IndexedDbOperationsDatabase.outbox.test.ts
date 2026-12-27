import 'fake-indexeddb/auto';

import {
  instant,
  parseEntityId,
  type BusinessDayId,
  type OrderId,
  type OutboxEvent,
  type OutboxEventId,
  type ShopId,
} from '@tux/domain';
import { afterEach, describe, expect, it } from 'vitest';
import { IndexedDbOperationsDatabase } from './IndexedDbOperationsDatabase';

const A = parseEntityId<ShopId>('11000000-0000-4000-8000-000000000001');
const B = parseEntityId<ShopId>('11000000-0000-4000-8000-000000000002');
const names = new Set<string>();

function outbox(
  id: string,
  shopId: ShopId,
  eventType: OutboxEvent['eventType'],
  createdAt: string,
  retryAt: string | null = null,
): OutboxEvent {
  return {
    id: parseEntityId<OutboxEventId>(id),
    shopId,
    businessDayId: null,
    aggregateType: 'BUSINESS_DAY',
    aggregateId: '21000000-0000-4000-8000-000000000001',
    aggregateRevision: null,
    eventType,
    idempotencyKey: id,
    payloadVersion: 1,
    payload: { fixture: id },
    createdAt: instant(createdAt),
    attemptCount: retryAt === null ? 0 : 1,
    nextAttemptAt: retryAt === null ? null : instant(retryAt),
    lastError: retryAt === null ? null : 'original day delivery delayed',
    deliveredAt: null,
  };
}

afterEach(async () => {
  for (const name of names) {
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  }
  names.clear();
});

describe('IndexedDB Business Day outbox ordering', () => {
  it('keeps Owner-confirmed canonical action evidence undelivered while removing only its unresolved block across restart', async () => {
    const name = 'tux-owner-review-marker-' + crypto.randomUUID();
    names.add(name);
    let db = new IndexedDbOperationsDatabase(name);
    await db.initialize();
    const orderId = parseEntityId<OrderId>('35000000-0000-4000-8000-000000000022');
    const event = {
      ...outbox(
        '33000000-0000-4000-8000-000000000221',
        A,
        'ORDER_MARKED_DONE',
        '2026-10-10T08:00:00.000Z',
      ),
      aggregateType: 'ORDER',
      aggregateId: orderId,
      aggregateRevision: 1,
    };
    try {
      await db.transaction(async (tx) => {
        await tx.outbox.append(event);
        await tx.outbox.quarantine(
          event.id,
          instant('2026-10-10T09:00:00.000Z'),
          'OWNER_REVIEW:LIFECYCLE_CONFLICT verified later',
        );
      });
      await db.close();
      db = new IndexedDbOperationsDatabase(name);
      await db.initialize();
      expect(await db.transaction((tx) => tx.outbox.hasUnresolvedOwnerReview!(A, orderId))).toBe(
        true,
      );
      expect(
        (await db.transaction((tx) => tx.outbox.listOfflineConflictReviews!(A)))[0]?.events[0],
      ).toMatchObject({ id: event.id, createdAt: event.createdAt, deliveredAt: null });
      await db.transaction((tx) =>
        tx.outbox.markOwnerReviewResolved!(event.id, instant('2026-10-10T10:00:00.000Z')),
      );
      await db.close();
      db = new IndexedDbOperationsDatabase(name);
      await db.initialize();
      expect(await db.transaction((tx) => tx.outbox.hasUnresolvedOwnerReview!(A, orderId))).toBe(
        false,
      );
      expect(await db.transaction((tx) => tx.outbox.getDeliveryStatus(A))).toMatchObject({
        quarantinedCount: 0,
        pendingCount: 0,
        lastSuccessfulDeliveryAt: null,
      });
      // Original event is still persisted, but never represented as delivered.
      const raw = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const req = indexedDB.open(name);
        req.onsuccess = () => {
          const physical = req.result;
          const read = physical
            .transaction('outboxEvents', 'readonly')
            .objectStore('outboxEvents')
            .get(event.id);
          read.onsuccess = () => {
            resolve(read.result);
            physical.close();
          };
          read.onerror = () => reject(read.error);
        };
        req.onerror = () => reject(req.error);
      });
      expect(raw).toMatchObject({
        id: event.id,
        createdAt: event.createdAt,
        deliveredAt: null,
        ownerReviewResolvedAt: instant('2026-10-10T10:00:00.000Z'),
      });
      const next = {
        ...event,
        id: parseEntityId<OutboxEventId>('33000000-0000-4000-8000-000000000222'),
        aggregateRevision: 2,
        idempotencyKey: 'owner-review-fresh',
      };
      await db.transaction((tx) => tx.outbox.append(next));
      expect(
        (
          await db.transaction((tx) =>
            tx.outbox.listPending(instant('2026-10-10T11:00:00.000Z'), 50, A),
          )
        ).map((x) => x.id),
      ).toEqual([next.id]);
    } finally {
      await db.close();
    }
  });

  it('replays the original order placement before a recovered lifecycle mutation', async () => {
    const name = 'tux-outbox-order-origin-recovery-' + crypto.randomUUID();
    names.add(name);
    const db = new IndexedDbOperationsDatabase(name);
    await db.initialize();
    try {
      const orderId = parseEntityId<OrderId>('31000000-0000-4000-8000-000000000001');
      const origin = {
        ...outbox(
          '33000000-0000-4000-8000-000000000101',
          A,
          'ORDER_PLACED',
          '2026-10-10T08:00:00.000Z',
        ),
        aggregateType: 'ORDER' as const,
        aggregateId: orderId,
        aggregateRevision: 0,
      };
      const lifecycle = {
        ...outbox(
          '33000000-0000-4000-8000-000000000102',
          A,
          'ORDER_MARKED_DONE',
          '2026-10-10T08:05:00.000Z',
        ),
        aggregateType: 'ORDER' as const,
        aggregateId: orderId,
        aggregateRevision: 1,
      };
      await db.transaction(async (tx) => {
        await tx.outbox.append(origin);
        await tx.outbox.markDelivered(origin.id, instant('2026-10-10T08:00:01.000Z'));
        await tx.outbox.append(lifecycle);
        await tx.outbox.quarantine(
          lifecycle.id,
          instant('2026-10-10T08:05:01.000Z'),
          'Remote outbox endpoint rejected event with HTTP 400.',
        );
      });

      await expect(
        db.transaction((tx) => tx.outbox.recoverMissingOrderPlacement(orderId)),
      ).resolves.toBe('RECOVERED');
      await expect(
        db.transaction((tx) => tx.outbox.listPending(instant('2026-10-10T09:00:00.000Z'), 50, A)),
      ).resolves.toEqual([
        expect.objectContaining({
          id: origin.id,
          eventType: 'ORDER_PLACED',
          deliveredAt: null,
          lastError: null,
        }),
      ]);
    } finally {
      await db.close();
    }
  });

  it('exposes the quarantined event identity in delivery diagnostics without deleting it', async () => {
    const name = 'tux-outbox-quarantine-diagnostics-' + crypto.randomUUID();
    names.add(name);
    const db = new IndexedDbOperationsDatabase(name);
    await db.initialize();
    try {
      const event = {
        ...outbox(
          '33000000-0000-4000-8000-000000000001',
          A,
          'BUSINESS_DAY_STARTED',
          '2026-10-10T08:00:00.000Z',
        ),
        businessDayId: parseEntityId<BusinessDayId>('35000000-0000-4000-8000-000000000001'),
      };
      await db.transaction(async (tx) => {
        await tx.outbox.append(event);
        await tx.outbox.quarantine(
          event.id,
          instant('2026-10-10T08:00:01.000Z'),
          'Remote outbox endpoint rejected event with HTTP 400.',
        );
      });

      const status = await db.transaction((tx) => tx.outbox.getDeliveryStatus(A));
      expect(status.pendingCount).toBe(0);
      expect(status.quarantinedCount).toBe(1);
      expect(status.lastError).toContain('BUSINESS_DAY_STARTED');
      expect(status.lastError).toContain(event.id);
      expect(status.lastError).toContain(event.businessDayId);
      expect(
        await db.transaction((tx) =>
          tx.outbox.listPending(instant('2026-10-10T09:00:00.000Z'), 50, A),
        ),
      ).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('requeues only the quarantined start for the exact missing Business Day', async () => {
    const name = 'tux-outbox-missing-day-recovery-' + crypto.randomUUID();
    names.add(name);
    const db = new IndexedDbOperationsDatabase(name);
    await db.initialize();
    try {
      const missingDayId = parseEntityId<BusinessDayId>('35000000-0000-4000-8000-000000000001');
      const otherDayId = parseEntityId<BusinessDayId>('35000000-0000-4000-8000-000000000002');
      const missing = {
        ...outbox(
          '33000000-0000-4000-8000-000000000011',
          A,
          'BUSINESS_DAY_STARTED',
          '2026-10-10T08:00:00.000Z',
        ),
        businessDayId: missingDayId,
      };
      const other = {
        ...outbox(
          '33000000-0000-4000-8000-000000000012',
          A,
          'BUSINESS_DAY_STARTED',
          '2026-10-10T08:00:01.000Z',
        ),
        businessDayId: otherDayId,
      };
      await db.transaction(async (tx) => {
        await tx.outbox.append(missing);
        await tx.outbox.append(other);
        await tx.outbox.quarantine(
          missing.id,
          instant('2026-10-10T08:01:00.000Z'),
          'legacy HTTP 400',
        );
        await tx.outbox.quarantine(
          other.id,
          instant('2026-10-10T08:01:00.000Z'),
          'unrelated evidence',
        );
      });

      await expect(
        db.transaction((tx) => tx.outbox.recoverMissingBusinessDayStart(missingDayId)),
      ).resolves.toBe('RECOVERED');
      expect(
        (
          await db.transaction((tx) =>
            tx.outbox.listPending(instant('2026-10-10T09:00:00.000Z'), 50, A),
          )
        ).map((event) => event.id),
      ).toEqual([missing.id]);
      expect((await db.transaction((tx) => tx.outbox.getDeliveryStatus(A))).quarantinedCount).toBe(
        1,
      );
    } finally {
      await db.close();
    }
  });

  it('requeues a previously delivered start when the canonical Business Day was reset', async () => {
    const name = 'tux-outbox-reset-day-recovery-' + crypto.randomUUID();
    names.add(name);
    const db = new IndexedDbOperationsDatabase(name);
    await db.initialize();
    try {
      const resetDayId = parseEntityId<BusinessDayId>('35000000-0000-4000-8000-000000000003');
      const started = {
        ...outbox(
          '33000000-0000-4000-8000-000000000013',
          A,
          'BUSINESS_DAY_STARTED',
          '2026-10-10T08:00:00.000Z',
        ),
        businessDayId: resetDayId,
      };
      const dependent = {
        ...outbox(
          '33000000-0000-4000-8000-000000000014',
          A,
          'WORKER_SIGNED_IN',
          '2026-10-10T07:59:59.000Z',
        ),
      };
      await db.transaction(async (tx) => {
        await tx.outbox.append(started);
        await tx.outbox.append(dependent);
        await tx.outbox.markDelivered(started.id, instant('2026-10-10T08:01:00.000Z'));
      });

      await expect(
        db.transaction((tx) => tx.outbox.recoverMissingBusinessDayStart(resetDayId)),
      ).resolves.toBe('RECOVERED');
      expect(
        (
          await db.transaction((tx) =>
            tx.outbox.listPending(instant('2026-10-10T09:00:00.000Z'), 50, A),
          )
        ).map((event) => event.id),
      ).toEqual([started.id, dependent.id]);
      const pending = await db.transaction((tx) =>
        tx.outbox.listPending(instant('2026-10-10T09:00:00.000Z'), 50, A),
      );
      expect(pending[0]?.createdAt).toBe(started.createdAt);
    } finally {
      await db.close();
    }
  });

  it('moves reconstructed start ahead of a previously appended dependent but preserves timestamp', async () => {
    const name = 'tux-reconstructed-origin-' + crypto.randomUUID();
    names.add(name);
    const db = new IndexedDbOperationsDatabase(name);
    await db.initialize();
    const dayId = parseEntityId<BusinessDayId>('35000000-0000-4000-8000-000000000022');
    const day = {
      ...outbox(
        '33000000-0000-4000-8000-000000000022',
        A,
        'BUSINESS_DAY_STARTED',
        '2026-10-10T08:00:00.000Z',
      ),
      businessDayId: dayId,
    };
    const dependent = {
      ...outbox(
        '33000000-0000-4000-8000-000000000023',
        A,
        'WORKER_SIGNED_IN',
        '2026-10-10T07:59:59.000Z',
      ),
      businessDayId: dayId,
    };
    try {
      await db.transaction(async (tx) => {
        await tx.outbox.append(dependent);
        await tx.outbox.append(day);
        expect(await tx.outbox.recoverMissingBusinessDayStart(dayId)).toBe('RECOVERED');
      });
      const now = instant('2026-10-10T09:00:00.000Z');
      const pending = await db.transaction((tx) => tx.outbox.listPending(now, 50, A));
      expect(pending.map((event) => [event.id, event.createdAt])).toEqual([
        [day.id, day.createdAt],
        [dependent.id, dependent.createdAt],
      ]);
      await db.transaction((tx) =>
        tx.outbox.recordFailure(day.id, 1, instant('2026-10-10T09:00:02.000Z'), 'offline'),
      );
      expect(await db.transaction((tx) => tx.outbox.listPending(now, 50, A))).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('does not skip a delayed day start and deliver a dependent worker session', async () => {
    const name = 'tux-business-day-order-' + crypto.randomUUID();
    names.add(name);
    const db = new IndexedDbOperationsDatabase(name);
    await db.initialize();
    try {
      const day = outbox(
        '31000000-0000-4000-8000-000000000002',
        A,
        'BUSINESS_DAY_STARTED',
        '2026-10-10T08:00:00.000Z',
        '2026-10-10T08:05:00.000Z',
      );
      const worker = outbox(
        '31000000-0000-4000-8000-000000000001',
        A,
        'WORKER_SIGNED_IN',
        '2026-10-10T08:00:01.000Z',
      );
      const otherShop = outbox(
        '31000000-0000-4000-8000-000000000003',
        B,
        'BUSINESS_DAY_STARTED',
        '2026-10-10T08:00:02.000Z',
      );
      await db.transaction(async (tx) => {
        await tx.outbox.append(day);
        await tx.outbox.append(worker);
        await tx.outbox.append(otherShop);
      });
      expect(
        await db.transaction((tx) =>
          tx.outbox.listPending(instant('2026-10-10T08:00:03.000Z'), 50, A),
        ),
      ).toEqual([]);
      expect(
        (
          await db.transaction((tx) =>
            tx.outbox.listPending(instant('2026-10-10T08:00:03.000Z'), 50),
          )
        ).map((x) => x.id),
      ).toEqual([otherShop.id]);
      expect(
        (
          await db.transaction((tx) =>
            tx.outbox.listPending(instant('2026-10-10T08:05:00.000Z'), 50, A),
          )
        ).map((x) => x.id),
      ).toEqual([day.id, worker.id]);
    } finally {
      await db.close();
    }
  });

  it('keeps same-timestamp Order revisions in increasing revision order', async () => {
    const name = 'tux-order-revision-ties-' + crypto.randomUUID();
    names.add(name);
    const db = new IndexedDbOperationsDatabase(name);
    await db.initialize();
    try {
      const at = '2026-10-10T08:00:00.000Z';
      const placed = {
        ...outbox('34000000-0000-4000-8000-000000000002', A, 'ORDER_PLACED', at),
        aggregateType: 'ORDER' as const,
        aggregateId: 'order-a',
        aggregateRevision: 0,
      };
      const done = {
        ...outbox('34000000-0000-4000-8000-000000000001', A, 'ORDER_MARKED_DONE', at),
        aggregateType: 'ORDER' as const,
        aggregateId: 'order-a',
        aggregateRevision: 1,
      };
      await db.transaction(async (tx) => {
        await tx.outbox.append(placed);
        await tx.outbox.append(done);
      });
      expect(
        (await db.transaction((tx) => tx.outbox.listPending(instant(at), 50, A))).map((x) => x.id),
      ).toEqual([placed.id, done.id]);
    } finally {
      await db.close();
    }
  });

  it('preserves append order after a workstation clock correction and restart', async () => {
    const name = 'tux-clock-correction-' + crypto.randomUUID();
    names.add(name);
    const db = new IndexedDbOperationsDatabase(name);
    await db.initialize();
    const day = outbox(
      '32000000-0000-4000-8000-000000000022',
      A,
      'BUSINESS_DAY_STARTED',
      '2026-10-10T10:00:00.000Z',
    );
    const worker = outbox(
      '32000000-0000-4000-8000-000000000021',
      A,
      'WORKER_SIGNED_IN',
      '2026-10-10T08:00:00.000Z',
    );
    await db.transaction(async (tx) => {
      await tx.outbox.append(day);
      await tx.outbox.append(worker);
    });
    await db.close();
    const reopened = new IndexedDbOperationsDatabase(name);
    await reopened.initialize();
    try {
      const now = instant('2026-10-10T11:00:00.000Z');
      expect(
        (await reopened.transaction((tx) => tx.outbox.listPending(now, 50, A))).map((x) => x.id),
      ).toEqual([day.id, worker.id]);
      await reopened.transaction((tx) =>
        tx.outbox.recordFailure(day.id, 1, instant('2026-10-10T11:00:02.000Z'), 'offline'),
      );
      expect(await reopened.transaction((tx) => tx.outbox.listPending(now, 50, A))).toEqual([]);
    } finally {
      await reopened.close();
    }
  });

  it('orders same-timestamp day START before worker login regardless of UUID sort', async () => {
    const name = 'tux-business-day-ties-' + crypto.randomUUID();
    names.add(name);
    const db = new IndexedDbOperationsDatabase(name);
    await db.initialize();
    try {
      const t = '2026-10-10T08:00:00.000Z';
      const worker = outbox('32000000-0000-4000-8000-000000000001', A, 'WORKER_SIGNED_IN', t);
      const day = outbox('32000000-0000-4000-8000-000000000002', A, 'BUSINESS_DAY_STARTED', t);
      await db.transaction(async (tx) => {
        await tx.outbox.append(day);
        await tx.outbox.append(worker);
      });
      expect(
        (await db.transaction((tx) => tx.outbox.listPending(instant(t), 50, A))).map((x) => x.id),
      ).toEqual([day.id, worker.id]);
    } finally {
      await db.close();
    }
  });
});
