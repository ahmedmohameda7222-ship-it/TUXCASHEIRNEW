import {
  instant,
  parseEntityId,
  toOperationsSyncEnvelopeV1,
  type OrderLifecycleSnapshot,
  type OrderStatus,
  type OutboxEvent,
  type WorkerId,
} from '@tux/domain';
import {
  BulkStockCapacityRejectedError,
  OutboxDeliveryError,
  OutboxOwnerReviewError,
  type OutboxTransport,
} from './outboxSync';
import type { OfflineConflictReview } from '@tux/persistence';

export interface HttpOutboxConflict {
  readonly error: string;
  readonly canonicalStatus: string | null;
  readonly canonicalOperationalRevision: number | null;
  readonly conflictId?: string;
}

export interface HttpOutboxTransportOptions {
  readonly endpoint: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly headerProvider?: () =>
    Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>;
  readonly beforeDeliver?: (event: OutboxEvent) => void | Promise<void>;
  readonly onConflict?: (event: OutboxEvent, conflict: HttpOutboxConflict) => void | Promise<void>;
  readonly onDependencyMissing?: (
    event: OutboxEvent,
    businessDayId: string,
  ) => void | Promise<void>;
  readonly onOrderDependencyMissing?: (event: OutboxEvent, orderId: string) => void | Promise<void>;
  readonly fetcher?: typeof fetch;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

function normalizeEndpoint(value: string): string {
  const endpoint = value.trim();
  if (endpoint.length === 0) throw new TypeError('Outbox sync endpoint is required.');
  const url = new URL(endpoint);
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !loopback) {
    throw new TypeError('Outbox sync endpoint must use HTTPS outside loopback development.');
  }
  return url.toString();
}

function normalizeTimeout(value: number | undefined): number {
  const timeout = value ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 120_000) {
    throw new RangeError('Outbox HTTP timeout must be between 1 and 120000 ms.');
  }
  return timeout;
}

function responseFailure(status: number): OutboxDeliveryError {
  const transient =
    status === 401 ||
    status === 403 ||
    status === 408 ||
    status === 423 ||
    status === 425 ||
    status === 429 ||
    status >= 500;
  return new OutboxDeliveryError(
    `Remote outbox endpoint rejected event with HTTP ${status}.`,
    transient ? 'TRANSIENT' : 'PERMANENT',
    status,
  );
}

export class HttpOutboxTransport implements OutboxTransport {
  readonly #endpoint: string;
  readonly #headers: Readonly<Record<string, string>>;
  readonly #headerProvider:
    | (() => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>> | null)
    | null;
  readonly #beforeDeliver: ((event: OutboxEvent) => void | Promise<void>) | null;
  readonly #onConflict:
    ((event: OutboxEvent, conflict: HttpOutboxConflict) => void | Promise<void>) | null;
  readonly #onDependencyMissing:
    ((event: OutboxEvent, businessDayId: string) => void | Promise<void>) | null;
  readonly #onOrderDependencyMissing:
    ((event: OutboxEvent, orderId: string) => void | Promise<void>) | null;
  readonly #fetcher: typeof fetch;
  readonly #timeoutMs: number;

  constructor(options: HttpOutboxTransportOptions) {
    this.#endpoint = normalizeEndpoint(options.endpoint);
    this.#headers = options.headers ?? {};
    this.#headerProvider = options.headerProvider ?? null;
    this.#beforeDeliver = options.beforeDeliver ?? null;
    this.#onConflict = options.onConflict ?? null;
    this.#onDependencyMissing = options.onDependencyMissing ?? null;
    this.#onOrderDependencyMissing = options.onOrderDependencyMissing ?? null;
    this.#fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    this.#timeoutMs = normalizeTimeout(options.timeoutMs);
  }

