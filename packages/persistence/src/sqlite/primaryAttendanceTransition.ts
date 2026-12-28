import type { DatabaseSync } from 'node:sqlite';
import {
  instant,
  parseEntityId,
  parseOrderDraft,
  hasMeaningfulOrderDraft,
  type WorkerSession,
  type WorkerSessionId,
  type WorkerId,
} from '@tux/domain';
import {
  advancePrimaryJournalDigest,
  primaryJournalGenesis,
  readPrimaryEnvelope,
  readVerifiedWriterState,
  type VerifiedWriterEpoch,
} from './primaryWriterJournal';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA = /^[a-f0-9]{64}$/;
export type AttendanceTransitionKind = 'START_NEXT' | 'SWITCH_WORKER' | 'END_SHIFT';
export interface AttendanceTransitionChoice {
  readonly kind: AttendanceTransitionKind;
  readonly previousWorkerId: WorkerId | null;
  readonly previousSessionId: string | null;
  readonly previousPresenceId: string | null;
  readonly previousProofDigest: string | null;
  readonly targetWorkerId: WorkerId | null;
  readonly nextPresenceId: string | null;
  readonly nextProofDigest: string | null;
}
export interface AttendanceTransitionRequest extends AttendanceTransitionChoice {
  readonly commandId: string;
  readonly localFenceId: string;
  readonly journalHighwater: number;
  readonly journalDigest: string;
}
export interface AttendanceTransitionSession extends Omit<WorkerSession, 'endedAt'> {
  readonly deviceId: string;
  readonly endedAt: string | null;
}
interface OutcomeScope extends VerifiedWriterEpoch {
  readonly commandId: string;
  readonly localFenceId: string;
  readonly kind: AttendanceTransitionKind;
  readonly journalHighwater: number;
  readonly journalDigest: string;
}
export type AttendanceTransitionOutcome = OutcomeScope &
  (
    | { readonly state: 'ATTENDANCE_REJECTED'; readonly code: string }
    | {
        readonly state: 'ATTENDANCE_APPLIED';
        readonly transitionAt: string;
        readonly previousDisposition: 'NONE' | 'PRESERVE' | 'END_SHIFT';
        readonly previousPresenceId: string | null;
        readonly nextPresenceId: string | null;
        readonly nextPresenceExpiresAt: string | null;
        readonly previousSession: AttendanceTransitionSession | null;
        readonly nextSession: AttendanceTransitionSession | null;
      }
  );
export interface DurableAttendanceTransition {
  readonly scope: VerifiedWriterEpoch;
  readonly request: AttendanceTransitionRequest;
  readonly state: 'PENDING' | 'APPLIED' | 'REJECTED';
  readonly outcome: AttendanceTransitionOutcome | null;
}
const pending = (row: string) =>
  `EXISTS(SELECT 1 FROM operations_writer_attendance_transitions a WHERE a.shop_id=${row}.shop_id AND a.business_day_id=${row}.business_day_id AND a.epoch=${row}.epoch AND a.state='PENDING')`;
