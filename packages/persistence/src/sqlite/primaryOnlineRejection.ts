import type { DatabaseSync } from 'node:sqlite';
import { parseEntityId, type WorkerId } from '@tux/domain';
import { parseCachedOnlineOrderRequest } from '../onlineOrderInboxStore';
import { readVerifiedWriterState, type VerifiedWriterEpoch } from './primaryWriterJournal';

/** Version 33 (coordinate with shared migrations). No route can create this
 * intent from an unauthenticated caller; it is primary-writer-only. */
export const PRIMARY_ONLINE_REJECTION_SCHEMA = `
CREATE TABLE operations_writer_online_rejections (
 shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,
 command_id TEXT NOT NULL,request_id TEXT NOT NULL,processing_order_id TEXT NOT NULL,
 worker_id TEXT NOT NULL REFERENCES workers(id),reason TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','ACKNOWLEDGED','NOT_APPLIED')),
 resolution_json TEXT,
 PRIMARY KEY(shop_id,command_id),
 FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch),
 CHECK((state='PENDING' AND resolution_json IS NULL) OR (state<>'PENDING' AND resolution_json IS NOT NULL AND json_valid(resolution_json)))
);
CREATE UNIQUE INDEX one_active_online_rejection_per_request ON operations_writer_online_rejections(shop_id,request_id)
 WHERE state IN ('PENDING','ACKNOWLEDGED');
CREATE TRIGGER primary_online_rejection_no_delete BEFORE DELETE ON operations_writer_online_rejections
BEGIN SELECT RAISE(ABORT,'Online rejection intent is immutable.'); END;
CREATE TRIGGER primary_online_rejection_resolution_only BEFORE UPDATE ON operations_writer_online_rejections
WHEN OLD.state<>'PENDING' OR NEW.state NOT IN ('ACKNOWLEDGED','NOT_APPLIED')
 OR NEW.shop_id<>OLD.shop_id OR NEW.business_day_id<>OLD.business_day_id OR NEW.epoch<>OLD.epoch
 OR NEW.command_id<>OLD.command_id OR NEW.request_id<>OLD.request_id OR NEW.processing_order_id<>OLD.processing_order_id
 OR NEW.worker_id<>OLD.worker_id OR NEW.reason<>OLD.reason
BEGIN SELECT RAISE(ABORT,'Online rejection intent identity is immutable.'); END;
CREATE TRIGGER online_rejection_order_insert_fence BEFORE INSERT ON orders
WHEN NEW.source='ONLINE' AND EXISTS(
 SELECT 1 FROM operations_writer_online_rejections r WHERE r.shop_id=NEW.shop_id
 AND (r.request_id=NEW.idempotency_key OR r.processing_order_id=NEW.id)
 AND r.state IN ('PENDING','ACKNOWLEDGED'))
BEGIN SELECT RAISE(ABORT,'Canonical online rejection pending or confirmed; never accept this request.'); END;
CREATE TRIGGER online_rejection_order_update_fence BEFORE UPDATE ON orders
WHEN NEW.source='ONLINE' AND EXISTS(
 SELECT 1 FROM operations_writer_online_rejections r WHERE r.shop_id=NEW.shop_id
 AND (r.request_id=NEW.idempotency_key OR r.processing_order_id=NEW.id)
 AND r.state IN ('PENDING','ACKNOWLEDGED'))
BEGIN SELECT RAISE(ABORT,'Canonical online rejection pending or confirmed; never accept this request.'); END;
CREATE TRIGGER online_rejection_close_fence BEFORE UPDATE ON operations_writer_state
WHEN NEW.state<>OLD.state AND NEW.state IN ('CLOSE_PREPARING','FENCED') AND EXISTS(
 SELECT 1 FROM operations_writer_online_rejections r WHERE r.shop_id=OLD.shop_id AND r.business_day_id=OLD.business_day_id AND r.epoch=OLD.epoch AND r.state='PENDING')
BEGIN SELECT RAISE(ABORT,'An online rejection outcome is unresolved; reconcile before End Day.'); END;
CREATE TRIGGER online_rejection_command_id_fence BEFORE INSERT ON operations_command_receipts
WHEN EXISTS(SELECT 1 FROM operations_writer_online_rejections r WHERE r.shop_id=NEW.shop_id AND r.command_id=NEW.command_id)
BEGIN SELECT RAISE(ABORT,'Online rejection command identity conflict.'); END;
CREATE TRIGGER online_rejection_negative_id_fence BEFORE INSERT ON operations_writer_negative_receipts
WHEN EXISTS(SELECT 1 FROM operations_writer_online_rejections r WHERE r.shop_id=NEW.shop_id AND r.command_id=NEW.command_id)
BEGIN SELECT RAISE(ABORT,'Online rejection command identity conflict.'); END;
`;