  async reportOfflineConflict(review: OfflineConflictReview) {
    const envelopes = review.events.map((event) => toOperationsSyncEnvelopeV1(event));
    const dynamicHeaders = (await this.#headerProvider?.()) ?? {};
    const response = await this.#fetcher(this.#endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.#headers, ...dynamicHeaders },
      body: JSON.stringify({
        action: 'REPORT_OFFLINE_CONFLICT_V1',
        conflictId: review.conflictId,
        events: envelopes,
      }),
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    if (!response.ok) throw new Error('Offline conflict evidence unavailable.');
    const body = (await response.json()) as Record<string, unknown>;
    if (
      body.ok !== true ||
      body.conflictId !== review.conflictId ||
      !Array.isArray(body.events) ||
      !['AWAITING_EVIDENCE', 'UNRESOLVED', 'RESOLVED'].includes(String(body.status))
    )
      throw new Error('Invalid offline conflict receipt.');
    const acceptedEventIds: OutboxEvent['id'][] = [];
    const canonicalMovementIds: Record<string, string[]> = {};
    const seen = new Set<string>();
    // Compare canonical hashes to original envelope bytes after stable JSON ordering.
    const stableJson = (value: unknown): string => {
      if (value === null || typeof value !== 'object') return JSON.stringify(value);
      if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
      const rec = value as Record<string, unknown>;
      return (
        '{' +
        Object.keys(rec)
          .sort()
          .map((key) => JSON.stringify(key) + ':' + stableJson(rec[key]))
          .join(',') +
        '}'
      );
    };
    for (const entry of body.events) {
      if (typeof entry !== 'object' || entry === null)
        throw new Error('Invalid offline conflict event receipt.');
      const ack = entry as Record<string, unknown>;
      const envelope = envelopes.find((candidate) => candidate.eventId === ack.eventId);
      if (envelope === undefined || typeof ack.accepted !== 'boolean')
        throw new Error('Unexpected offline conflict event identity.');
      const digest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(stableJson(envelope)),
      );
      const hash = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('');
      if (hash !== ack.payloadSha256) throw new Error('Offline conflict receipt hash mismatch.');
      if (ack.movementConflict === true)
        throw new Error('Canonical movement identity conflicts with the original immutable event.');
      if (seen.has(envelope.eventId)) throw new Error('Duplicate offline conflict event receipt.');
      seen.add(envelope.eventId);
      if (ack.canonicalMovementIds !== undefined) {
        if (
          !Array.isArray(ack.canonicalMovementIds) ||
          !ack.canonicalMovementIds.every((id) => typeof id === 'string')
        )
          throw new Error('Invalid canonical movement receipt.');
        canonicalMovementIds[envelope.eventId] = ack.canonicalMovementIds;
      }
      if (ack.accepted)
        acceptedEventIds.push(review.events.find((event) => event.id === envelope.eventId)!.id);
    }
    if (seen.size !== envelopes.length)
      throw new Error('Incomplete offline conflict event receipt.');
    const decision = typeof body.decision === 'string' ? body.decision : null;
    const ownerEmployeeId =
      typeof body.ownerEmployeeId === 'string' ? body.ownerEmployeeId : undefined;
    const resolvedAt = typeof body.resolvedAt === 'string' ? instant(body.resolvedAt) : undefined;
    let canonicalResolution: { status: OrderStatus; lifecycle: OrderLifecycleSnapshot } | undefined;
    if (body.status === 'RESOLVED' && decision === 'CONFIRM_CANONICAL') {
      const row = body.canonicalResolution as Record<string, unknown>;
      if (
        typeof row !== 'object' ||
        row === null ||
        !['ACTIVE', 'DONE', 'CANCELLED', 'RETURNED'].includes(String(row.status)) ||
        !Number.isSafeInteger(row.revision) ||
        Number(row.revision) < 0 ||
        !ownerEmployeeId ||
        !resolvedAt
      )
        throw new Error('Invalid Owner canonical projection.');
      const time = (value: unknown) =>
        value === null || value === undefined ? null : instant(String(value));
      const actor = (raw: unknown) => {
        if (raw === null || raw === undefined) return null;
        if (typeof raw !== 'object') throw new Error('Invalid canonical lifecycle actor.');
        const part = raw as Record<string, unknown>;
        const at = time(part.at);
        if (at === null || typeof part.workerName !== 'string' || typeof part.reason !== 'string')
          throw new Error('Invalid canonical lifecycle detail.');
        return {
          at,
          workerId: part.workerId === null ? null : parseEntityId<WorkerId>(String(part.workerId)),
          workerName: part.workerName,
          reason: part.reason,
          ...(typeof part.adminEmployeeId === 'string'
            ? { adminEmployeeId: part.adminEmployeeId }
            : {}),
          ...(typeof part.note === 'string' ? { note: part.note } : {}),
          ...(typeof part.foodPrepared === 'boolean' ? { foodPrepared: part.foodPrepared } : {}),
          ...(typeof part.stockRestored === 'boolean' ? { stockRestored: part.stockRestored } : {}),
        };
      };
      const cancellation = actor(row.cancellation);
      const returned = actor(row.returned);
      if (
        cancellation !== null &&
        (cancellation.foodPrepared === undefined || cancellation.stockRestored === undefined)
      )
        throw new Error('Invalid canonical cancellation facts.');
      const lifecycle: OrderLifecycleSnapshot = {
        revision: Number(row.revision),
        doneAt: time(row.doneAt),
        dispatchedAt: time(row.dispatchedAt),
        readyForPickupAt: time(row.readyForPickupAt),
        cancellation:
          cancellation === null
            ? null
            : {
                ...cancellation,
                foodPrepared: cancellation.foodPrepared!,
                stockRestored: cancellation.stockRestored!,
              },
        returned,
      };
      if (
        (row.status === 'CANCELLED') !== (lifecycle.cancellation !== null) ||
        (row.status === 'RETURNED') !== (lifecycle.returned !== null) ||
        (row.status === 'DONE' && lifecycle.doneAt === null)
      )
        throw new Error('Inconsistent canonical lifecycle.');
      canonicalResolution = { status: row.status as OrderStatus, lifecycle };
    }
    return {
      resolved: body.status === 'RESOLVED',
      acceptedEventIds,
      decision,
      canonicalMovementIds,
      ...(ownerEmployeeId ? { ownerEmployeeId } : {}),
      ...(resolvedAt ? { resolvedAt } : {}),
      ...(canonicalResolution ? { canonicalResolution } : {}),
    };
  }