// v39 registered by the shared persistence owner only after purchase v38.
export const PRIMARY_ATTENDANCE_TRANSITION_SCHEMA = `
-- Server supports concurrent distinct workers; preserve legacy single-open
-- local rule while allowing managed worker/day identities only.
DROP INDEX ux_worker_sessions_one_open_per_business_day;
CREATE UNIQUE INDEX ux_worker_sessions_one_open_per_worker_day ON worker_sessions(business_day_id,worker_id) WHERE ended_at IS NULL;
CREATE TRIGGER legacy_worker_sessions_one_open_insert BEFORE INSERT ON worker_sessions WHEN NEW.ended_at IS NULL AND NOT EXISTS(SELECT 1 FROM operations_writer_state w WHERE w.shop_id=NEW.shop_id AND w.business_day_id=NEW.business_day_id) AND EXISTS(SELECT 1 FROM worker_sessions s WHERE s.business_day_id=NEW.business_day_id AND s.id<>NEW.id AND s.ended_at IS NULL) BEGIN SELECT RAISE(ABORT,'Legacy day already has an open worker session.');END;
CREATE TRIGGER legacy_worker_sessions_one_open_update BEFORE UPDATE ON worker_sessions WHEN NEW.ended_at IS NULL AND NOT EXISTS(SELECT 1 FROM operations_writer_state w WHERE w.shop_id=NEW.shop_id AND w.business_day_id=NEW.business_day_id) AND EXISTS(SELECT 1 FROM worker_sessions s WHERE s.business_day_id=NEW.business_day_id AND s.id<>NEW.id AND s.ended_at IS NULL) BEGIN SELECT RAISE(ABORT,'Legacy day already has an open worker session.');END;
CREATE TRIGGER managed_worker_sessions_once_per_day BEFORE INSERT ON worker_sessions WHEN EXISTS(SELECT 1 FROM operations_writer_state w WHERE w.shop_id=NEW.shop_id AND w.business_day_id=NEW.business_day_id) AND EXISTS(SELECT 1 FROM worker_sessions s WHERE s.business_day_id=NEW.business_day_id AND s.worker_id=NEW.worker_id AND s.id<>NEW.id) BEGIN SELECT RAISE(ABORT,'Managed worker attendance already recorded for day.');END;
CREATE TRIGGER managed_worker_sessions_no_reopen BEFORE UPDATE ON worker_sessions WHEN EXISTS(SELECT 1 FROM operations_writer_state w WHERE w.shop_id=OLD.shop_id AND w.business_day_id=OLD.business_day_id) AND (OLD.ended_at IS NOT NULL AND NEW.ended_at IS NOT OLD.ended_at OR NEW.id<>OLD.id OR NEW.shop_id<>OLD.shop_id OR NEW.business_day_id<>OLD.business_day_id OR NEW.worker_id<>OLD.worker_id OR NEW.started_at<>OLD.started_at) BEGIN SELECT RAISE(ABORT,'Managed worker attendance history immutable.');END;
CREATE TABLE operations_writer_attendance_transitions (
 shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,device_id TEXT NOT NULL,activation_id TEXT NOT NULL,
 command_id TEXT NOT NULL,local_fence_id TEXT NOT NULL UNIQUE,request_json TEXT NOT NULL CHECK(json_valid(request_json)),
 state TEXT NOT NULL CHECK(state IN ('PENDING','APPLIED','REJECTED')),outcome_json TEXT CHECK(outcome_json IS NULL OR json_valid(outcome_json)),
 CHECK((state='PENDING' AND outcome_json IS NULL) OR (state<>'PENDING' AND outcome_json IS NOT NULL)),
 PRIMARY KEY(shop_id,command_id),FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch)
);
CREATE UNIQUE INDEX one_pending_attendance_transition ON operations_writer_attendance_transitions(shop_id,business_day_id,epoch) WHERE state='PENDING';
CREATE TRIGGER primary_attendance_transition_no_delete BEFORE DELETE ON operations_writer_attendance_transitions BEGIN SELECT RAISE(ABORT,'Preserve attendance transition evidence.');END;
CREATE TRIGGER primary_attendance_transition_immutable BEFORE UPDATE ON operations_writer_attendance_transitions WHEN OLD.state<>'PENDING' OR NEW.state NOT IN ('APPLIED','REJECTED') OR NEW.shop_id<>OLD.shop_id OR NEW.business_day_id<>OLD.business_day_id OR NEW.epoch<>OLD.epoch OR NEW.device_id<>OLD.device_id OR NEW.activation_id<>OLD.activation_id OR NEW.command_id<>OLD.command_id OR NEW.local_fence_id<>OLD.local_fence_id OR NEW.request_json<>OLD.request_json OR NOT EXISTS(SELECT 1 FROM operations_writer_attendance_import_scope c WHERE c.shop_id=OLD.shop_id AND c.business_day_id=OLD.business_day_id AND c.epoch=OLD.epoch AND c.command_id=OLD.command_id AND c.outcome_json=NEW.outcome_json) BEGIN SELECT RAISE(ABORT,'Attendance transition immutable.');END;
CREATE TRIGGER primary_attendance_blocks_command BEFORE INSERT ON operations_writer_command_scope WHEN ${pending('NEW')} BEGIN SELECT RAISE(ABORT,'Resolve pending attendance transition first.');END;
CREATE TRIGGER primary_attendance_blocks_purchase BEFORE INSERT ON operations_writer_purchase_intents WHEN ${pending('NEW')} BEGIN SELECT RAISE(ABORT,'Resolve pending attendance transition first.');END;
CREATE TRIGGER primary_attendance_blocks_purchase_update BEFORE UPDATE ON operations_writer_purchase_intents WHEN ${pending('OLD')} BEGIN SELECT RAISE(ABORT,'Resolve pending attendance transition first.');END;
CREATE TRIGGER primary_attendance_blocks_online_rejection BEFORE INSERT ON operations_writer_online_rejections WHEN ${pending('NEW')} BEGIN SELECT RAISE(ABORT,'Resolve pending attendance transition first.');END;
-- After a worker transition, a crash cannot re-authorize the previous local
-- worker merely because their same-day phone wage remains open. Secondary
-- typed commands retain their independent canonical actor.
CREATE TRIGGER primary_attendance_current_local_actor BEFORE INSERT ON operations_writer_command_scope WHEN NEW.source='LOCAL' AND EXISTS(SELECT 1 FROM operations_writer_attendance_transitions a WHERE a.shop_id=NEW.shop_id AND a.business_day_id=NEW.business_day_id AND a.epoch=NEW.epoch AND a.state='APPLIED') AND NEW.worker_id IS NOT (SELECT json_extract(a.outcome_json,'$.nextSession.workerId') FROM operations_writer_attendance_transitions a WHERE a.shop_id=NEW.shop_id AND a.business_day_id=NEW.business_day_id AND a.epoch=NEW.epoch AND a.state='APPLIED' ORDER BY a.rowid DESC LIMIT 1) BEGIN SELECT RAISE(ABORT,'Current local attendance actor required.');END;
CREATE TRIGGER primary_attendance_current_purchase_actor BEFORE INSERT ON operations_writer_purchase_intents WHEN EXISTS(SELECT 1 FROM operations_writer_attendance_transitions a WHERE a.shop_id=NEW.shop_id AND a.business_day_id=NEW.business_day_id AND a.epoch=NEW.epoch AND a.state='APPLIED') AND json_extract(NEW.draft_json,'$.workerId') IS NOT (SELECT json_extract(a.outcome_json,'$.nextSession.workerId') FROM operations_writer_attendance_transitions a WHERE a.shop_id=NEW.shop_id AND a.business_day_id=NEW.business_day_id AND a.epoch=NEW.epoch AND a.state='APPLIED' ORDER BY a.rowid DESC LIMIT 1) BEGIN SELECT RAISE(ABORT,'Current local attendance actor required.');END;
CREATE TRIGGER primary_attendance_current_rejection_actor BEFORE INSERT ON operations_writer_online_rejections WHEN EXISTS(SELECT 1 FROM operations_writer_attendance_transitions a WHERE a.shop_id=NEW.shop_id AND a.business_day_id=NEW.business_day_id AND a.epoch=NEW.epoch AND a.state='APPLIED') AND NEW.worker_id IS NOT (SELECT json_extract(a.outcome_json,'$.nextSession.workerId') FROM operations_writer_attendance_transitions a WHERE a.shop_id=NEW.shop_id AND a.business_day_id=NEW.business_day_id AND a.epoch=NEW.epoch AND a.state='APPLIED' ORDER BY a.rowid DESC LIMIT 1) BEGIN SELECT RAISE(ABORT,'Current local attendance actor required.');END;
CREATE TRIGGER primary_attendance_blocks_writer BEFORE UPDATE ON operations_writer_state WHEN ${pending('OLD')} BEGIN SELECT RAISE(ABORT,'Resolve pending attendance transition before activity or close.');END;
CREATE TABLE operations_writer_attendance_import_scope(singleton INTEGER PRIMARY KEY CHECK(singleton=1),shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,command_id TEXT NOT NULL,insert_payload TEXT,end_payload TEXT,outcome_json TEXT NOT NULL);
DROP TRIGGER guard_primary_writer_worker_sessions_insert;
CREATE TRIGGER guard_primary_writer_worker_sessions_insert BEFORE INSERT ON worker_sessions
WHEN NOT ((NOT EXISTS(SELECT 1 FROM operations_writer_state w WHERE w.shop_id=NEW.shop_id AND w.business_day_id=NEW.business_day_id)) AND NOT EXISTS(SELECT 1 FROM operations_writer_command_scope))
 AND NOT (EXISTS(SELECT 1 FROM operations_writer_command_scope c JOIN operations_writer_state w ON c.shop_id=w.shop_id AND c.business_day_id=w.business_day_id AND c.epoch=w.epoch WHERE c.shop_id=NEW.shop_id AND c.business_day_id=NEW.business_day_id AND w.state IN ('OPEN','CLOSE_PREPARING')))
 AND NOT (EXISTS(SELECT 1 FROM operations_writer_initial_attendance_scope a JOIN operations_writer_open_hydrations h ON a.shop_id=h.shop_id AND a.business_day_id=h.business_day_id WHERE a.shop_id=NEW.shop_id AND a.business_day_id=NEW.business_day_id AND a.worker_id=NEW.worker_id AND a.worker_session_id=NEW.id AND a.started_at=NEW.started_at AND NEW.ended_at IS NULL))
 AND NOT (EXISTS(SELECT 1 FROM operations_writer_attendance_import_scope c JOIN operations_writer_attendance_transitions a ON a.shop_id=c.shop_id AND a.business_day_id=c.business_day_id AND a.epoch=c.epoch AND a.command_id=c.command_id WHERE a.state='PENDING' AND c.shop_id=NEW.shop_id AND c.business_day_id=NEW.business_day_id AND c.insert_payload=NEW.payload_json AND json_extract(c.insert_payload,'$.id')=NEW.id AND json_extract(c.insert_payload,'$.workerId')=NEW.worker_id AND json_extract(c.insert_payload,'$.startedAt')=NEW.started_at AND NEW.ended_at IS NULL))
BEGIN SELECT RAISE(ABORT,'Primary writer command required for managed Business Day.');END;
DROP TRIGGER guard_primary_writer_worker_sessions_update;
CREATE TRIGGER guard_primary_writer_worker_sessions_update BEFORE UPDATE ON worker_sessions
WHEN NOT ((NOT EXISTS(SELECT 1 FROM operations_writer_state w WHERE w.shop_id=OLD.shop_id AND w.business_day_id=OLD.business_day_id) AND NOT EXISTS(SELECT 1 FROM operations_writer_state w WHERE w.shop_id=NEW.shop_id AND w.business_day_id=NEW.business_day_id)) AND NOT EXISTS(SELECT 1 FROM operations_writer_command_scope))
 AND NOT (EXISTS(SELECT 1 FROM operations_writer_command_scope c JOIN operations_writer_state w ON w.shop_id=c.shop_id AND w.business_day_id=c.business_day_id AND w.epoch=c.epoch WHERE c.shop_id=OLD.shop_id AND c.business_day_id=OLD.business_day_id AND w.state IN ('OPEN','CLOSE_PREPARING')) AND EXISTS(SELECT 1 FROM operations_writer_command_scope c JOIN operations_writer_state w ON w.shop_id=c.shop_id AND w.business_day_id=c.business_day_id AND w.epoch=c.epoch WHERE c.shop_id=NEW.shop_id AND c.business_day_id=NEW.business_day_id AND w.state IN ('OPEN','CLOSE_PREPARING')))
 AND NOT (EXISTS(SELECT 1 FROM operations_writer_canonical_close_scope c JOIN operations_writer_state w ON c.shop_id=w.shop_id AND c.business_day_id=w.business_day_id AND c.epoch=w.epoch WHERE w.state='FENCED' AND c.shop_id=OLD.shop_id AND c.business_day_id=OLD.business_day_id AND NEW.shop_id=OLD.shop_id AND NEW.business_day_id=OLD.business_day_id AND NEW.id=OLD.id AND NEW.worker_id=OLD.worker_id AND NEW.started_at=OLD.started_at AND OLD.ended_at IS NULL AND NEW.ended_at=c.ended_at))
 AND NOT (EXISTS(SELECT 1 FROM operations_writer_attendance_import_scope c JOIN operations_writer_attendance_transitions a ON a.shop_id=c.shop_id AND a.business_day_id=c.business_day_id AND a.epoch=c.epoch AND a.command_id=c.command_id WHERE a.state='PENDING' AND c.shop_id=OLD.shop_id AND c.business_day_id=OLD.business_day_id AND NEW.shop_id=OLD.shop_id AND NEW.business_day_id=OLD.business_day_id AND NEW.id=OLD.id AND NEW.worker_id=OLD.worker_id AND NEW.started_at=OLD.started_at AND OLD.ended_at IS NULL AND NEW.ended_at>=OLD.started_at AND c.end_payload=NEW.payload_json AND json_extract(c.end_payload,'$.id')=NEW.id AND json_extract(c.end_payload,'$.workerId')=NEW.worker_id AND json_extract(c.end_payload,'$.endedAt')=NEW.ended_at))
BEGIN SELECT RAISE(ABORT,'Primary writer command required for managed Business Day.');END;
`;
function stable(v: unknown): string {
  if (v === null || typeof v !== 'object') {
    const s = JSON.stringify(v);
    if (s === undefined) throw Error('Invalid attendance value.');
    return s;
  }
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return (
    '{' +
    Object.keys(v)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + stable((v as Record<string, unknown>)[k]))
      .join(',') +
    '}'
  );
}
function tx(db: DatabaseSync) {
  if (!db.isTransaction) throw Error('Attendance transition requires an atomic local transaction.');
}
function id(v: unknown): v is string {
  return typeof v === 'string' && UUID.test(v);
}
function sha(v: unknown): v is string {
  return typeof v === 'string' && SHA.test(v);
}
function exactChoice(raw: AttendanceTransitionChoice): AttendanceTransitionChoice {
  const {
    kind,
    previousWorkerId,
    previousSessionId,
    previousPresenceId,
    previousProofDigest,
    targetWorkerId,
    nextPresenceId,
    nextProofDigest,
  } = raw;
  if (
    !['START_NEXT', 'SWITCH_WORKER', 'END_SHIFT'].includes(kind) ||
    (kind === 'START_NEXT'
      ? [previousWorkerId, previousSessionId, previousPresenceId, previousProofDigest].some(
          (v) => v !== null,
        )
      : !id(previousWorkerId) ||
        !id(previousSessionId) ||
        !id(previousPresenceId) ||
        !sha(previousProofDigest)) ||
    (kind === 'END_SHIFT'
      ? [targetWorkerId, nextPresenceId, nextProofDigest].some((v) => v !== null)
      : !id(targetWorkerId) || !id(nextPresenceId) || !sha(nextProofDigest)) ||
    (nextPresenceId !== null && nextPresenceId === previousPresenceId)
  )
    throw Error('Invalid attendance actor or presence choice.');
  return {
    kind,
    previousWorkerId,
    previousSessionId,
    previousPresenceId,
    previousProofDigest,
    targetWorkerId,
    nextPresenceId,
    nextProofDigest,
  };
}
function validateScope(db: DatabaseSync, scope: VerifiedWriterEpoch) {
  if (
    readVerifiedWriterState(db, scope) !== 'OPEN' ||
    !db
      .prepare(
        'SELECT 1 FROM operations_writer_activation_acks WHERE shop_id=? AND business_day_id=? AND epoch=? AND activation_id=?',
      )
      .get(scope.shopId, scope.businessDayId, scope.writerEpoch, scope.activationId)
  )
    throw Error('Canonical activated writer required.');
}
function drainedJournal(db: DatabaseSync, scope: VerifiedWriterEpoch) {
  validateScope(db, scope);
  const args = [scope.shopId, scope.businessDayId] as const;
  if (
    db
      .prepare(
        'SELECT 1 FROM outbox_events o WHERE shop_id=? AND business_day_id=? AND (delivered_at IS NULL OR quarantined_at IS NOT NULL OR permanent_failure_reason IS NOT NULL OR blocked_by_event_id IS NOT NULL OR NOT EXISTS(SELECT 1 FROM operations_writer_journal j WHERE j.shop_id=o.shop_id AND j.business_day_id=o.business_day_id AND j.epoch=? AND j.event_id=o.id))',
      )
      .get(...args, scope.writerEpoch) ||
    db
      .prepare(
        'SELECT 1 FROM operations_writer_negative_receipts WHERE shop_id=? AND business_day_id=? AND acknowledged=0',
      )
      .get(...args) ||
    db
      .prepare(
        "SELECT 1 FROM operations_writer_purchase_intents WHERE shop_id=? AND business_day_id=? AND state NOT IN ('SYNC_CONFIRMED','SERVER_REJECTED','DISCARDED')",
      )
      .get(...args) ||
    db
      .prepare(
        "SELECT 1 FROM operations_writer_online_rejections WHERE shop_id=? AND business_day_id=? AND state='PENDING'",
      )
      .get(...args)
  )
    throw Error(
      'Drain all local command, sync and purchase evidence before attendance transition.',
    );
  if (!db.prepare('SELECT 1 FROM local_draft_schema_migrations WHERE version=2').get())
    throw Error('Draft schema must be initialized.');
  for (const row of db
    .prepare(
      'SELECT payload_json,draft_scope_id FROM order_drafts WHERE shop_id=? AND business_day_id=?',
    )
    .all(...args)) {
    const draft = parseOrderDraft(JSON.parse(String(row.payload_json)));
    if (
      draft.shopId !== scope.shopId ||
      draft.businessDayId !== scope.businessDayId ||
      draft.draftScopeId !== row.draft_scope_id ||
      hasMeaningfulOrderDraft(draft)
    )
      throw Error('Resolve all local drafts before attendance transition.');
  }
  if (
    db
      .prepare(
        "SELECT 1 FROM parked_order_drafts WHERE shop_id=? AND business_day_id=? AND state='PARKED'",
      )
      .get(...args)
  )
    throw Error('Resolve parked drafts before attendance transition.');
  let journalDigest = primaryJournalGenesis(scope),
    journalHighwater = 0;
  for (const row of db
    .prepare(
      'SELECT * FROM operations_writer_journal WHERE shop_id=? AND business_day_id=? AND epoch=? ORDER BY writer_sequence',
    )
    .all(...args, scope.writerEpoch)) {
    journalHighwater++;
    if (row.writer_sequence !== journalHighwater || !readPrimaryEnvelope(db, String(row.event_id)))
      throw Error('Local attendance journal gap.');
    journalDigest = advancePrimaryJournalDigest(
      journalDigest,
      journalHighwater,
      String(row.event_id),
      String(row.payload_digest),
    );
    if (row.chain_digest !== journalDigest)
      throw Error('Local attendance journal digest mismatch.');
  }
  const writer = db
    .prepare(
      'SELECT highwater,journal_digest FROM operations_writer_state WHERE shop_id=? AND business_day_id=? AND epoch=?',
    )
    .get(...args, scope.writerEpoch);
  if (writer?.highwater !== journalHighwater || writer.journal_digest !== journalDigest)
    throw Error('Local attendance journal highwater mismatch.');
  return { journalHighwater, journalDigest };
}
function installDraftBarrier(db: DatabaseSync) {
  for (const table of ['order_drafts', 'parked_order_drafts'])
    for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
      const rows = action === 'INSERT' ? ['NEW'] : action === 'DELETE' ? ['OLD'] : ['OLD', 'NEW'];
      const condition = rows
        .map(
          (r) =>
            `EXISTS(SELECT 1 FROM operations_writer_attendance_transitions a WHERE a.shop_id=${r}.shop_id AND a.business_day_id=${r}.business_day_id AND a.state='PENDING')`,
        )
        .join(' OR ');
      db.exec(
        `CREATE TRIGGER IF NOT EXISTS attendance_barrier_${table}_${action.toLowerCase()} BEFORE ${action} ON ${table} WHEN ${condition} BEGIN SELECT RAISE(ABORT,'Resolve pending attendance transition.'); END;`,
      );
    }
}
function currentSession(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
  worker: WorkerId,
): WorkerSession | null {
  const rows = db
    .prepare(
      'SELECT payload_json FROM worker_sessions WHERE shop_id=? AND business_day_id=? AND worker_id=?',
    )
    .all(scope.shopId, scope.businessDayId, worker);
  if (rows.length > 1) throw Error('Multiple prior payroll sessions require review.');
  return rows[0] ? (JSON.parse(String(rows[0].payload_json)) as WorkerSession) : null;
}
export function readAttendanceTransition(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
  commandId?: string,
): DurableAttendanceTransition | null {
  tx(db);
  const row = commandId
    ? db
        .prepare(
          'SELECT * FROM operations_writer_attendance_transitions WHERE shop_id=? AND command_id=?',
        )
        .get(scope.shopId, commandId)
    : db
        .prepare(
          "SELECT * FROM operations_writer_attendance_transitions WHERE shop_id=? AND business_day_id=? AND epoch=? AND state='PENDING'",
        )
        .get(scope.shopId, scope.businessDayId, scope.writerEpoch);
  if (!row) return null;
  if (
    row.business_day_id !== scope.businessDayId ||
    row.epoch !== scope.writerEpoch ||
    row.device_id !== scope.writerDeviceId ||
    row.activation_id !== scope.activationId
  )
    throw Error('Attendance transition scope mismatch.');
  const request = JSON.parse(String(row.request_json)) as AttendanceTransitionRequest;
  const normalized = {
    ...exactChoice(request),
    commandId: request.commandId,
    localFenceId: request.localFenceId,
    journalHighwater: request.journalHighwater,
    journalDigest: request.journalDigest,
  };
  if (
    !id(request.commandId) ||
    !id(request.localFenceId) ||
    request.commandId !== row.command_id ||
    request.localFenceId !== row.local_fence_id ||
    !Number.isSafeInteger(request.journalHighwater) ||
    request.journalHighwater < 0 ||
    !sha(request.journalDigest) ||
    stable(request) !== stable(normalized)
  )
    throw Error('Invalid durable attendance evidence.');
  const state = row.state as DurableAttendanceTransition['state'];
  const outcome =
    row.outcome_json === null
      ? null
      : (JSON.parse(String(row.outcome_json)) as AttendanceTransitionOutcome);
  if ((state === 'PENDING') !== (outcome === null))
    throw Error('Attendance acknowledgment state conflict.');
  if (outcome) assertOutcome(scope, request, outcome);
  return { scope, request, state, outcome };
}
export function prepareAttendanceTransition(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
  choice: AttendanceTransitionChoice,
  ids: { commandId: string; localFenceId: string },
): DurableAttendanceTransition {
  tx(db);
  const selected = exactChoice(choice);
  if (!id(ids.commandId) || !id(ids.localFenceId))
    throw Error('Invalid attendance command identity.');
  const old = readAttendanceTransition(db, scope, ids.commandId);
  if (old) {
    if (
      stable(exactChoice(old.request)) !== stable(selected) ||
      old.request.localFenceId !== ids.localFenceId
    )
      throw Error('Attendance exact replay conflict.');
    return old;
  }
  if (readAttendanceTransition(db, scope))
    throw Error('Resume original pending attendance transition.');
  const journal = drainedJournal(db, scope);
  if (selected.previousWorkerId) {
    const previous = currentSession(db, scope, selected.previousWorkerId);
    if (!previous || previous.id !== selected.previousSessionId || previous.endedAt !== null)
      throw Error('Current local attendance mismatch.');
  }
  for (const worker of [selected.previousWorkerId, selected.targetWorkerId])
    if (
      worker &&
      !db
        .prepare('SELECT 1 FROM workers WHERE shop_id=? AND id=? AND active=1')
        .get(scope.shopId, worker)
    )
      throw Error('Attendance worker unavailable.');
  if (selected.targetWorkerId && currentSession(db, scope, selected.targetWorkerId)?.endedAt)
    throw Error('Ended attendance cannot be reopened. Owner review required.');
  installDraftBarrier(db);
  const request = {
    ...selected,
    commandId: ids.commandId,
    localFenceId: ids.localFenceId,
    ...journal,
  };
  db.prepare(
    "INSERT INTO operations_writer_attendance_transitions(shop_id,business_day_id,epoch,device_id,activation_id,command_id,local_fence_id,request_json,state) VALUES(?,?,?,?,?,?,?,?,'PENDING')",
  ).run(
    scope.shopId,
    scope.businessDayId,
    scope.writerEpoch,
    scope.writerDeviceId,
    scope.activationId,
    ids.commandId,
    ids.localFenceId,
    stable(request),
  );
  return readAttendanceTransition(db, scope, ids.commandId)!;
}
function assertOutcome(
  scope: VerifiedWriterEpoch,
  r: AttendanceTransitionRequest,
  o: AttendanceTransitionOutcome,
) {
  if (
    !o ||
    o.shopId !== scope.shopId ||
    o.businessDayId !== scope.businessDayId ||
    o.writerEpoch !== scope.writerEpoch ||
    o.writerDeviceId !== scope.writerDeviceId ||
    o.activationId !== scope.activationId ||
    o.commandId !== r.commandId ||
    o.localFenceId !== r.localFenceId ||
    o.kind !== r.kind ||
    o.journalHighwater !== r.journalHighwater ||
    o.journalDigest !== r.journalDigest
  )
    throw Error('Canonical attendance response scope mismatch.');
  if (o.state === 'ATTENDANCE_REJECTED') {
    if (
      ![
        'ATTENDANCE_REVIEW_REQUIRED',
        'END_DAY_REQUIRED',
        'WAIT_FOR_COMMAND_DRAIN',
        'PRESENCE_SWITCH_REQUIRED',
        'WAIT_FOR_PRESENCE_CONFIRMATION',
        'ATTACH_EXISTING',
      ].includes(o.code)
    )
      throw Error('Unrecognized attendance rejection. Preserve evidence.');
    return;
  }
  if (
    o.state !== 'ATTENDANCE_APPLIED' ||
    o.previousPresenceId !== r.previousPresenceId ||
    o.nextPresenceId !== r.nextPresenceId ||
    !['NONE', 'PRESERVE', 'END_SHIFT'].includes(o.previousDisposition) ||
    (r.kind === 'START_NEXT') !== (o.previousDisposition === 'NONE') ||
    (r.previousWorkerId === null) !== (o.previousSession === null) ||
    (r.targetWorkerId === null) !== (o.nextSession === null) ||
    (r.nextPresenceId === null) !== (o.nextPresenceExpiresAt === null)
  )
    throw Error('Canonical attendance disposition mismatch.');
  const at = instant(o.transitionAt);
  if (o.nextPresenceExpiresAt !== null && instant(o.nextPresenceExpiresAt) <= at)
    throw Error('Canonical attendance presence expiry invalid.');
  for (const s of [o.previousSession, o.nextSession])
    if (
      s &&
      (!id(s.id) ||
        !id(s.deviceId) ||
        s.shopId !== scope.shopId ||
        s.businessDayId !== scope.businessDayId ||
        instant(s.startedAt) > at)
    )
      throw Error('Canonical attendance session scope mismatch.');
  if (
    o.previousSession &&
    (o.previousSession.id !== r.previousSessionId ||
      o.previousSession.workerId !== r.previousWorkerId ||
      (o.previousDisposition === 'END_SHIFT'
        ? o.previousSession.endedAt === null || instant(o.previousSession.endedAt) !== at
        : o.previousSession.endedAt !== null))
  )
    throw Error('Canonical previous attendance mismatch.');
  if (
    o.nextSession &&
    (o.nextSession.workerId !== r.targetWorkerId || o.nextSession.endedAt !== null)
  )
    throw Error('Canonical next attendance mismatch.');
}
function localSession(s: AttendanceTransitionSession): WorkerSession {
  return {
    id: parseEntityId<WorkerSessionId>(s.id),
    shopId: s.shopId,
    businessDayId: s.businessDayId,
    workerId: s.workerId,
    startedAt: instant(s.startedAt),
    endedAt: s.endedAt === null ? null : instant(s.endedAt),
  } as WorkerSession;
}
export function acknowledgeAttendanceTransition(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
  outcome: AttendanceTransitionOutcome,
): AttendanceTransitionOutcome {
  tx(db);
  const old = readAttendanceTransition(db, scope, outcome.commandId);
  if (!old) throw Error('Original durable attendance transition missing.');
  assertOutcome(scope, old.request, outcome);
  if (old.outcome) {
    if (stable(old.outcome) !== stable(outcome))
      throw Error('Attendance response replay conflict.');
    return old.outcome;
  }
  const proof = drainedJournal(db, scope);
  if (
    proof.journalHighwater !== old.request.journalHighwater ||
    proof.journalDigest !== old.request.journalDigest
  )
    throw Error('Attendance barrier journal changed. Preserve evidence.');
  if (outcome.state === 'ATTENDANCE_APPLIED') {
    const previous = outcome.previousSession ? localSession(outcome.previousSession) : null,
      next = outcome.nextSession ? localSession(outcome.nextSession) : null;
    if (previous) {
      const current = currentSession(db, scope, previous.workerId);
      if (
        !current ||
        current.id !== previous.id ||
        current.startedAt !== previous.startedAt ||
        current.endedAt !== null
      )
        throw Error('Previous local attendance conflict.');
    }
    const existing = next ? currentSession(db, scope, next.workerId) : null;
    if (next && existing && stable(existing) !== stable(next))
      throw Error('Next local attendance conflict.');
    if (
      next &&
      !existing &&
      (next.startedAt !== instant(outcome.transitionAt) ||
        outcome.nextSession?.deviceId !== scope.writerDeviceId)
    )
      throw Error('Missing previously started canonical attendance; preserve evidence.');
    const end = previous?.endedAt ? previous : null,
      add = next && !existing ? next : null;
    db.prepare(
      'INSERT INTO operations_writer_attendance_import_scope(singleton,shop_id,business_day_id,epoch,command_id,insert_payload,end_payload,outcome_json) VALUES(1,?,?,?,?,?,?,?)',
    ).run(
      scope.shopId,
      scope.businessDayId,
      scope.writerEpoch,
      outcome.commandId,
      add ? JSON.stringify(add) : null,
      end ? JSON.stringify(end) : null,
      stable(outcome),
    );
    if (end) {
      const changed = db
        .prepare(
          'UPDATE worker_sessions SET ended_at=?,payload_json=? WHERE id=? AND shop_id=? AND business_day_id=? AND ended_at IS NULL',
        )
        .run(end.endedAt, JSON.stringify(end), end.id, scope.shopId, scope.businessDayId);
      if (changed.changes !== 1) throw Error('Attendance end import conflict.');
    }
    if (add)
      db.prepare(
        'INSERT INTO worker_sessions(id,shop_id,business_day_id,worker_id,started_at,ended_at,payload_json) VALUES(?,?,?,?,?,NULL,?)',
      ).run(
        add.id,
        add.shopId,
        add.businessDayId,
        add.workerId,
        add.startedAt,
        JSON.stringify(add),
      );
  } else {
    db.prepare(
      'INSERT INTO operations_writer_attendance_import_scope(singleton,shop_id,business_day_id,epoch,command_id,insert_payload,end_payload,outcome_json) VALUES(1,?,?,?,?,NULL,NULL,?)',
    ).run(scope.shopId, scope.businessDayId, scope.writerEpoch, outcome.commandId, stable(outcome));
  }
  const changed = db
    .prepare(
      "UPDATE operations_writer_attendance_transitions SET state=?,outcome_json=? WHERE shop_id=? AND command_id=? AND state='PENDING'",
    )
    .run(
      outcome.state === 'ATTENDANCE_APPLIED' ? 'APPLIED' : 'REJECTED',
      stable(outcome),
      scope.shopId,
      outcome.commandId,
    );
  if (changed.changes !== 1) throw Error('Attendance ACK conflict.');
  db.prepare('DELETE FROM operations_writer_attendance_import_scope WHERE singleton=1').run();
  return outcome;
}