export interface ManagedOnlineRejectionIntent extends VerifiedWriterEpoch {
  readonly commandId: string;
  readonly requestId: string;
  readonly processingOrderId: string;
  readonly workerId: WorkerId;
  readonly reason: string;
}
export interface ManagedOnlineRejectionResolution extends ManagedOnlineRejectionIntent {
  readonly schemaVersion: 1;
  readonly status: 'REJECTED' | 'NOT_APPLIED';
  readonly canonicalStatus: 'REJECTED' | 'PENDING' | 'PROCESSING';
}
export interface DurableOnlineRejection {
  readonly intent: ManagedOnlineRejectionIntent;
  readonly state: 'PENDING' | 'ACKNOWLEDGED' | 'NOT_APPLIED';
  readonly resolution: ManagedOnlineRejectionResolution | null;
}
type Row = {
  shop_id: string;
  business_day_id: string;
  epoch: number;
  command_id: string;
  request_id: string;
  processing_order_id: string;
  worker_id: string;
  reason: string;
  state: DurableOnlineRejection['state'];
  resolution_json: string | null;
};
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function exactIntent(i: ManagedOnlineRejectionIntent) {
  for (const id of [
    i.shopId,
    i.businessDayId,
    i.writerDeviceId,
    i.activationId,
    i.commandId,
    i.requestId,
    i.processingOrderId,
    i.workerId,
  ])
    if (typeof id !== 'string' || !UUID.test(id))
      throw Error('Online rejection identity is invalid.');
  if (
    !Number.isSafeInteger(i.writerEpoch) ||
    i.writerEpoch < 1 ||
    typeof i.reason !== 'string' ||
    i.reason.length < 1 ||
    i.reason.length > 240 ||
    i.reason.trim() !== i.reason ||
    Array.from(i.reason).some(
      (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 || c === '<' || c === '>',
    )
  )
    throw Error('Online rejection authority is invalid.');
}
function intentFields(i: ManagedOnlineRejectionIntent): ManagedOnlineRejectionIntent {
  return {
    shopId: i.shopId,
    businessDayId: i.businessDayId,
    writerDeviceId: i.writerDeviceId,
    writerEpoch: i.writerEpoch,
    activationId: i.activationId,
    commandId: i.commandId,
    requestId: i.requestId,
    processingOrderId: i.processingOrderId,
    workerId: i.workerId,
    reason: i.reason,
  };
}
function fromRow(scope: VerifiedWriterEpoch, r: Row): DurableOnlineRejection {
  if (
    r.shop_id !== scope.shopId ||
    r.business_day_id !== scope.businessDayId ||
    r.epoch !== scope.writerEpoch
  )
    throw Error('Online rejection authority mismatch.');
  const intent: ManagedOnlineRejectionIntent = {
    ...scope,
    commandId: r.command_id,
    requestId: r.request_id,
    processingOrderId: r.processing_order_id,
    workerId: parseEntityId<WorkerId>(r.worker_id),
    reason: r.reason,
  };
  const resolution =
    r.resolution_json === null ? null : parseResolution(intent, JSON.parse(r.resolution_json));
  return { intent, state: r.state, resolution };
}
function current(db: DatabaseSync, i: ManagedOnlineRejectionIntent): DurableOnlineRejection | null {
  const r = db
    .prepare('SELECT * FROM operations_writer_online_rejections WHERE shop_id=? AND command_id=?')
    .get(i.shopId, i.commandId) as Row | undefined;
  if (!r) return null;
  const stored = fromRow(i, r);
  if (JSON.stringify(intentFields(stored.intent)) !== JSON.stringify(intentFields(i)))
    throw Error('Online rejection command identity conflict.');
  return stored;
}
function parseResolution(
  i: ManagedOnlineRejectionIntent,
  value: unknown,
): ManagedOnlineRejectionResolution {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Online rejection recovery authority mismatch.');
  const p = value as Record<string, unknown>,
    fields = intentFields(i);
  if (
    Object.keys(p).length !== Object.keys(fields).length + 3 ||
    Object.entries(fields).some(([k, v]) => p[k] !== v) ||
    p.schemaVersion !== 1 ||
    !(
      (p.status === 'REJECTED' && p.canonicalStatus === 'REJECTED') ||
      (p.status === 'NOT_APPLIED' &&
        (p.canonicalStatus === 'PENDING' || p.canonicalStatus === 'PROCESSING'))
    )
  )
    throw Error('Online rejection recovery authority mismatch.');
  return {
    schemaVersion: 1,
    ...fields,
    status: p.status as ManagedOnlineRejectionResolution['status'],
    canonicalStatus: p.canonicalStatus as ManagedOnlineRejectionResolution['canonicalStatus'],
  };
}
export function prepareManagedOnlineRejection(
  db: DatabaseSync,
  i: ManagedOnlineRejectionIntent,
  canonicalClaim: unknown,
  now: string,
): DurableOnlineRejection {
  exactIntent(i);
  if (!db.isTransaction) throw Error('Online rejection requires a durable SQLite transaction.');
  const writerState = readVerifiedWriterState(db, i);
  const old = current(db, i);
  if (old) return old; // exact durable replay does not rely on an expired cached lease.
  if (writerState !== 'OPEN')
    throw Error('Online rejection cannot start while Business Day is closing.');
  const claim = parseCachedOnlineOrderRequest(canonicalClaim);
  if (
    !Number.isFinite(Date.parse(now)) ||
    claim.shopId !== i.shopId ||
    claim.requestId !== i.requestId ||
    claim.processingOrderId !== i.processingOrderId ||
    claim.status !== 'PROCESSING' ||
    claim.requestedTotalMinor === undefined ||
    claim.processingDeviceId !== i.writerDeviceId ||
    claim.reservationOriginDeviceId !== i.writerDeviceId ||
    claim.processingExpiresAt === null ||
    Date.parse(claim.processingExpiresAt) <= Date.parse(now)
  )
    throw Error('Canonical online rejection claim authority mismatch.');
  if (
    !db
      .prepare(
        'SELECT 1 FROM workers w JOIN worker_sessions ws ON ws.shop_id=w.shop_id AND ws.worker_id=w.id WHERE w.shop_id=? AND w.id=? AND w.active=1 AND ws.business_day_id=? AND ws.ended_at IS NULL',
      )
      .get(i.shopId, i.workerId, i.businessDayId)
  )
    throw Error('Online rejection actor is not authorized by local attendance.');
  if (
    db
      .prepare('SELECT 1 FROM orders WHERE shop_id=? AND (id=? OR idempotency_key=?)')
      .get(i.shopId, i.processingOrderId, i.requestId) ||
    db
      .prepare(
        "SELECT 1 FROM outbox_events WHERE shop_id=? AND aggregate_id=? AND event_type='ORDER_PLACED'",
      )
      .get(i.shopId, i.processingOrderId)
  )
    throw Error('Cannot reject a locally accepted online order.');
  if (
    db
      .prepare(
        "SELECT 1 FROM operations_writer_online_rejections WHERE shop_id=? AND request_id=? AND state IN ('PENDING','ACKNOWLEDGED')",
      )
      .get(i.shopId, i.requestId)
  )
    throw Error('Online rejection already pending or confirmed; recover existing intent.');
  if (
    db
      .prepare('SELECT 1 FROM operations_command_receipts WHERE shop_id=? AND command_id=?')
      .get(i.shopId, i.commandId) ||
    db
      .prepare('SELECT 1 FROM operations_writer_negative_receipts WHERE shop_id=? AND command_id=?')
      .get(i.shopId, i.commandId)
  )
    throw Error('Online rejection command identity conflict.');
  db.prepare(
    'INSERT INTO operations_writer_online_rejections(shop_id,business_day_id,epoch,command_id,request_id,processing_order_id,worker_id,reason) VALUES(?,?,?,?,?,?,?,?)',
  ).run(
    i.shopId,
    i.businessDayId,
    i.writerEpoch,
    i.commandId,
    i.requestId,
    i.processingOrderId,
    i.workerId,
    i.reason,
  );
  return current(db, i)!;
}
/** Only call with an authenticated exact server outcome. HTTP failure/timeout
 * is not a NOT_APPLIED resolution and must never be passed here. */
export function resolveManagedOnlineRejection(
  db: DatabaseSync,
  i: ManagedOnlineRejectionIntent,
  authenticatedProof: unknown,
): DurableOnlineRejection {
  exactIntent(i);
  if (!db.isTransaction)
    throw Error('Online rejection recovery requires a durable SQLite transaction.');
  readVerifiedWriterState(db, i);
  const proof = parseResolution(i, authenticatedProof),
    old = current(db, i);
  if (!old) throw Error('Online rejection recovery has no durable intent.');
  if (old.state !== 'PENDING') {
    if (JSON.stringify(old.resolution) !== JSON.stringify(proof))
      throw Error('Online rejection recovery outcome conflict.');
    return old;
  }
  db.prepare(
    "UPDATE operations_writer_online_rejections SET state=?,resolution_json=? WHERE shop_id=? AND command_id=? AND state='PENDING'",
  ).run(
    proof.status === 'REJECTED' ? 'ACKNOWLEDGED' : 'NOT_APPLIED',
    JSON.stringify(proof),
    i.shopId,
    i.commandId,
  );
  return current(db, i)!;
}
export function readPendingManagedOnlineRejections(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
): readonly DurableOnlineRejection[] {
  readVerifiedWriterState(db, scope);
  const rows = db
    .prepare(
      "SELECT * FROM operations_writer_online_rejections WHERE shop_id=? AND business_day_id=? AND epoch=? AND state='PENDING' ORDER BY rowid",
    )
    .all(scope.shopId, scope.businessDayId, scope.writerEpoch) as unknown as Row[];
  return rows.map((r) => fromRow(scope, r));
}
