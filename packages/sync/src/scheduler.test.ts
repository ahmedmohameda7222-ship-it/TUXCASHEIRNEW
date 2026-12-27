import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OperationsDatabase, OperationsTransaction } from '@tux/persistence';
import { instant } from '@tux/domain';
import type { OutboxSyncService, OutboxSyncSummary } from './outboxSync';
import {
  readDueOutboxWorkKey,
  AutomaticOutboxScheduler,
  type AutomaticOutboxSchedulerOptions,
} from './scheduler';

afterEach(() => {
  vi.useRealTimers();
});

describe('AutomaticOutboxScheduler', () => {
  it('does not wake sticky financial or original canonical day conflicts', async () => {
    const now = instant('2026-12-27T13:00:00Z');
    let message: string | null = null;
    const tx = {
      outbox: {
        listPending: async () => [
          { id: 'test', attemptCount: 1, nextAttemptAt: now, lastError: null },
        ],
        getDeliveryStatus: async () => ({ lastError: message }),
      },
    } as unknown as OperationsTransaction;
    const db: OperationsDatabase = { transaction: async (work) => work(tx) };
    expect(await readDueOutboxWorkKey(db, now)).toMatch(/test:1/);
    for (const hold of [
      'Canonical Business Day old remains OPEN.',
      'End Day financial snapshot changed on another device.',
      'End Day purchase totals changed on another device.',
    ]) {
      message = hold;
      expect(await readDueOutboxWorkKey(db, now)).toBeNull();
    }
  });
  it('ignores a delayed local probe after stop even if it reports new work', async () => {
    vi.useFakeTimers();
    const service = {
      syncOnce: vi.fn(async () => ({
        attempted: 0,
        delivered: 0,
        failed: 0,
        quarantined: 0,
        dependencyBlocked: 0,
        blockedUntil: null,
        lastError: null,
        pendingCount: 0,
        quarantinedCount: 0,
        nextRetryAt: null,
        lastSuccessfulDeliveryAt: null,
      })),
    } as unknown as OutboxSyncService;
    let resolveProbe!: (value: string | null) => void;
    const scheduler = new AutomaticOutboxScheduler(service, {
      readDueLocalWorkKey: () =>
        new Promise((resolve) => {
          resolveProbe = resolve;
        }),
    });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(1000);
    scheduler.stop();
    resolveProbe('new');
    await vi.advanceTimersByTimeAsync(20000);
    expect(service.syncOnce).toHaveBeenCalledTimes(1);
  });

  it('wakes once within one local probe for a newly due batch, never polls remote idle at 1s', async () => {
    vi.useFakeTimers();
    const result = {
      attempted: 0,
      delivered: 0,
      failed: 0,
      quarantined: 0,
      dependencyBlocked: 0,
      blockedUntil: null,
      lastError: null,
      pendingCount: 0,
      quarantinedCount: 0,
      nextRetryAt: null,
      lastSuccessfulDeliveryAt: null,
    };
    const service = { syncOnce: vi.fn(async () => result) } as unknown as OutboxSyncService;
    let key: string | null = null;
    const readKey = vi.fn(async () => key);
    const scheduler = new AutomaticOutboxScheduler(service, {
      intervalMs: 15000,
      readDueLocalWorkKey: readKey,
    });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(service.syncOnce).toHaveBeenCalledTimes(1);
    expect(readKey).toHaveBeenCalled();
    key = 'new-event:0';
    await vi.advanceTimersByTimeAsync(1000);
    expect(service.syncOnce).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(service.syncOnce).toHaveBeenCalledTimes(2);
    key = 'new-event:1';
    await vi.advanceTimersByTimeAsync(1000);
    expect(service.syncOnce).toHaveBeenCalledTimes(3);
    scheduler.stop();
    await vi.advanceTimersByTimeAsync(60000);
    expect(service.syncOnce).toHaveBeenCalledTimes(3);
  });

  it('reports the start of a real sync cycle before its result', async () => {
    vi.useFakeTimers();
    const events: string[] = [];
    let resolveSync!: (value: OutboxSyncSummary) => void;
    const service = {
      syncOnce: vi.fn(
        () =>
          new Promise<OutboxSyncSummary>((resolve) => {
            resolveSync = resolve;
          }),
      ),
    } as unknown as OutboxSyncService;
    const options = {
      intervalMs: 1_000,
      onStart: () => events.push('start'),
      onResult: () => events.push('result'),
    } as AutomaticOutboxSchedulerOptions & { readonly onStart: () => void };

    const scheduler = new AutomaticOutboxScheduler(service, options);

    scheduler.start();
    await vi.waitFor(() => expect(events).toEqual(['start']));

    resolveSync({
      attempted: 0,
      delivered: 0,
      failed: 0,
      quarantined: 0,
      dependencyBlocked: 0,
      blockedUntil: null,
      lastError: null,
      pendingCount: 0,
      quarantinedCount: 0,
      nextRetryAt: null,
      lastSuccessfulDeliveryAt: null,
    });
    await vi.waitFor(() => expect(events).toEqual(['start', 'result']));

    scheduler.stop();
  });

  it('coalesces a reconnect trigger behind an in-flight pass without overlapping deliveries', async () => {
    const resolvers: Array<(value: OutboxSyncSummary) => void> = [];
    const service = {
      syncOnce: vi.fn(
        () =>
          new Promise<OutboxSyncSummary>((resolve) => {
            resolvers.push(resolve);
          }),
      ),
    } as unknown as OutboxSyncService;
    const scheduler = new AutomaticOutboxScheduler(service, { intervalMs: 60_000 });

    scheduler.start();
    expect(service.syncOnce).toHaveBeenCalledTimes(1);
    scheduler.trigger();
    expect(service.syncOnce).toHaveBeenCalledTimes(1);

    resolvers[0]?.({
      attempted: 0,
      delivered: 0,
      failed: 0,
      quarantined: 0,
      dependencyBlocked: 0,
      blockedUntil: null,
      lastError: null,
      pendingCount: 0,
      quarantinedCount: 0,
      nextRetryAt: null,
      lastSuccessfulDeliveryAt: null,
    });
    await vi.waitFor(() => expect(service.syncOnce).toHaveBeenCalledTimes(2));

    scheduler.stop();
  });
});
