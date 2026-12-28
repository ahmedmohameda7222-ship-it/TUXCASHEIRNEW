/** Dormant schema. No existing application/IPC flow claims an epoch or enters this mode. */
function guardedDayWrites(
  table: string,
  dayColumn: string,
  operations: readonly ('INSERT' | 'UPDATE' | 'DELETE')[],
): string {
  return operations
    .map((operation) => {
      const rows =
        operation === 'INSERT' ? ['NEW'] : operation === 'DELETE' ? ['OLD'] : ['OLD', 'NEW'];
      const unmanaged = rows
        .map(
          (row) =>
            `NOT EXISTS(SELECT 1 FROM operations_writer_state w WHERE w.shop_id=${row}.shop_id AND w.business_day_id=${row}.${dayColumn})`,
        )
        .join(' AND ');
      const authorized = rows
        .map(
          (row) =>
            `EXISTS(SELECT 1 FROM operations_writer_command_scope c JOIN operations_writer_state w ON w.shop_id=c.shop_id AND w.business_day_id=c.business_day_id AND w.epoch=c.epoch WHERE c.shop_id=${row}.shop_id AND c.business_day_id=${row}.${dayColumn} AND w.state IN ('OPEN','CLOSE_PREPARING'))`,
        )
        .join(' AND ');
      return `
CREATE TRIGGER guard_primary_writer_${table}_${operation.toLowerCase()}
BEFORE ${operation} ON ${table}
WHEN NOT ((${unmanaged}) AND NOT EXISTS(SELECT 1 FROM operations_writer_command_scope))
  AND NOT (${authorized})
BEGIN
 SELECT RAISE(ABORT,'Primary writer command required for managed Business Day.');
END;`;
    })
    .join('\n');
}
const immutable = (table: string) => `
CREATE TRIGGER immutable_${table}_update BEFORE UPDATE ON ${table}
BEGIN SELECT RAISE(ABORT,'Immutable primary writer journal evidence.'); END;
CREATE TRIGGER immutable_${table}_delete BEFORE DELETE ON ${table}
BEGIN SELECT RAISE(ABORT,'Immutable primary writer journal evidence.'); END;
`;
export const PRIMARY_WRITER_JOURNAL_SCHEMA = `
CREATE TABLE operations_writer_state (
 shop_id TEXT NOT NULL REFERENCES shops(id),
 business_day_id TEXT NOT NULL REFERENCES business_days(id),
 epoch INTEGER NOT NULL CHECK(epoch BETWEEN 1 AND 9007199254740991),
 writer_device_id TEXT NOT NULL REFERENCES devices(id),
 activation_id TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL CHECK(state IN ('OPEN','CLOSE_PREPARING','FENCED')),
 highwater INTEGER NOT NULL CHECK(highwater BETWEEN 0 AND 1000000),
 journal_digest TEXT NOT NULL CHECK(length(journal_digest)=64 AND journal_digest NOT GLOB '*[^0-9a-f]*'),
 seal_id TEXT UNIQUE,
 local_fence_id TEXT UNIQUE,
 PRIMARY KEY(shop_id,business_day_id,epoch),
 UNIQUE(shop_id,business_day_id),
 CHECK((state='OPEN' AND seal_id IS NULL AND local_fence_id IS NULL)
 OR (state='CLOSE_PREPARING' AND seal_id IS NOT NULL AND local_fence_id IS NULL)
 OR (state='FENCED' AND seal_id IS NOT NULL AND local_fence_id IS NOT NULL))
);
CREATE TRIGGER primary_writer_state_no_reopen BEFORE UPDATE ON operations_writer_state
WHEN OLD.state='FENCED' OR (OLD.state='CLOSE_PREPARING' AND NEW.state='OPEN')
 OR NEW.shop_id<>OLD.shop_id OR NEW.business_day_id<>OLD.business_day_id OR NEW.epoch<>OLD.epoch
 OR NEW.writer_device_id<>OLD.writer_device_id OR NEW.activation_id<>OLD.activation_id
 OR (OLD.seal_id IS NOT NULL AND NEW.seal_id IS NOT OLD.seal_id)
 OR NEW.highwater<OLD.highwater OR NEW.highwater>OLD.highwater+1
 OR (NEW.highwater=OLD.highwater AND NEW.journal_digest<>OLD.journal_digest)
BEGIN SELECT RAISE(ABORT,'Primary writer epoch fence is immutable.'); END;
CREATE TRIGGER primary_writer_state_no_delete BEFORE DELETE ON operations_writer_state
BEGIN SELECT RAISE(ABORT,'Primary writer epoch cannot be deleted.'); END;

CREATE TABLE operations_command_receipts (
 shop_id TEXT NOT NULL,
 business_day_id TEXT NOT NULL,
 epoch INTEGER NOT NULL,
 command_id TEXT NOT NULL,
 source TEXT NOT NULL CHECK(source IN ('LOCAL','SECONDARY')),
 requester_device_id TEXT NOT NULL,
 worker_id TEXT NOT NULL REFERENCES workers(id),
 command_kind TEXT NOT NULL,
 input_digest TEXT NOT NULL CHECK(length(input_digest)=64 AND input_digest NOT GLOB '*[^0-9a-f]*'),
 server_input_digest TEXT CHECK(server_input_digest IS NULL OR (length(server_input_digest)=64 AND server_input_digest NOT GLOB '*[^0-9a-f]*')),
 outcome_json TEXT NOT NULL CHECK(json_valid(outcome_json)),
 PRIMARY KEY(shop_id,business_day_id,command_id),
 UNIQUE(shop_id,business_day_id,epoch,command_id),
 FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch)
);

-- Exists only inside BEGIN IMMEDIATE of the primary command. It never survives
-- successful commit or a crash/rollback. Separate connections cannot see it.
CREATE TABLE operations_writer_command_scope (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 shop_id TEXT NOT NULL,
 business_day_id TEXT NOT NULL,
 epoch INTEGER NOT NULL,
 command_id TEXT NOT NULL,
 source TEXT NOT NULL CHECK(source IN ('LOCAL','SECONDARY')),
 requester_device_id TEXT NOT NULL,
 worker_id TEXT NOT NULL REFERENCES workers(id),
 command_kind TEXT NOT NULL,
 input_digest TEXT NOT NULL CHECK(length(input_digest)=64 AND input_digest NOT GLOB '*[^0-9a-f]*'),
 server_input_digest TEXT,
 expected_order_revision INTEGER,
 expected_configuration_version INTEGER,
 FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch)
);

CREATE TABLE operations_writer_journal (
 shop_id TEXT NOT NULL,
 business_day_id TEXT NOT NULL,
 epoch INTEGER NOT NULL,
 writer_sequence INTEGER NOT NULL CHECK(writer_sequence BETWEEN 1 AND 1000000),
 event_id TEXT NOT NULL UNIQUE REFERENCES outbox_events(id),
 command_id TEXT NOT NULL,
 payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB '*[^0-9a-f]*'),
 chain_digest TEXT NOT NULL CHECK(length(chain_digest)=64 AND chain_digest NOT GLOB '*[^0-9a-f]*'),
 envelope_json TEXT NOT NULL CHECK(json_valid(envelope_json)),
 PRIMARY KEY(shop_id,business_day_id,epoch,writer_sequence),
 FOREIGN KEY(shop_id,business_day_id,epoch,command_id)
   REFERENCES operations_command_receipts(shop_id,business_day_id,epoch,command_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX idx_primary_writer_journal_command
ON operations_writer_journal(shop_id,business_day_id,epoch,command_id);
${immutable('operations_command_receipts')}
${immutable('operations_writer_journal')}
${guardedDayWrites('business_days', 'id', ['INSERT', 'UPDATE', 'DELETE'])}
${guardedDayWrites('orders', 'business_day_id', ['INSERT', 'UPDATE', 'DELETE'])}
${guardedDayWrites('expenses', 'business_day_id', ['INSERT', 'UPDATE', 'DELETE'])}
${guardedDayWrites('inventory_movements', 'business_day_id', ['INSERT', 'UPDATE', 'DELETE'])}
${guardedDayWrites('reconciliations', 'business_day_id', ['INSERT', 'UPDATE', 'DELETE'])}
${guardedDayWrites('worker_sessions', 'business_day_id', ['INSERT', 'UPDATE', 'DELETE'])}
${guardedDayWrites('audit_events', 'business_day_id', ['INSERT', 'UPDATE', 'DELETE'])}
${guardedDayWrites('outbox_events', 'business_day_id', ['INSERT'])}

-- Authoritative close/import requires a separate protocol, deliberately absent here.
CREATE TRIGGER primary_writer_no_local_close BEFORE UPDATE OF status ON business_days
WHEN NEW.status='CLOSED' AND EXISTS(SELECT 1 FROM operations_writer_state w WHERE w.shop_id=OLD.shop_id AND w.business_day_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'Primary writer close authority is not integrated.'); END;
`;

