import type { DatabaseSync } from 'node:sqlite';
import type { OutboxEvent } from '@tux/domain';
import { appendPrimaryJournal } from './primaryWriterJournal';

/** All SQLite mutation stores must persist identical outbox metadata and dependency fences. */
export function appendSqliteOutbox(database: DatabaseSync, event: OutboxEvent): void {
  let blockedByEventId: string | null = null;
  let blockedReason: string | null = null;
  if (event.aggregateRevision !== null) {
    const predecessor = database
      .prepare(
        `SELECT id, permanent_failure_reason FROM outbox_events
         WHERE shop_id = ? AND aggregate_type = ? AND aggregate_id = ?
           AND quarantined_at IS NOT NULL AND owner_review_resolved_at IS NULL
           AND aggregate_revision IS NOT NULL AND aggregate_revision < ?
         ORDER BY aggregate_revision DESC, created_at DESC LIMIT 1`,
      )
      .get(event.shopId, event.aggregateType, event.aggregateId, event.aggregateRevision) as
      { id?: unknown; permanent_failure_reason?: unknown } | undefined;
    if (typeof predecessor?.id === 'string') {
      blockedByEventId = predecessor.id;
      blockedReason = `DEPENDENCY_BLOCKED_BY:${blockedByEventId}`;
    }
  }
  const storedEvent: OutboxEvent =
    blockedReason === null ? event : { ...event, lastError: blockedReason, nextAttemptAt: null };
  database
    .prepare(
      `INSERT INTO outbox_events(
        id, shop_id, business_day_id, aggregate_type, aggregate_id, event_type, idempotency_key,
        payload_version, payload_json, created_at, attempt_count, next_attempt_at, last_error, delivered_at,
        aggregate_revision, quarantined_at, permanent_failure_reason, blocked_by_event_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      event.id,
      event.shopId,
      event.businessDayId,
      event.aggregateType,
      event.aggregateId,
      event.eventType,
      event.idempotencyKey,
      event.payloadVersion,
      JSON.stringify(storedEvent),
      event.createdAt,
      event.attemptCount,
      storedEvent.nextAttemptAt,
      storedEvent.lastError,
      event.deliveredAt,
      event.aggregateRevision,
      blockedReason === null ? null : event.createdAt,
      blockedReason,
      blockedByEventId,
    );
  appendPrimaryJournal(database, event);
}
