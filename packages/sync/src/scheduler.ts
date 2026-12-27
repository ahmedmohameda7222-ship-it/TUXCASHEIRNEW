import {
  isStickyOutboxConflict,
  type OutboxSyncService,
  type OutboxSyncSummary,
} from './outboxSync';
import type { OperationsDatabase } from '@tux/persistence';
import type { Instant, ShopId } from '@tux/domain';

export interface AutomaticOutboxSchedulerOptions {
  readonly intervalMs?: number;
  readonly readDueLocalWorkKey?: () => Promise<string | null>;
  readonly onStart?: () => void;
  readonly onResult?: (result: OutboxSyncSummary | Error) => void;
}

export class AutomaticOutboxScheduler {
  readonly #service: OutboxSyncService;
  readonly #intervalMs: number;
  readonly #onStart: (() => void) | undefined;
  readonly #onResult: ((result: OutboxSyncSummary | Error) => void) | undefined;
  #timer: ReturnType<typeof setInterval> | null = null;
  #localProbeTimer: ReturnType<typeof setInterval> | null = null;
  #probeRunning = false;
  #lastDueWorkKey: string | null = null;
  #generation = 0;
  readonly #readDueLocalWorkKey: AutomaticOutboxSchedulerOptions['readDueLocalWorkKey'];
  #active = false;
  #running = false;
  #rerunRequested = false;

  constructor(service: OutboxSyncService, options: AutomaticOutboxSchedulerOptions = {}) {
    const intervalMs = options.intervalMs ?? 15_000;
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000) {
      throw new RangeError('Automatic sync interval must be at least 1000 ms.');
    }
    this.#service = service;
    this.#intervalMs = intervalMs;
    this.#onStart = options.onStart;
    this.#onResult = options.onResult;
    this.#readDueLocalWorkKey = options.readDueLocalWorkKey;
  }

  start(): void {
    if (this.#active) return;
    this.#active = true;
    this.#generation++;
    this.#lastDueWorkKey = null;
    this.#timer = setInterval(() => this.trigger(), this.#intervalMs);
    if (this.#readDueLocalWorkKey)
      this.#localProbeTimer = setInterval(() => void this.#probe(), 1000);
    this.trigger();
  }

  stop(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    if (this.#localProbeTimer !== null) clearInterval(this.#localProbeTimer);
    this.#localProbeTimer = null;
    this.#generation++;
    this.#lastDueWorkKey = null;
    this.#active = false;
    this.#rerunRequested = false;
  }

  trigger(): void {
    if (!this.#active) return;
    if (this.#running) {
      this.#rerunRequested = true;
      return;
    }
    void this.#tick();
  }

  async #probe(): Promise<void> {
    if (!this.#active || this.#running || this.#probeRunning || !this.#readDueLocalWorkKey) return;
    const generation = this.#generation;
    this.#probeRunning = true;
    try {
      const key = await this.#readDueLocalWorkKey();
      if (!this.#active || generation !== this.#generation || this.#running) return;
      if (key === this.#lastDueWorkKey) return;
      this.#lastDueWorkKey = key;
      if (key !== null) this.trigger();
    } catch {
      /* local DB read failed; existing 15s fallback remains */
    } finally {
      this.#probeRunning = false;
    }
  }

  async #tick(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      this.#onStart?.();
      const result = await this.#service.syncOnce();
      this.#onResult?.(result);
    } catch (error) {
      this.#onResult?.(error instanceof Error ? error : new Error(String(error)));
    } finally {
      this.#running = false;
      if (this.#rerunRequested && this.#active) {
        this.#rerunRequested = false;
        void this.#tick();
      }
    }
  }
}

/** Cheap local durable queue read only: no HTTP, cursor refresh or auth token calls.
 * A change in eligible event IDs/retry revision wakes precisely one sync pass. */
export function readDueOutboxWorkKey(
  database: OperationsDatabase,
  now: Instant,
  shopId?: ShopId,
): Promise<string | null> {
  return database.transaction(async (tx) => {
    const pending = await tx.outbox.listPending(now, 50, shopId);
    if (pending.length === 0) return null;
    const status = await tx.outbox.getDeliveryStatus(shopId);
    if (
      isStickyOutboxConflict(status.lastError) ||
      pending.some((event) => isStickyOutboxConflict(event.lastError))
    )
      return null;
    return pending
      .map((event) => event.id + ':' + event.attemptCount + ':' + (event.nextAttemptAt ?? ''))
      .join('|');
  });
}