/** Strict remote-close proof is distinct from the earlier journal-only fence. */
export const REMOTE_CLOSE_PROOF_SCHEMA = `
CREATE TABLE operations_writer_remote_close_proofs (
 shop_id TEXT NOT NULL, business_day_id TEXT NOT NULL, epoch INTEGER NOT NULL,
 seal_id TEXT NOT NULL UNIQUE, local_fence_id TEXT NOT NULL UNIQUE,
 highwater INTEGER NOT NULL CHECK(highwater BETWEEN 0 AND 1000000),
 journal_digest TEXT NOT NULL CHECK(length(journal_digest)=64 AND journal_digest NOT GLOB '*[^0-9a-f]*'),
 drafts_resolved INTEGER NOT NULL CHECK(drafts_resolved=1),
 PRIMARY KEY(shop_id,business_day_id,epoch),
 FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch)
);
${immutable('operations_writer_remote_close_proofs')}
`;

/** Durable negative result, distinct from an economic command/journal receipt. */
export const PRIMARY_REJECTION_SCHEMA = `
CREATE TABLE operations_writer_negative_receipts (
 shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,
 command_id TEXT NOT NULL,rejection_id TEXT NOT NULL UNIQUE,
 worker_id TEXT NOT NULL,requester_device_id TEXT NOT NULL,command_kind TEXT NOT NULL CHECK(command_kind='PLACE_ORDER'),
 input_digest TEXT NOT NULL CHECK(length(input_digest)=64 AND input_digest NOT GLOB '*[^0-9a-f]*'),
 server_input_digest TEXT NOT NULL CHECK(length(server_input_digest)=64 AND server_input_digest NOT GLOB '*[^0-9a-f]*'),
 reason TEXT NOT NULL CHECK(reason IN ('VALIDATION_FAILED','STALE_CONFIGURATION','STOCK_UNAVAILABLE','BUSINESS_DAY_RECOVERY_REQUIRED','WORKER_NOT_AUTHORIZED')),
 acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged IN (0,1)),
 PRIMARY KEY(shop_id,business_day_id,command_id),
 FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch)
);
CREATE TRIGGER primary_negative_receipt_no_delete BEFORE DELETE ON operations_writer_negative_receipts
BEGIN SELECT RAISE(ABORT,'Primary negative receipt is immutable.'); END;
CREATE TRIGGER primary_negative_receipt_only_ack BEFORE UPDATE ON operations_writer_negative_receipts
WHEN OLD.acknowledged<>0 OR NEW.acknowledged<>1 OR NEW.shop_id<>OLD.shop_id OR NEW.business_day_id<>OLD.business_day_id OR NEW.epoch<>OLD.epoch OR NEW.command_id<>OLD.command_id OR NEW.rejection_id<>OLD.rejection_id OR NEW.worker_id<>OLD.worker_id OR NEW.requester_device_id<>OLD.requester_device_id OR NEW.command_kind<>OLD.command_kind OR NEW.input_digest<>OLD.input_digest OR NEW.server_input_digest<>OLD.server_input_digest OR NEW.reason<>OLD.reason
BEGIN SELECT RAISE(ABORT,'Primary negative receipt identity is immutable.'); END;
`;