/** Durable main-process actor projection, not permission to log in. A new boot
 * must authenticate and recover exact secure device presence before use. */
export function readCurrentAttendanceBinding(db: DatabaseSync, scope: VerifiedWriterEpoch) {
  tx(db);
  validateScope(db, scope);
  if (readAttendanceTransition(db, scope)) return { state: 'TRANSITION_PENDING' as const };
  const row = db
    .prepare(
      "SELECT command_id FROM operations_writer_attendance_transitions WHERE shop_id=? AND business_day_id=? AND epoch=? AND state='APPLIED' ORDER BY rowid DESC LIMIT 1",
    )
    .get(scope.shopId, scope.businessDayId, scope.writerEpoch);
  if (!row) return { state: 'INITIAL_ACTIVATION' as const };
  const record = readAttendanceTransition(db, scope, String(row.command_id));
  const outcome = record?.outcome;
  if (!record || outcome?.state !== 'ATTENDANCE_APPLIED')
    throw Error('Canonical attendance binding missing.');
  if (outcome.nextSession === null)
    return { state: 'SIGNED_OUT' as const, commandId: record.request.commandId };
  const local = currentSession(db, scope, outcome.nextSession.workerId);
  if (
    !local ||
    local.id !== outcome.nextSession.id ||
    local.endedAt !== null ||
    local.startedAt !== instant(outcome.nextSession.startedAt) ||
    !outcome.nextPresenceId ||
    !outcome.nextPresenceExpiresAt
  )
    throw Error('Canonical attendance binding conflict.');
  return {
    state: 'CURRENT_ACTOR' as const,
    commandId: record.request.commandId,
    workerId: local.workerId,
    workerSessionId: local.id,
    presenceId: outcome.nextPresenceId,
    presenceExpiresAt: outcome.nextPresenceExpiresAt,
  };
}
