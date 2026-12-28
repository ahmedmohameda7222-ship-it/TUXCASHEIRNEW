import type { DatabaseSync } from 'node:sqlite';
import {
  closeBusinessDay,
  instant,
  moneyMinor,
  parseEntityId,
  type Reconciliation,
  type WorkerSession,
  type Instant,
  type WorkerId,
} from '@tux/domain';
import type { OperationsTransaction } from '../contracts';
import { readJournalProof, type VerifiedWriterEpoch } from './primaryWriterJournal';
export interface CanonicalManagedClose {
  readonly state: 'CLOSED';
  readonly shopId: VerifiedWriterEpoch['shopId'];
  readonly businessDayId: VerifiedWriterEpoch['businessDayId'];
  readonly writerDeviceId: VerifiedWriterEpoch['writerDeviceId'];
  readonly writerEpoch: number;
  readonly activationId: string;
  readonly sealId: string;
  readonly localFenceId: string;
  readonly highwater: number;
  readonly journalDigest: string;
  readonly endedAt: Instant;
  readonly endedByWorkerId: WorkerId;
  readonly lastAllocatedDisplayOrderNo: number;
  readonly reconciliation: Reconciliation;
  readonly sessions: readonly WorkerSession[];
}
function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const result = JSON.stringify(value);
    if (result === undefined) throw Error('Invalid canonical close value.');
    return result;
  }
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  return (
    '{' +
    Object.keys(value)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + stable((value as Record<string, unknown>)[k]))
      .join(',') +
    '}'
  );
}
/** Local close is never guessed from a successful HTTP response. Import the
 * canonical endpoint result only after matching the exact durable local seal. */