/** A local offline POS draft is never reconstructed from the result. */
export const PRIMARY_LOCAL_INTENT_SCHEMA = `
CREATE TABLE operations_writer_local_intents (
 shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,command_id TEXT NOT NULL,
 input_json TEXT NOT NULL CHECK(json_valid(input_json)),expected_order_revision INTEGER,expected_configuration_version INTEGER,
 PRIMARY KEY(shop_id,business_day_id,epoch,command_id),
 FOREIGN KEY(shop_id,business_day_id,epoch,command_id) REFERENCES operations_command_receipts(shop_id,business_day_id,epoch,command_id)
);
${immutable('operations_writer_local_intents')}
`;

/** A prepared opening has no runtime authority. Its exact durable request can
 * recover a lost server response, but cannot enable normal local mutations. */
export const PRIMARY_OPEN_PREPARATION_SCHEMA = `
CREATE TABLE operations_writer_open_intents (
 shop_id TEXT PRIMARY KEY,device_id TEXT NOT NULL,worker_id TEXT NOT NULL,activation_id TEXT NOT NULL UNIQUE,hydration_id TEXT NOT NULL UNIQUE
);
CREATE TABLE operations_writer_open_hydrations (
 shop_id TEXT PRIMARY KEY,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,activation_id TEXT NOT NULL UNIQUE,hydration_id TEXT NOT NULL UNIQUE,
 worker_id TEXT NOT NULL,configuration_version INTEGER NOT NULL,started_at TEXT NOT NULL,genesis_digest TEXT NOT NULL CHECK(length(genesis_digest)=64 AND genesis_digest NOT GLOB '*[^0-9a-f]*'),
 FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch)
);
${immutable('operations_writer_open_intents')}
${immutable('operations_writer_open_hydrations')}
`;

