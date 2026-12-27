import type { Instant, OutboxEvent, OutboxEventId } from '@tux/domain';

export type StoredOutboxEvent = OutboxEvent & {
  readonly appendOrdinal?: number;
  readonly recoveryRequested?: boolean;
  readonly outstandingAt?: Instant | null;
  readonly ownerReviewResolvedAt?: Instant;
  readonly quarantinedAt: Instant | null;
  readonly permanentFailureReason: string | null;
  readonly blockedByEventId: OutboxEventId | null;
};

function requestResult<Result>(request: IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result), { once: true });
    request.addEventListener(
      'error',
      () => reject(request.error ?? new Error('IndexedDB request failed.')),
      { once: true },
    );
  });
}

// Null keys are omitted from IndexedDB indexes. This index projection never
// changes delivery authority or the immutable event payload.
export function withOutboxReadIndex<
  Event extends Pick<OutboxEvent, 'deliveredAt' | 'createdAt'> & {
    ownerReviewResolvedAt?: Instant;
  },
>(event: Event): Event & { outstandingAt: Instant | null } {
  return {
    ...event,
    outstandingAt:
      event.deliveredAt === null && event.ownerReviewResolvedAt === undefined
        ? event.createdAt
        : null,
  };
}

export async function appendIndexedDbOutbox(
  outbox: IDBObjectStore,
  event: OutboxEvent,
): Promise<void> {
  let blockedByEventId: OutboxEventId | null = null;
  let blockedReason: string | null = null;
  if (event.aggregateRevision !== null && event.aggregateRevision > 0) {
    const predecessors = (await requestResult(
      outbox
        .index('aggregateStream')
        .getAll(
          IDBKeyRange.bound(
            [event.shopId, event.aggregateType, event.aggregateId, 0],
            [event.shopId, event.aggregateType, event.aggregateId, event.aggregateRevision],
            false,
            true,
          ),
        ),
    )) as StoredOutboxEvent[];
    const predecessor = predecessors
      .filter(
        (candidate) =>
          candidate.quarantinedAt != null && candidate.ownerReviewResolvedAt === undefined,
      )
      .sort((left, right) => (right.aggregateRevision ?? -1) - (left.aggregateRevision ?? -1))[0];
    if (predecessor !== undefined) {
      blockedByEventId = predecessor.id;
      blockedReason = `DEPENDENCY_BLOCKED_BY:${predecessor.id}`;
    }
  }
  // The shared readwrite transaction serializes concurrent writers.
  const last = await requestResult(outbox.index('appendOrdinal').openKeyCursor(null, 'prev'));
  const appendOrdinal = (typeof last?.key === 'number' ? last.key : 0) + 1;
  if (!Number.isSafeInteger(appendOrdinal)) throw new RangeError('Outbox append ordinal overflow.');
  const stored: StoredOutboxEvent = {
    appendOrdinal,
    ...event,
    nextAttemptAt: blockedReason === null ? event.nextAttemptAt : null,
    lastError: blockedReason ?? event.lastError,
    quarantinedAt: blockedReason === null ? null : event.createdAt,
    permanentFailureReason: blockedReason,
    blockedByEventId,
  };
  await requestResult(outbox.add(withOutboxReadIndex(stored)));
}
