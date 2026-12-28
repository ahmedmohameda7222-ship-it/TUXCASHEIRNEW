import {
  cancelActiveOrder,
  parseEntityId,
  stockQuantityMicros,
  toOperationsSyncEnvelopeV1,
  type OrderLifecycleSnapshot,
  type OrderStatus,
  type AuditEventId,
  type EntityId,
  type Instant,
  type InventoryMovement,
  type InventoryMovementId,
  type OrderId,
  type OutboxEvent,
  type ShopId,
} from '@tux/domain';
import {
  OUTBOX_MAX_RETRY_DELAY_MS,
  type OperationsDatabase,
  type OperationsTransaction,
  type OfflineConflictReview,
} from '@tux/persistence';

export const isStickyOutboxConflict = (message: string | null | undefined) =>
  Boolean(
    message &&
    ((message.startsWith('Canonical Business Day ') && message.includes(' remains OPEN.')) ||
      message.startsWith('End Day financial snapshot changed') ||
      message.startsWith('End Day purchase totals changed') ||
      message.startsWith('Local outbox recovery evidence conflict.')),
  );

export type OutboxFailureKind = 'TRANSIENT' | 'PERMANENT';

export class OutboxDeliveryError extends Error {
  readonly kind: OutboxFailureKind;
  readonly status: number | null;

  constructor(
    message: string,
    kind: OutboxFailureKind,
    status: number | null = null,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'OutboxDeliveryError';
    this.kind = kind;
    this.status = status;
  }
}

export class BulkStockCapacityRejectedError extends OutboxDeliveryError {
  constructor() {
    super(
      'Bulk Stock rejected: available stock changed. The local movement was excluded; check the current count before recording it again.',
      'PERMANENT',
      422,
    );
  }
}
export class OutboxOwnerReviewError extends OutboxDeliveryError {
  constructor(
    message: string,
    status: number,
    readonly reviewKind: 'STOCK_SHORTAGE' | 'LIFECYCLE_CONFLICT',
  ) {
    super(message, 'PERMANENT', status);
  }
}
export interface OutboxTransport {
  deliver(event: OutboxEvent): Promise<void>;
  reportOfflineConflict?(review: OfflineConflictReview): Promise<{
    readonly resolved: boolean;
    readonly acceptedEventIds: readonly OutboxEvent['id'][];
    readonly decision: string | null;
    readonly resolvedAt?: Instant;
    readonly ownerEmployeeId?: string;
    readonly canonicalResolution?: {
      readonly status: OrderStatus;
      readonly lifecycle: OrderLifecycleSnapshot;
    };
    readonly canonicalMovementIds?: Readonly<Record<string, readonly string[]>>;
  }>;
}

export interface OutboxSyncRuntime {
  now(): Instant;
}

export interface OutboxSyncSummary {
  readonly attempted: number;
  readonly delivered: number;
  readonly failed: number;
  readonly quarantined: number;
  readonly dependencyBlocked: number;
  readonly blockedUntil: Instant | null;
  readonly lastError: string | null;
  readonly pendingCount: number;
  readonly quarantinedCount: number;
  readonly nextRetryAt: Instant | null;
  readonly lastSuccessfulDeliveryAt: Instant | null;
}

const DEFAULT_BATCH_SIZE = 50;
const BASE_RETRY_MS = 2_000;

export function outboxRetryDelayMs(attemptCount: number): number {
  if (!Number.isSafeInteger(attemptCount) || attemptCount <= 0) {
    throw new RangeError('Outbox retry attempt count must be a positive safe integer.');
  }
  const exponent = Math.min(attemptCount - 1, 30);
  return Math.min(BASE_RETRY_MS * 2 ** exponent, OUTBOX_MAX_RETRY_DELAY_MS);
}

export function nextOutboxRetryAt(now: Instant, attemptCount: number): Instant {
  const timestamp = Date.parse(now);
  if (!Number.isFinite(timestamp)) throw new RangeError('Outbox retry time must be valid.');
  return new Date(timestamp + outboxRetryDelayMs(attemptCount)).toISOString() as Instant;
}

function normalizedError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.trim().slice(0, 1_000) || 'Remote outbox delivery failed.';
}