export const PRIMARY_STOCK_BASELINE_SCHEMA = `
CREATE TABLE operations_writer_stock_baselines (
 shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,activation_id TEXT NOT NULL,proof_id TEXT PRIMARY KEY,
 watermark TEXT NOT NULL,movement_count INTEGER NOT NULL,item_count INTEGER NOT NULL,digest TEXT NOT NULL,
 UNIQUE(shop_id,business_day_id,epoch,watermark,digest),FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch)
);
${immutable('operations_writer_stock_baselines')}
`;

export const PRIMARY_INITIAL_ATTENDANCE_SCHEMA = `
CREATE TABLE operations_writer_initial_attendance_requests (
 shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,activation_id TEXT NOT NULL,stock_proof_id TEXT NOT NULL,configuration_version INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('PENDING','STALE')),
 PRIMARY KEY(shop_id,business_day_id,stock_proof_id,configuration_version),FOREIGN KEY(stock_proof_id) REFERENCES operations_writer_stock_baselines(proof_id)
);
CREATE UNIQUE INDEX one_pending_initial_attendance ON operations_writer_initial_attendance_requests(shop_id,business_day_id) WHERE state='PENDING';
CREATE TRIGGER prepared_attendance_request_no_delete BEFORE DELETE ON operations_writer_initial_attendance_requests BEGIN SELECT RAISE(ABORT,'Initial attendance request immutable.');END;
CREATE TRIGGER prepared_attendance_request_only_stale BEFORE UPDATE ON operations_writer_initial_attendance_requests WHEN OLD.state<>'PENDING' OR NEW.state<>'STALE' OR OLD.shop_id<>NEW.shop_id OR OLD.business_day_id<>NEW.business_day_id OR OLD.epoch<>NEW.epoch OR OLD.activation_id<>NEW.activation_id OR OLD.stock_proof_id<>NEW.stock_proof_id OR OLD.configuration_version<>NEW.configuration_version BEGIN SELECT RAISE(ABORT,'Initial attendance request immutable.');END;
CREATE TABLE operations_writer_initial_attendance_scope (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,worker_id TEXT NOT NULL,worker_session_id TEXT NOT NULL,started_at TEXT NOT NULL
);
CREATE TABLE operations_writer_initial_attendance (
 shop_id TEXT PRIMARY KEY,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,activation_id TEXT NOT NULL,worker_id TEXT NOT NULL,worker_session_id TEXT NOT NULL UNIQUE,
 stock_proof_id TEXT NOT NULL,configuration_version INTEGER NOT NULL,started_at TEXT NOT NULL,digest TEXT NOT NULL
);
${immutable('operations_writer_initial_attendance')}
DROP TRIGGER guard_primary_writer_worker_sessions_insert;
CREATE TRIGGER guard_primary_writer_worker_sessions_insert BEFORE INSERT ON worker_sessions
WHEN NOT ((NOT EXISTS(SELECT 1 FROM operations_writer_state w WHERE w.shop_id=NEW.shop_id AND w.business_day_id=NEW.business_day_id)) AND NOT EXISTS(SELECT 1 FROM operations_writer_command_scope))
 AND NOT (EXISTS(SELECT 1 FROM operations_writer_command_scope c JOIN operations_writer_state w ON w.shop_id=c.shop_id AND w.business_day_id=c.business_day_id AND w.epoch=c.epoch WHERE c.shop_id=NEW.shop_id AND c.business_day_id=NEW.business_day_id AND w.state IN ('OPEN','CLOSE_PREPARING')))
 AND NOT (EXISTS(SELECT 1 FROM operations_writer_initial_attendance_scope a JOIN operations_writer_open_hydrations h ON a.shop_id=h.shop_id AND a.business_day_id=h.business_day_id WHERE a.shop_id=NEW.shop_id AND a.business_day_id=NEW.business_day_id AND a.worker_id=NEW.worker_id AND a.worker_session_id=NEW.id AND a.started_at=NEW.started_at AND NEW.ended_at IS NULL))
BEGIN SELECT RAISE(ABORT,'Primary writer command required for managed Business Day.');END;
`;