export async function importCanonicalManagedClose(
  db: DatabaseSync,
  tx: OperationsTransaction,
  scope: VerifiedWriterEpoch,
  c: CanonicalManagedClose,
) {
  if (
    !db.isTransaction ||
    c.state !== 'CLOSED' ||
    c.shopId !== scope.shopId ||
    c.businessDayId !== scope.businessDayId ||
    c.writerDeviceId !== scope.writerDeviceId ||
    c.writerEpoch !== scope.writerEpoch ||
    c.activationId !== scope.activationId
  )
    throw Error('Canonical close scope mismatch.');
  const prior = db
      .prepare(
        'SELECT outcome_json FROM operations_writer_canonical_close_acks WHERE shop_id=? AND business_day_id=?',
      )
      .get(scope.shopId, scope.businessDayId),
    serialized = stable(c);
  if (prior) {
    if (prior.outcome_json !== serialized) throw Error('Canonical close replay conflict.');
    return c;
  }
  const proof = readJournalProof(db, scope, c.sealId, c.localFenceId),
    strict = db
      .prepare(
        'SELECT * FROM operations_writer_remote_close_proofs WHERE shop_id=? AND business_day_id=? AND epoch=?',
      )
      .get(scope.shopId, scope.businessDayId, scope.writerEpoch);
  if (
    !strict ||
    strict.seal_id !== c.sealId ||
    strict.local_fence_id !== c.localFenceId ||
    strict.highwater !== proof.highwater ||
    strict.journal_digest !== proof.journalDigest ||
    strict.drafts_resolved !== 1 ||
    proof.highwater !== c.highwater ||
    proof.journalDigest !== c.journalDigest
  )
    throw Error('Canonical close does not match local sealed journal. Preserve local evidence.');
  const day = await tx.businessDays.getById(scope.businessDayId),
    rec = c.reconciliation,
    end = instant(c.endedAt);
  if (
    !day ||
    day.status !== 'OPEN' ||
    day.shopId !== scope.shopId ||
    day.lastAllocatedDisplayOrderNo !== c.lastAllocatedDisplayOrderNo ||
    rec.shopId !== scope.shopId ||
    rec.businessDayId !== day.id ||
    rec.createdByWorkerId !== c.endedByWorkerId ||
    instant(rec.createdAt) !== end ||
    !Array.isArray(rec.lines) ||
    rec.lines.length === 0 ||
    rec.lines.length > 100
  )
    throw Error('Canonical close financial scope mismatch.');
  parseEntityId(rec.id);
  parseEntityId(c.endedByWorkerId);
  const methods = new Set<string>();
  for (const line of rec.lines) {
    const method = line.paymentMethod;
    parseEntityId(method.id);
    if (
      methods.has(method.id) ||
      typeof method.label !== 'string' ||
      !method.label.trim() ||
      !['CASH', 'CARD', 'DIGITAL', 'OTHER'].includes(method.logicType) ||
      moneyMinor(line.actualMinor) < 0 ||
      moneyMinor(line.actualMinor - line.expectedMinor) !== moneyMinor(line.differenceMinor) ||
      (line.differenceMinor !== 0 && !line.varianceReason?.trim())
    )
      throw Error('Canonical close reconciliation line mismatch.');
    moneyMinor(line.expectedMinor);
    methods.add(method.id);
  }
  const sessions = await tx.workerSessions.listByBusinessDay(day.id),
    expected = new Map(sessions.map((s) => [s.id, s]));
  if (!Array.isArray(c.sessions) || c.sessions.length !== sessions.length)
    throw Error('Canonical close attendance mismatch.');
  for (const actual of c.sessions) {
    const local = expected.get(actual.id);
    if (
      !local ||
      actual.shopId !== scope.shopId ||
      actual.businessDayId !== day.id ||
      actual.workerId !== local.workerId ||
      instant(actual.startedAt) !== instant(local.startedAt) ||
      actual.endedAt === null ||
      instant(actual.endedAt) !== (local.endedAt === null ? end : instant(local.endedAt)) ||
      instant(actual.endedAt) < instant(actual.startedAt)
    )
      throw Error('Canonical close attendance mismatch.');
    expected.delete(actual.id);
  }
  if (expected.size) throw Error('Canonical close attendance incomplete.');
  if (
    db
      .prepare('SELECT 1 FROM reconciliations WHERE shop_id=? AND business_day_id=?')
      .get(scope.shopId, scope.businessDayId)
  )
    throw Error('Unexpected existing local reconciliation.');
  db.prepare(
    'INSERT INTO operations_writer_canonical_close_scope(singleton,shop_id,business_day_id,epoch,reconciliation_id,worker_id,ended_at) VALUES(1,?,?,?,?,?,?)',
  ).run(scope.shopId, scope.businessDayId, scope.writerEpoch, rec.id, c.endedByWorkerId, end);
  await tx.reconciliations.put({ ...rec, createdAt: end });
  for (const local of sessions)
    if (local.endedAt === null) {
      const next = { ...local, endedAt: end };
      const result = db
        .prepare(
          'UPDATE worker_sessions SET ended_at=?,payload_json=? WHERE id=? AND shop_id=? AND business_day_id=? AND ended_at IS NULL',
        )
        .run(end, JSON.stringify(next), local.id, scope.shopId, scope.businessDayId);
      if (result.changes !== 1) throw Error('Local close attendance changed.');
    }
  const closed = closeBusinessDay(day, end, c.endedByWorkerId),
    result = db
      .prepare(
        "UPDATE business_days SET status='CLOSED',ended_at=?,ended_by_worker_id=?,payload_json=? WHERE id=? AND shop_id=? AND status='OPEN'",
      )
      .run(end, c.endedByWorkerId, JSON.stringify(closed), scope.businessDayId, scope.shopId);
  if (result.changes !== 1) throw Error('Local close Business Day changed.');
  db.prepare(
    'INSERT INTO operations_writer_canonical_close_acks(shop_id,business_day_id,epoch,activation_id,seal_id,local_fence_id,highwater,journal_digest,outcome_json) VALUES(?,?,?,?,?,?,?,?,?)',
  ).run(
    scope.shopId,
    scope.businessDayId,
    scope.writerEpoch,
    scope.activationId,
    c.sealId,
    c.localFenceId,
    c.highwater,
    c.journalDigest,
    serialized,
  );
  db.prepare('DELETE FROM operations_writer_canonical_close_scope WHERE singleton=1').run();
  return c;
}