function failureKind(error: unknown): OutboxFailureKind {
  return error instanceof OutboxDeliveryError ? error.kind : 'TRANSIENT';
}

function newEntityId<Id extends EntityId>(): Id {
  return parseEntityId<Id>(globalThis.crypto.randomUUID());
}

function isCanonicalReservationRejection(error: unknown): boolean {
  return error instanceof OutboxDeliveryError && error.kind === 'PERMANENT' && error.status === 422;
}

async function reconcileRejectedOrderPlacement(
  transaction: OperationsTransaction,
  event: OutboxEvent,
  failedAt: Instant,
): Promise<string | null> {
  if (event.aggregateType !== 'ORDER' || event.eventType !== 'ORDER_PLACED') return null;

  let orderId: OrderId;
  try {
    orderId = parseEntityId<OrderId>(event.aggregateId);
  } catch {
    return null;
  }

  const order = await transaction.orders.getById(orderId);
  if (order === null) return null;

  const dispatched = order.status === 'ACTIVE' && order.lifecycle?.dispatchedAt != null;
  const readyForPickup = order.status === 'ACTIVE' && order.lifecycle?.readyForPickupAt != null;
  const fulfilledTerminal =
    readyForPickup ||
    dispatched ||
    order.status === 'DONE' ||
    order.status === 'RETURNED' ||
    (order.status === 'CANCELLED' && order.lifecycle?.cancellation?.foodPrepared === true);

  if (fulfilledTerminal) {
    const detail = `Order ${order.displayOrderNo} is already ${dispatched ? 'Out for delivery' : readyForPickup ? 'Ready for pickup' : order.status} locally after canonical inventory rejection; manual reconciliation required.`;
    await transaction.audit.append({
      id: newEntityId<AuditEventId>(),
      shopId: order.shopId,
      businessDayId: order.businessDayId,
      aggregateType: 'ORDER',
      aggregateId: order.id,
      eventType: 'ORDER_SYNC_CONFLICT',
      workerId: order.operatorWorkerId,
      createdAt: failedAt,
      details: {
        syncConflict: 'inventory_reservation_rejected_after_fulfillment',
        localStatus: order.status,
        ...(readyForPickup ? { readyForPickupAt: order.lifecycle?.readyForPickupAt ?? null } : {}),
        ...(dispatched ? { dispatchedAt: order.lifecycle?.dispatchedAt ?? null } : {}),
        manualReconciliationRequired: true,
        rejectedOutboxEventId: event.id,
      },
    });
    return detail;
  }

  if (order.status !== 'ACTIVE') return null;

  const existingMovements = await transaction.inventory.listMovementsForOrder(order.id);
  const compensatedMovementIds = new Set(
    existingMovements
      .map((movement) => movement.compensatesMovementId)
      .filter((movementId): movementId is InventoryMovementId => movementId !== null),
  );
  const reservationByItem = new Map<InventoryMovement['itemId'], number>();
  for (const movement of existingMovements) {
    const reservedDelta = movement.reservedDeltaMicros ?? 0;
    if (reservedDelta === 0) continue;
    reservationByItem.set(
      movement.itemId,
      (reservationByItem.get(movement.itemId) ?? 0) + reservedDelta,
    );
  }

  for (const [itemId, reservedMicros] of reservationByItem) {
    if (reservedMicros <= 0) continue;
    await transaction.inventory.appendMovement({
      id: newEntityId<InventoryMovementId>(),
      shopId: order.shopId,
      businessDayId: order.businessDayId,
      itemId,
      movementType: 'ORDER_RESERVATION_RELEASE',
      quantityDeltaMicros: stockQuantityMicros(0),
      reservedDeltaMicros: stockQuantityMicros(-reservedMicros),
      idempotencyKey: `sync-rejected-reservation-release:${event.id}:${itemId}`,
      workerId: order.operatorWorkerId,
      orderId: order.id,
      createdAt: failedAt,
      compensatesMovementId: null,
    });
  }

  for (const movement of existingMovements) {
    if (
      movement.movementType !== 'ORDER_CONSUMPTION' ||
      (movement.reservedDeltaMicros ?? 0) !== 0 ||
      movement.quantityDeltaMicros >= 0 ||
      compensatedMovementIds.has(movement.id)
    ) {
      continue;
    }
    await transaction.inventory.appendMovement({
      id: newEntityId<InventoryMovementId>(),
      shopId: order.shopId,
      businessDayId: order.businessDayId,
      itemId: movement.itemId,
      movementType: 'CANCEL_RESTOCK',
      quantityDeltaMicros: stockQuantityMicros(-movement.quantityDeltaMicros),
      reservedDeltaMicros: stockQuantityMicros(0),
      idempotencyKey: `sync-rejected-legacy-restock:${event.id}:${movement.id}`,
      workerId: order.operatorWorkerId,
      orderId: order.id,
      createdAt: failedAt,
      compensatesMovementId: movement.id,
    });
  }

  const cancelled = cancelActiveOrder(order, {
    at: failedAt,
    workerId: order.operatorWorkerId,
    workerName: order.operatorName,
    foodPrepared: false,
    reason: 'Inventory reservation rejected by canonical stock authority.',
  });
  await transaction.orders.updateOperationalState(cancelled);
  await transaction.audit.append({
    id: newEntityId<AuditEventId>(),
    shopId: order.shopId,
    businessDayId: order.businessDayId,
    aggregateType: 'ORDER',
    aggregateId: order.id,
    eventType: 'ORDER_CANCELLED',
    workerId: order.operatorWorkerId,
    createdAt: failedAt,
    details: {
      reason: 'Inventory reservation rejected by canonical stock authority.',
      stockRestored: true,
      syncConflict: 'inventory_reservation_rejected',
      rejectedOutboxEventId: event.id,
    },
  });
  return null;
}