export const PRIMARY_CLOCK_ANCHOR_SCHEMA = `
CREATE TABLE operations_writer_clock_anchors (
 shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,activation_id TEXT NOT NULL,boot_identity TEXT NOT NULL,
 server_now TEXT NOT NULL,started_at TEXT NOT NULL,sent_monotonic_ms INTEGER NOT NULL,received_monotonic_ms INTEGER NOT NULL,
 PRIMARY KEY(shop_id,business_day_id,epoch,boot_identity,received_monotonic_ms,server_now),FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch)
);
${immutable('operations_writer_clock_anchors')}
`;

/** Retain every completed opening. A new day is permitted only after exact
 * canonical close proof was imported locally, never by deleting old intent. */
export const PRIMARY_MANAGED_CLOSE_HISTORY_SCHEMA = `
DROP TRIGGER guard_primary_writer_worker_sessions_insert;
ALTER TABLE operations_writer_open_intents RENAME TO operations_writer_open_intents_v27;
ALTER TABLE operations_writer_open_hydrations RENAME TO operations_writer_open_hydrations_v27;
ALTER TABLE operations_writer_initial_attendance RENAME TO operations_writer_initial_attendance_v29;
CREATE TABLE operations_writer_open_intents (
 shop_id TEXT NOT NULL,device_id TEXT NOT NULL,worker_id TEXT NOT NULL,activation_id TEXT PRIMARY KEY,hydration_id TEXT NOT NULL UNIQUE
);
CREATE TABLE operations_writer_open_hydrations (
 shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,activation_id TEXT NOT NULL UNIQUE,hydration_id TEXT NOT NULL UNIQUE,
 worker_id TEXT NOT NULL,configuration_version INTEGER NOT NULL,started_at TEXT NOT NULL,genesis_digest TEXT NOT NULL CHECK(length(genesis_digest)=64 AND genesis_digest NOT GLOB '*[^0-9a-f]*'),
 PRIMARY KEY(shop_id,business_day_id),FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch)
);
CREATE TABLE operations_writer_initial_attendance (
 shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,activation_id TEXT NOT NULL UNIQUE,worker_id TEXT NOT NULL,worker_session_id TEXT NOT NULL UNIQUE,
 stock_proof_id TEXT NOT NULL,configuration_version INTEGER NOT NULL,started_at TEXT NOT NULL,digest TEXT NOT NULL,
 PRIMARY KEY(shop_id,business_day_id)
);
INSERT INTO operations_writer_open_intents SELECT * FROM operations_writer_open_intents_v27;
INSERT INTO operations_writer_open_hydrations SELECT * FROM operations_writer_open_hydrations_v27;
INSERT INTO operations_writer_initial_attendance SELECT * FROM operations_writer_initial_attendance_v29;
DROP TABLE operations_writer_initial_attendance_v29;
DROP TABLE operations_writer_open_hydrations_v27;
DROP TABLE operations_writer_open_intents_v27;
${immutable('operations_writer_open_intents')}
${immutable('operations_writer_open_hydrations')}
${immutable('operations_writer_initial_attendance')}
CREATE TABLE operations_writer_canonical_close_acks (
 shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,activation_id TEXT NOT NULL UNIQUE,
 seal_id TEXT NOT NULL UNIQUE,local_fence_id TEXT NOT NULL UNIQUE,highwater INTEGER NOT NULL,journal_digest TEXT NOT NULL,
 outcome_json TEXT NOT NULL,PRIMARY KEY(shop_id,business_day_id),
 FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch)
);
${immutable('operations_writer_canonical_close_acks')}
CREATE TABLE operations_writer_canonical_close_scope (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,
 reconciliation_id TEXT NOT NULL,worker_id TEXT NOT NULL,ended_at TEXT NOT NULL
);
CREATE TRIGGER guard_primary_writer_worker_sessions_insert BEFORE INSERT ON worker_sessions
WHEN NOT ((NOT EXISTS(SELECT 1 FROM operations_writer_state w WHERE w.shop_id=NEW.shop_id AND w.business_day_id=NEW.business_day_id)) AND NOT EXISTS(SELECT 1 FROM operations_writer_command_scope))
 AND NOT (EXISTS(SELECT 1 FROM operations_writer_command_scope c JOIN operations_writer_state w ON w.shop_id=c.shop_id AND w.business_day_id=c.business_day_id AND w.epoch=c.epoch WHERE c.shop_id=NEW.shop_id AND c.business_day_id=NEW.business_day_id AND w.state IN ('OPEN','CLOSE_PREPARING')))
 AND NOT (EXISTS(SELECT 1 FROM operations_writer_initial_attendance_scope a JOIN operations_writer_open_hydrations h ON a.shop_id=h.shop_id AND a.business_day_id=h.business_day_id WHERE a.shop_id=NEW.shop_id AND a.business_day_id=NEW.business_day_id AND a.worker_id=NEW.worker_id AND a.worker_session_id=NEW.id AND a.started_at=NEW.started_at AND NEW.ended_at IS NULL))
BEGIN SELECT RAISE(ABORT,'Primary writer command required for managed Business Day.');END;
DROP TRIGGER primary_writer_no_local_close;
CREATE TRIGGER primary_writer_no_local_close BEFORE UPDATE OF status ON business_days
WHEN NEW.status='CLOSED' AND EXISTS(SELECT 1 FROM operations_writer_state w WHERE w.shop_id=OLD.shop_id AND w.business_day_id=OLD.id)
 AND NOT EXISTS(SELECT 1 FROM operations_writer_canonical_close_scope c JOIN operations_writer_state w ON c.shop_id=w.shop_id AND c.business_day_id=w.business_day_id AND c.epoch=w.epoch WHERE w.state='FENCED' AND c.shop_id=OLD.shop_id AND c.business_day_id=OLD.id AND c.ended_at=NEW.ended_at AND c.worker_id=NEW.ended_by_worker_id AND OLD.status='OPEN')
BEGIN SELECT RAISE(ABORT,'Primary writer close authority is not integrated.'); END;
DROP TRIGGER guard_primary_writer_business_days_update;
DROP TRIGGER guard_primary_writer_worker_sessions_update;
DROP TRIGGER guard_primary_writer_reconciliations_insert;
${guardedDayWrites('business_days', 'id', ['UPDATE']).replace('BEGIN\n SELECT RAISE', "AND NOT (EXISTS(SELECT 1 FROM operations_writer_canonical_close_scope c JOIN operations_writer_state w ON c.shop_id=w.shop_id AND c.business_day_id=w.business_day_id AND c.epoch=w.epoch WHERE w.state='FENCED' AND c.shop_id=OLD.shop_id AND c.business_day_id=OLD.id AND NEW.id=OLD.id AND NEW.shop_id=OLD.shop_id AND OLD.status='OPEN' AND NEW.status='CLOSED' AND NEW.ended_at=c.ended_at AND NEW.ended_by_worker_id=c.worker_id AND NEW.started_at=OLD.started_at AND NEW.started_by_worker_id=OLD.started_by_worker_id AND NEW.last_allocated_display_order_no=OLD.last_allocated_display_order_no))\nBEGIN\n SELECT RAISE")}
${guardedDayWrites('worker_sessions', 'business_day_id', ['UPDATE']).replace('BEGIN\n SELECT RAISE', "AND NOT (EXISTS(SELECT 1 FROM operations_writer_canonical_close_scope c JOIN operations_writer_state w ON c.shop_id=w.shop_id AND c.business_day_id=w.business_day_id AND c.epoch=w.epoch WHERE w.state='FENCED' AND c.shop_id=OLD.shop_id AND c.business_day_id=OLD.business_day_id AND NEW.shop_id=OLD.shop_id AND NEW.business_day_id=OLD.business_day_id AND NEW.id=OLD.id AND NEW.worker_id=OLD.worker_id AND NEW.started_at=OLD.started_at AND OLD.ended_at IS NULL AND NEW.ended_at=c.ended_at))\nBEGIN\n SELECT RAISE")}
${guardedDayWrites('reconciliations', 'business_day_id', ['INSERT']).replace('BEGIN\n SELECT RAISE', "AND NOT (EXISTS(SELECT 1 FROM operations_writer_canonical_close_scope c JOIN operations_writer_state w ON c.shop_id=w.shop_id AND c.business_day_id=w.business_day_id AND c.epoch=w.epoch WHERE w.state='FENCED' AND c.shop_id=NEW.shop_id AND c.business_day_id=NEW.business_day_id AND c.reconciliation_id=NEW.id AND c.worker_id=NEW.created_by_worker_id AND c.ended_at=NEW.created_at))\nBEGIN\n SELECT RAISE")}
`;