  async deliver(event: OutboxEvent): Promise<void> {
    let envelope;
    try {
      envelope = toOperationsSyncEnvelopeV1(event);
    } catch (cause) {
      throw new OutboxDeliveryError(
        'Local outbox event does not satisfy the supported Operations sync contract.',
        'PERMANENT',
        null,
        { cause },
      );
    }

    try {
      await this.#beforeDeliver?.(event);
    } catch (cause) {
      throw new OutboxDeliveryError(
        'Canonical order lifecycle preflight is temporarily unavailable.',
        'TRANSIENT',
        null,
        { cause },
      );
    }

    let dynamicHeaders: Readonly<Record<string, string>>;
    try {
      dynamicHeaders = (await this.#headerProvider?.()) ?? {};
    } catch (cause) {
      throw new OutboxDeliveryError(
        'Remote outbox authentication is temporarily unavailable.',
        'TRANSIENT',
        null,
        { cause },
      );
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.#timeoutMs);
    try {
      const response = await this.#fetcher(this.#endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-tux-event-id': event.id,
          'x-tux-idempotency-key': event.idempotencyKey,
          ...this.#headers,
          ...dynamicHeaders,
        },
        body: JSON.stringify(envelope),
        signal: controller.signal,
      });
      if (!response.ok) {
        if (response.status === 423 || response.status === 425) {
          let diagnostic =
            'Business Day synchronization is waiting for its canonical prerequisite.';
          try {
            const body = (await response.json()) as Record<string, unknown>;
            if (body['error'] === 'business_day_open_conflict') {
              const dayId =
                typeof body['canonicalDayId'] === 'string' ? body['canonicalDayId'] : 'unknown';
              diagnostic =
                'Canonical Business Day ' +
                dayId +
                ' remains OPEN. Reconnect the original browser and synchronize its End Day before starting another day. Do not clear local events.';
            } else if (body['error'] === 'business_day_dependency_not_ready') {
              const dayId =
                typeof body['missingDayId'] === 'string' ? body['missingDayId'] : 'unknown';
              diagnostic =
                'Business Day ' +
                dayId +
                ' has not materialized. Retry after the original Business Day start event is synchronized; preserve the outbox.';
              if (dayId !== 'unknown') {
                try {
                  await this.#onDependencyMissing?.(event, dayId);
                } catch {
                  // Preserve the transient response; a later retry can recover the origin.
                }
              }
            } else if (body['error'] === 'order_dependency_not_ready') {
              const orderId =
                typeof body['missingOrderId'] === 'string' ? body['missingOrderId'] : 'unknown';
              diagnostic =
                'Order ' +
                orderId +
                ' has not materialized. Replay the original order placement before retrying this lifecycle event.';
              if (orderId !== 'unknown') {
                try {
                  await this.#onOrderDependencyMissing?.(event, orderId);
                } catch {
                  // Preserve the transient response; a later retry can recover the origin.
                }
              }
            }
          } catch {
            // Preserve typed status even when the remote diagnostic is malformed.
          }
          throw new OutboxDeliveryError(diagnostic, 'TRANSIENT', response.status);
        }
        if (response.status === 409) {
          let conflict: HttpOutboxConflict = {
            error: 'sync_conflict',
            canonicalStatus: null,
            canonicalOperationalRevision: null,
          };
          try {
            const body = (await response.json()) as Record<string, unknown>;
            if (body['error'] === 'canonical_end_day_financial_mismatch') {
              throw new OutboxDeliveryError(
                'End Day financial snapshot changed on another device. Business Day is closed locally but not accepted remotely. Preserve the outbox and ask an owner to reconcile the original day before continuing.',
                'TRANSIENT',
                response.status,
              );
            }
            if (body['error'] === 'business_day_purchase_projection_stale') {
              throw new OutboxDeliveryError(
                'End Day purchase totals changed on another device. Business Day is closed locally but not accepted remotely. Preserve the outbox and ask an owner to reconcile the original day before continuing.',
                'TRANSIENT',
                response.status,
              );
            }
            if (body['error'] === 'business_day_recovery_required') {
              throw new OutboxDeliveryError(
                'Activity was saved locally but rejected because its original Business Day requires End Day recovery. Preserve the outbox and ask an owner to reconcile the original day and verify the device clock.',
                'PERMANENT',
                response.status,
              );
            }
            if (body['error'] === 'business_day_identity_conflict') {
              throw new OutboxDeliveryError(
                'Canonical Business Day identity is incompatible with this event. Preserve the local queue and inspect the original day and shop before an explicit, audited recovery.',
                'PERMANENT',
                response.status,
              );
            }
            conflict = {
              error: typeof body['error'] === 'string' ? body['error'] : 'sync_conflict',
              ...(body['conflictId'] === event.id ? { conflictId: event.id } : {}),
              canonicalStatus:
                typeof body['canonicalStatus'] === 'string' ? body['canonicalStatus'] : null,
              canonicalOperationalRevision:
                typeof body['canonicalOperationalRevision'] === 'number' &&
                Number.isSafeInteger(body['canonicalOperationalRevision'])
                  ? body['canonicalOperationalRevision']
                  : null,
            };
          } catch (cause) {
            if (cause instanceof OutboxDeliveryError) throw cause;
            // A malformed conflict response is still a rejected mutation.
          }
          try {
            await this.#onConflict?.(event, conflict);
          } catch {
            // Do not retry a stale mutation forever; periodic convergence remains active.
          }
          if (
            conflict.error === 'stale_operational_revision' ||
            conflict.error === 'pickup_readiness_conflict'
          ) {
            const message = `Order ${event.aggregateId} was rejected at canonical status ${conflict.canonicalStatus ?? 'unknown'} revision ${conflict.canonicalOperationalRevision ?? 'unknown'}. Preserve the local event and ask an owner to reconcile the conflicting action.`;
            if (conflict.conflictId === event.id)
              throw new OutboxOwnerReviewError(message, 409, 'LIFECYCLE_CONFLICT');
            throw new OutboxDeliveryError(message, 'PERMANENT', response.status);
          }
        }
        if (response.status === 422) {
          try {
            const body = (await response.json()) as Record<string, unknown>;
            if (
              body.error === 'bulk_stock_insufficient' &&
              body.eventId === event.id &&
              event.eventType === 'INVENTORY_MOVEMENT_RECORDED'
            ) {
              throw new BulkStockCapacityRejectedError();
            }
            if (body.error === 'inventory_reservation_rejected' && body.conflictId === event.id) {
              throw new OutboxOwnerReviewError(
                'Canonical inventory reservation rejected.',
                422,
                'STOCK_SHORTAGE',
              );
            }
          } catch (cause) {
            if (
              cause instanceof OutboxOwnerReviewError ||
              cause instanceof BulkStockCapacityRejectedError
            )
              throw cause;
          }
        }
        throw responseFailure(response.status);
      }

      let receipt: unknown;
      try {
        receipt = await response.json();
      } catch {
        throw new OutboxDeliveryError(
          'Remote outbox endpoint did not provide a verified delivery receipt.',
          'TRANSIENT',
          response.status,
        );
      }
      const status =
        typeof receipt === 'object' && receipt !== null && 'status' in receipt
          ? (receipt as { readonly status?: unknown }).status
          : null;
      if (status !== 'APPLIED' && status !== 'REPLAY') {
        throw new OutboxDeliveryError(
          'Remote outbox endpoint did not provide a verified delivery receipt.',
          'TRANSIENT',
          response.status,
        );
      }
    } catch (cause) {
      if (cause instanceof OutboxDeliveryError) throw cause;
      if (controller.signal.aborted) {
        throw new OutboxDeliveryError(
          `Remote outbox delivery timed out after ${this.#timeoutMs} ms.`,
          'TRANSIENT',
          null,
          { cause },
        );
      }
      throw new OutboxDeliveryError('Remote outbox network delivery failed.', 'TRANSIENT', null, {
        cause,
      });
    } finally {
      clearTimeout(timeout);
    }
  }
}