export class OutboxSyncService {
  readonly #database: OperationsDatabase;
  readonly #transport: OutboxTransport;
  readonly #runtime: OutboxSyncRuntime;
  readonly #shopId: ShopId | undefined;
  #tail: Promise<void> = Promise.resolve();

  constructor(
    database: OperationsDatabase,
    transport: OutboxTransport,
    runtime: OutboxSyncRuntime,
    shopId?: ShopId,
  ) {
    this.#database = database;
    this.#transport = transport;
    this.#runtime = runtime;
    this.#shopId = shopId;
  }

  async syncOnce(limit = DEFAULT_BATCH_SIZE): Promise<OutboxSyncSummary> {
    if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 500) {
      throw new RangeError('Outbox sync batch size must be between 1 and 500.');
    }
    return this.#exclusive(async () => {
      const result = await this.#syncUnlocked(limit);
      if (this.#transport.reportOfflineConflict === undefined) return result;
      let changed = false;
      const reviews = await this.#database.transaction(
        (tx) => tx.outbox.listOfflineConflictReviews?.(this.#shopId) ?? Promise.resolve([]),
      );
      for (const review of reviews) {
        try {
          const receipt = await this.#transport.reportOfflineConflict(review);
          // A server-confirmed immutable sale receipt is real delivery. A canonical
          // Owner decision without these receipts is not delivery; preserve evidence.
          if (!receipt.resolved) continue;
          if (receipt.decision?.startsWith('CONFIRM_LOCAL_SALE')) {
            if (!review.events.every((event) => receipt.acceptedEventIds.includes(event.id)))
              continue;
            await this.#database.transaction(async (tx) => {
              for (const event of review.events) {
                if (event.deliveredAt === null)
                  await tx.outbox.markDelivered(event.id, this.#runtime.now());
              }
              const origin = review.events.find((event) => event.id === review.conflictId);
              if (origin) {
                const order = await tx.orders.getById(parseEntityId<OrderId>(origin.aggregateId));
                if (order)
                  await tx.audit.append({
                    id: newEntityId<AuditEventId>(),
                    shopId: order.shopId,
                    businessDayId: order.businessDayId,
                    aggregateType: 'ORDER',
                    aggregateId: order.id,
                    eventType: 'ORDER_SYNC_CONFLICT',
                    workerId: order.operatorWorkerId,
                    createdAt: this.#runtime.now(),
                    details: {
                      syncConflict: 'owner_review_sale_accepted',
                      conflictId: review.conflictId,
                      decision: receipt.decision!,
                      ownerEmployeeId: receipt.ownerEmployeeId ?? null,
                    },
                  });
              }
            });
            changed = true;
          } else if (
            receipt.decision === 'CONFIRM_CANONICAL' &&
            receipt.canonicalResolution &&
            receipt.ownerEmployeeId &&
            receipt.resolvedAt &&
            receipt.canonicalMovementIds
          ) {
            const projection = receipt.canonicalResolution;
            const resolvedAt = receipt.resolvedAt;
            const movementReceipts = receipt.canonicalMovementIds;
            await this.#database.transaction(async (tx) => {
              if (!tx.outbox.markOwnerReviewResolved)
                throw new Error('Owner resolution storage unavailable.');
              const origin = review.events.find((event) => event.id === review.conflictId);
              if (!origin) throw new Error('Owner resolution origin missing.');
              const order = await tx.orders.getById(parseEntityId<OrderId>(origin.aggregateId));
              if (!order || order.shopId !== origin.shopId)
                throw new Error('Owner resolution order missing.');
              const localMovements = await tx.inventory.listMovementsForOrder(order.id);
              const reversed = new Set<InventoryMovement['itemId']>();
              const reversedIds: InventoryMovementId[] = [];
              for (const event of review.events) {
                if (receipt.acceptedEventIds.includes(event.id)) {
                  if (event.deliveredAt === null)
                    await tx.outbox.markDelivered(event.id, this.#runtime.now());
                  continue;
                }
                const payload = toOperationsSyncEnvelopeV1(event).payload;
                if ('deliveryFailedExpense' in payload && payload.deliveryFailedExpense !== null)
                  throw new Error('Owner expense reconciliation still required.');
                if ('inventoryMovements' in payload)
                  for (const original of payload.inventoryMovements) {
                    if ((movementReceipts[event.id] ?? []).includes(original.id)) continue;
                    const found = localMovements.find((m) => m.id === original.id);
                    if (
                      !found ||
                      found.shopId !== order.shopId ||
                      found.orderId !== order.id ||
                      found.itemId !== original.itemId ||
                      found.movementType !== original.movementType ||
                      found.businessDayId !== original.businessDayId ||
                      found.compensatesMovementId !== original.compensatesMovementId ||
                      found.workerId !== original.workerId ||
                      found.idempotencyKey !== original.idempotencyKey ||
                      Date.parse(found.createdAt) !== Date.parse(original.createdAt) ||
                      found.quantityDeltaMicros !== original.quantityDeltaMicros ||
                      (found.reservedDeltaMicros ?? 0) !== (original.reservedDeltaMicros ?? 0)
                    )
                      throw new Error(
                        'Local inventory evidence differs; owner review remains pending.',
                      );
                    await tx.inventory.appendMovement({
                      id: newEntityId<InventoryMovementId>(),
                      shopId: order.shopId,
                      businessDayId: order.businessDayId,
                      itemId: found.itemId,
                      movementType: 'ADMIN_ADJUSTMENT',
                      quantityDeltaMicros: stockQuantityMicros(-found.quantityDeltaMicros),
                      reservedDeltaMicros: stockQuantityMicros(-(found.reservedDeltaMicros ?? 0)),
                      idempotencyKey: `owner-review-local-compensation:${review.conflictId}:${found.id}`,
                      workerId: null,
                      orderId: order.id,
                      createdAt: resolvedAt,
                      compensatesMovementId: found.id,
                    });
                    reversed.add(found.itemId);
                    reversedIds.push(found.id);
                  }
                if (event.deliveredAt === null)
                  await tx.outbox.markOwnerReviewResolved(event.id, resolvedAt);
              }
              // Retain original actions; override only the explicitly reviewed local
              // projection, not canonical history or immutable reconciliation.
              for (const item of reversed)
                if ((await tx.inventory.getBalance(item)).availableMicros < 0)
                  throw new Error('Awaiting canonical inventory convergence.');
              await tx.orders.updateOperationalState({
                ...order,
                status: projection.status,
                lifecycle: { ...projection.lifecycle, ownerReviewGeneration: review.conflictId },
              });
              await tx.audit.append({
                id: newEntityId<AuditEventId>(),
                shopId: order.shopId,
                businessDayId: order.businessDayId,
                aggregateType: 'ORDER',
                aggregateId: order.id,
                eventType: 'ORDER_SYNC_CONFLICT',
                workerId: order.operatorWorkerId,
                createdAt: resolvedAt,
                details: {
                  syncConflict: 'owner_review_canonical_confirmed',
                  conflictId: review.conflictId,
                  ownerEmployeeId: receipt.ownerEmployeeId!,
                  previousLocalStatus: order.status,
                  previousLocalRevision: order.lifecycle?.revision ?? 0,
                  canonicalStatus: projection.status,
                  canonicalRevision: projection.lifecycle.revision,
                  rejectedMovementIds: reversedIds,
                },
              });
            });
            changed = true;
          }
        } catch {
          // A lost evidence request or reply remains retryable on next scheduler run.
        }
      }
      if (!changed) return result;
      const status = await this.#database.transaction((tx) =>
        tx.outbox.getDeliveryStatus(this.#shopId),
      );
      return {
        ...result,
        quarantined: status.quarantinedCount === 0 ? 0 : result.quarantined,
        pendingCount: status.pendingCount,
        quarantinedCount: status.quarantinedCount,
        lastError: status.lastError,
        nextRetryAt: status.nextAttemptAt,
        lastSuccessfulDeliveryAt: status.lastSuccessfulDeliveryAt,
      };
    });
  }

  async #syncUnlocked(limit: number): Promise<OutboxSyncSummary> {
    const now = this.#runtime.now();
    const preflight = await this.#database.transaction(async (transaction) => {
      const status = await transaction.outbox.getDeliveryStatus(this.#shopId);
      const pending = await transaction.outbox.listPending(now, limit, this.#shopId);
      return { status, pending };
    });
    const { pending, status } = preflight;
    // Once authority has rejected a conflicting day START, its original timestamp
    // must not replay automatically after the other day closes. Leave all events
    // pending for explicit recovery; ordinary network errors still retry normally.
    const conflict = isStickyOutboxConflict(status.lastError)
      ? status.lastError
      : pending.find((e) => isStickyOutboxConflict(e.lastError))?.lastError;
    if (conflict)
      return {
        attempted: 0,
        delivered: 0,
        failed: 1,
        quarantined: 0,
        dependencyBlocked: 0,
        blockedUntil: null,
        lastError: conflict,
        pendingCount: status.pendingCount,
        quarantinedCount: status.quarantinedCount,
        nextRetryAt: null,
        lastSuccessfulDeliveryAt: status.lastSuccessfulDeliveryAt,
      };
    let delivered = 0;
    let quarantined = 0;
    let dependencyBlocked = 0;
    let attempted = 0;
    let lastPermanentError: string | null = null;
    const blockedAggregateRevisions = new Map<string, number>();
    const rejectedBulkDependents = new Set<OutboxEvent['id']>();

    for (const event of pending) {
      if (rejectedBulkDependents.has(event.id)) continue;
      const aggregateKey = `${event.shopId}:${event.aggregateType}:${event.aggregateId}`;
      const blockedAfterRevision = blockedAggregateRevisions.get(aggregateKey);
      if (
        blockedAfterRevision !== undefined &&
        event.aggregateRevision !== null &&
        event.aggregateRevision > blockedAfterRevision
      ) {
        continue;
      }
      attempted += 1;
      try {
        // Network I/O deliberately happens outside every local transaction and outside the
        // application business-command coordinator. Local POS commands remain independent.
        await this.#transport.deliver(event);
        const deliveredAt = this.#runtime.now();
        await this.#database.transaction((transaction) =>
          transaction.outbox.markDelivered(event.id, deliveredAt),
        );
        delivered += 1;
      } catch (error) {
        const lastError = normalizedError(error);
        const failedAt = this.#runtime.now();
        if (failureKind(error) === 'PERMANENT') {
          let permanentError = lastError;
          dependencyBlocked += await this.#database.transaction(async (transaction) => {
            if (error instanceof BulkStockCapacityRejectedError) {
              const payload = toOperationsSyncEnvelopeV1(event).payload;
              if (
                payload.eventType !== 'INVENTORY_MOVEMENT_RECORDED' ||
                !['BULK_UNIT_FINISHED', 'UNDO_BULK_STOCK_RECEIVED'].includes(
                  payload.movement.movementType,
                )
              )
                throw new Error('Unexpected canonical Bulk Stock rejection.');
              const dependents = await transaction.inventory.rejectLocalBulkMovement(
                payload.movement,
                failedAt,
              );
              let blocked = 0;
              for (const dependent of dependents) {
                const pendingUndo = await transaction.outbox.getPendingByIdempotencyKey(
                  event.shopId,
                  `inventory-movement:${dependent.id}`,
                );
                if (pendingUndo === null) continue;
                await transaction.outbox.quarantine(
                  pendingUndo.id,
                  failedAt,
                  `DEPENDENCY_BLOCKED_BY:${event.id}:${lastError}`,
                );
                rejectedBulkDependents.add(pendingUndo.id);
                blocked += 1;
              }
              await transaction.outbox.quarantine(event.id, failedAt, permanentError);
              return blocked;
            } else if (isCanonicalReservationRejection(error)) {
              const fulfilled = await reconcileRejectedOrderPlacement(transaction, event, failedAt);
              permanentError = fulfilled ?? lastError;
              if (
                fulfilled !== null &&
                error instanceof OutboxOwnerReviewError &&
                error.reviewKind === 'STOCK_SHORTAGE'
              ) {
                permanentError = 'OWNER_REVIEW:STOCK_SHORTAGE ' + fulfilled;
              }
            } else if (
              error instanceof OutboxOwnerReviewError &&
              error.reviewKind === 'LIFECYCLE_CONFLICT'
            ) {
              permanentError = 'OWNER_REVIEW:LIFECYCLE_CONFLICT ' + lastError;
            }
            await transaction.outbox.quarantine(event.id, failedAt, permanentError);
            return transaction.outbox.quarantineDependents(event, failedAt, permanentError);
          });
          if (event.aggregateRevision !== null) {
            blockedAggregateRevisions.set(aggregateKey, event.aggregateRevision);
          }
          quarantined += 1;
          lastPermanentError = permanentError;
          continue;
        }

        const attemptCount = event.attemptCount + 1;
        const nextAttemptAt = nextOutboxRetryAt(failedAt, attemptCount);
        await this.#database.transaction((transaction) =>
          transaction.outbox.recordFailure(event.id, attemptCount, nextAttemptAt, lastError),
        );
        const deliveryStatus = await this.#database.transaction((transaction) =>
          transaction.outbox.getDeliveryStatus(this.#shopId),
        );
        return {
          attempted,
          delivered,
          failed: 1,
          quarantined,
          dependencyBlocked,
          blockedUntil: nextAttemptAt,
          lastError: deliveryStatus.lastError ?? lastError,
          pendingCount: deliveryStatus.pendingCount,
          quarantinedCount: deliveryStatus.quarantinedCount,
          nextRetryAt: deliveryStatus.nextAttemptAt,
          lastSuccessfulDeliveryAt: deliveryStatus.lastSuccessfulDeliveryAt,
        };
      }
    }

    const deliveryStatus = await this.#database.transaction((transaction) =>
      transaction.outbox.getDeliveryStatus(this.#shopId),
    );
    return {
      attempted,
      delivered,
      failed: 0,
      quarantined,
      dependencyBlocked,
      blockedUntil: null,
      lastError: deliveryStatus.lastError ?? lastPermanentError,
      pendingCount: deliveryStatus.pendingCount,
      quarantinedCount: deliveryStatus.quarantinedCount,
      nextRetryAt: deliveryStatus.nextAttemptAt,
      lastSuccessfulDeliveryAt: deliveryStatus.lastSuccessfulDeliveryAt,
    };
  }

  async #exclusive<Result>(work: () => Promise<Result>): Promise<Result> {
    const previous = this.#tail;
    let release = (): void => undefined;
    this.#tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }
}