/** Reservation-only attendance and exact final activation receipt. */
export const PRIMARY_RESERVED_ACTIVATION_SCHEMA = `
ALTER TABLE operations_writer_initial_attendance ADD COLUMN reservation_only INTEGER NOT NULL DEFAULT 0 CHECK(reservation_only IN (0,1));
CREATE TABLE operations_writer_activation_preflights (
 shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,activation_id TEXT NOT NULL,attempt_id TEXT PRIMARY KEY,
 proof_digest TEXT NOT NULL,proof_json TEXT NOT NULL CHECK(json_valid(proof_json)),
 FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch)
);
${immutable('operations_writer_activation_preflights')}
CREATE TABLE operations_writer_activation_acks (
 shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,activation_id TEXT NOT NULL UNIQUE,attempt_id TEXT NOT NULL UNIQUE,
 worker_session_id TEXT NOT NULL UNIQUE,outcome_json TEXT NOT NULL CHECK(json_valid(outcome_json)),
 PRIMARY KEY(shop_id,business_day_id),FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch),FOREIGN KEY(attempt_id) REFERENCES operations_writer_activation_preflights(attempt_id)
);
${immutable('operations_writer_activation_acks')}
`;

/** Prepare before either network activation request; exact attempt remains
 * durable across timeout and restart. Only authenticated definite stale reply
 * can permit another attempt. */
