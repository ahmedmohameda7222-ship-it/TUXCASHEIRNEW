import { toOperationsSyncEnvelopeV1, type OutboxEvent } from '@tux/domain';
import { OutboxDeliveryError, type OutboxTransport } from './outboxSync';

export interface HttpOutboxConflict {
  readonly error: string;
  readonly canonicalStatus: string | null;
  readonly canonicalOperationalRevision: number | null;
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
            if (body['error'] === 'business_day_purchase_projection_stale') {
              throw new OutboxDeliveryError(
                'End Day purchase totals changed on another device. Business Day is closed locally but not accepted remotely. Preserve the outbox and ask an owner to reconcile the original day before continuing.',
                'PERMANENT',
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
          if (conflict.error === 'stale_operational_revision') {
            throw new OutboxDeliveryError(
              `Order ${event.aggregateId} was rejected at canonical status ${conflict.canonicalStatus ?? 'unknown'} revision ${conflict.canonicalOperationalRevision ?? 'unknown'}. Preserve the local event and ask an owner to reconcile the conflicting action.`,
              'PERMANENT',
              response.status,
            );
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