export const PRIMARY_ACTIVATION_INTENT_SCHEMA = `
CREATE TABLE operations_writer_activation_intents (
 shop_id TEXT NOT NULL,business_day_id TEXT NOT NULL,epoch INTEGER NOT NULL,activation_id TEXT NOT NULL,attempt_id TEXT PRIMARY KEY,
 intent_json TEXT NOT NULL CHECK(json_valid(intent_json)),state TEXT NOT NULL CHECK(state IN ('PENDING','STALE')),
 FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch)
);
CREATE UNIQUE INDEX one_pending_primary_activation ON operations_writer_activation_intents(activation_id) WHERE state='PENDING';
CREATE TRIGGER primary_activation_intent_no_delete BEFORE DELETE ON operations_writer_activation_intents BEGIN SELECT RAISE(ABORT,'Preserve activation intent.');END;
CREATE TRIGGER primary_activation_intent_only_stale BEFORE UPDATE ON operations_writer_activation_intents WHEN OLD.state<>'PENDING' OR NEW.state<>'STALE' OR OLD.shop_id<>NEW.shop_id OR OLD.business_day_id<>NEW.business_day_id OR OLD.epoch<>NEW.epoch OR OLD.activation_id<>NEW.activation_id OR OLD.attempt_id<>NEW.attempt_id OR OLD.intent_json<>NEW.intent_json OR EXISTS(SELECT 1 FROM operations_writer_activation_acks a WHERE a.activation_id=OLD.activation_id) BEGIN SELECT RAISE(ABORT,'Activation intent immutable.');END;
`;

/** Expand the staged negative-receipt kind check without losing old evidence. */
export const PRIMARY_SECONDARY_NEGATIVE_TRANSITIONS_SCHEMA=`
DROP TRIGGER primary_negative_receipt_no_delete;
DROP TRIGGER primary_negative_receipt_only_ack;
ALTER TABLE operations_writer_negative_receipts RENAME TO operations_writer_negative_receipts_prior;
${PRIMARY_REJECTION_SCHEMA.replace("CHECK(command_kind='PLACE_ORDER')","CHECK(command_kind IN ('PLACE_ORDER','READY_FOR_PICKUP','MARK_DONE'))")}
INSERT INTO operations_writer_negative_receipts SELECT * FROM operations_writer_negative_receipts_prior;
DROP TABLE operations_writer_negative_receipts_prior;
`;
