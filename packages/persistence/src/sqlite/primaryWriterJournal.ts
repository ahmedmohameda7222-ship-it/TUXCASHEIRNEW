import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  toOperationsSyncEnvelopeV1,
  parseOrderDraft,
  hasMeaningfulOrderDraft,
  type BusinessDayId,
  type DeviceId,
  type JsonValue,
  type OperationsSyncEnvelopeV1,
  type OperationsSyncPayloadV1,
  type OutboxEvent,
  type ShopId,
  type WorkerId,
} from '@tux/domain';

/**
 * Private, dormant transactional foundation. An authenticated adapter must
 * verify the epoch/activation, worker presence, command payload, revisions and
 * its explicit domain handler before calling these functions. This is neither
 * an RPC nor an End Day authorization, and has no current application caller.
 */
export interface VerifiedWriterEpoch {
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId;
  readonly writerDeviceId: DeviceId;
  readonly writerEpoch: number;
  readonly activationId: string;
}

const COMMAND_EVENTS = {
  PLACE_ORDER: 'ORDER_PLACED',
  ACCEPT_ONLINE_ORDER: 'ORDER_PLACED',
  READY_FOR_PICKUP: 'ORDER_READY_FOR_PICKUP',
  DISPATCH_DELIVERY: 'ORDER_DISPATCHED',
  MARK_DONE: 'ORDER_MARKED_DONE',
  UNDO_DONE: 'ORDER_DONE_UNDONE',
  CANCEL_ORDER: 'ORDER_CANCELLED',
  RETURN_DELIVERY: 'DELIVERY_RETURNED',
  RECORD_EXPENSE: 'EXPENSE_CREATED',
  EDIT_EXPENSE: 'EXPENSE_EDITED',
  DELETE_EXPENSE: 'EXPENSE_DELETED',
  RECORD_STOCK: 'INVENTORY_MOVEMENT_RECORDED',
  START_BUSINESS_DAY: 'BUSINESS_DAY_STARTED',
  SIGN_IN: 'WORKER_SIGNED_IN',
  SWITCH_WORKER: 'WORKER_SWITCHED',
  SIGN_OUT: 'WORKER_SIGNED_OUT',
} as const;
type CommandKind = keyof typeof COMMAND_EVENTS;
const SECONDARY_KINDS = new Set<CommandKind>([
  'PLACE_ORDER',
  'ACCEPT_ONLINE_ORDER',
  'READY_FOR_PICKUP',
  'DISPATCH_DELIVERY',
  'MARK_DONE',
  'UNDO_DONE',
  'CANCEL_ORDER',
  'RETURN_DELIVERY',
]);
const CLOSING_KINDS = new Set<CommandKind>([
  'READY_FOR_PICKUP',
  'DISPATCH_DELIVERY',
  'MARK_DONE',
  'CANCEL_ORDER',
  'RETURN_DELIVERY',
]);
export interface VerifiedPrimaryCommand extends VerifiedWriterEpoch {
  readonly commandId: string;
  readonly kind: CommandKind;
  readonly source: 'LOCAL' | 'SECONDARY';
  readonly requesterDeviceId: DeviceId;
  readonly workerId: WorkerId;
  readonly input: JsonValue;
  /** PostgreSQL jsonb::text digest from authenticated broker. It is not the local stable JSON digest. */
  readonly serverInputDigest: string | null;
  readonly expectedOrderRevision: number | null;
  readonly expectedConfigurationVersion: number | null;
}
export interface PrimaryJournalEnvelope extends OperationsSyncEnvelopeV1 {
  readonly writerProtocolVersion: 1;
  readonly writerEpoch: number;
  readonly writerSequence: number;
  readonly writerDeviceId: DeviceId;
  readonly secondaryCommandId?: string;
}
interface JournalReceipt {
  readonly eventId: string;
  readonly writerSequence: number;
  readonly payloadDigest: string;
}
export interface PrimaryCommandOutcome {
  readonly status: 'COMMITTED_LOCALLY' | 'REPLAYED_LOCALLY';
  readonly outcome: JsonValue;
  readonly receipts: readonly JournalReceipt[];
}
export interface LocalJournalFence {
  readonly writerEpoch: number;
  readonly sealId: string;
  readonly localFenceId: string;
  readonly highwater: number;
  readonly journalDigest: string;
}
export interface StrictRemoteCloseProof extends LocalJournalFence {
  readonly draftsResolved: true;
}
type WriterRow = {
  shop_id: ShopId;
  business_day_id: BusinessDayId;
  epoch: number;
  writer_device_id: DeviceId;
  activation_id: string;
  state: 'OPEN' | 'CLOSE_PREPARING' | 'FENCED';
  highwater: number;
  journal_digest: string;
  seal_id: string | null;
  local_fence_id: string | null;
};
type CommandScope = {
  shop_id: ShopId;
  business_day_id: BusinessDayId;
  epoch: number;
  command_id: string;
  source: 'LOCAL' | 'SECONDARY';
  requester_device_id: DeviceId;
  worker_id: WorkerId;
  command_kind: CommandKind;
  input_digest: string;
  server_input_digest: string | null;
  expected_order_revision: number | null;
  expected_configuration_version: number | null;
};
type JournalRow = {
  shop_id: ShopId;
  business_day_id: BusinessDayId;
  epoch: number;
  writer_sequence: number;
  event_id: string;
  command_id: string;
  payload_digest: string;
  chain_digest: string;
  envelope_json: string;
};
type StoredCommand = {
  epoch: number;
  source: string;
  requester_device_id: string;
  worker_id: string;
  command_kind: string;
  input_digest: string;
  server_input_digest: string | null;
  outcome_json: string;
};
type OutboxJournalRow = JournalRow & {
  outbox_payload: string;
  outbox_id: string;
  outbox_shop: string;
  outbox_day: string;
  outbox_type: string;
  outbox_aggregate_type: string;
  outbox_aggregate_id: string;
  outbox_revision: number | null;
  outbox_key: string;
  outbox_version: number;
  outbox_created_at: string;
};
const SHA = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const MAX_SEQUENCE = 1_000_000;
const MAX_JSON_BYTES = 32_768;
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

/** Same canonical UTF-8 stable JSON as the existing authenticated Edge envelope hash. */
function stableJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + Array.from(value, stableJson).join(',') + ']';
  if (
    value === null ||
    typeof value !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new Error('Primary writer requires exact JSON values.');
  const o = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(o)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + stableJson(o[key]))
      .join(',') +
    '}'
  );
}
function boundedJson(value: unknown): string {
  const result = stableJson(value);
  if (Buffer.byteLength(result, 'utf8') > MAX_JSON_BYTES)
    throw new Error('Primary writer command or outcome is too large.');
  return result;
}
function assertTransaction(db: DatabaseSync) {
  if (!db.isTransaction)
    throw new Error('Primary writer requires the same SQLite transaction as domain mutations.');
}
function uuid(value: string) {
  if (typeof value !== 'string' || !UUID.test(value))
    throw new Error('Primary writer requires a canonical UUID.');
}
function validateEpoch(scope: VerifiedWriterEpoch) {
  for (const id of [scope.shopId, scope.businessDayId, scope.writerDeviceId, scope.activationId])
    uuid(id);
  if (!Number.isSafeInteger(scope.writerEpoch) || scope.writerEpoch < 1)
    throw new Error('Invalid primary writer epoch.');
}
export function primaryJournalGenesis(scope: VerifiedWriterEpoch): string {
  return sha(
    'TUX_OPS_JOURNAL_V1:' + scope.shopId + ':' + scope.businessDayId + ':' + scope.writerEpoch,
  );
}
export function advancePrimaryJournalDigest(
  previous: string,
  sequence: number,
  eventId: string,
  payloadDigest: string,
): string {
  if (
    !SHA.test(previous) ||
    !SHA.test(payloadDigest) ||
    !UUID.test(eventId) ||
    !Number.isSafeInteger(sequence) ||
    sequence < 1 ||
    sequence > MAX_SEQUENCE
  )
    throw new Error('Primary writer journal digest inputs are invalid.');
  return sha(
    Buffer.concat([
      Buffer.from(previous, 'hex'),
      Buffer.from(sequence + ':' + eventId + ':' + payloadDigest, 'utf8'),
    ]),
  );
}
function writer(db: DatabaseSync, shopId: ShopId, dayId: BusinessDayId): WriterRow | undefined {
  return db
    .prepare('SELECT * FROM operations_writer_state WHERE shop_id=? AND business_day_id=?')
    .get(shopId, dayId) as WriterRow | undefined;
}
function requireWriter(db: DatabaseSync, scope: VerifiedWriterEpoch): WriterRow {
  validateEpoch(scope);
  const w = writer(db, scope.shopId, scope.businessDayId);
  if (
    !w ||
    w.epoch !== scope.writerEpoch ||
    w.writer_device_id !== scope.writerDeviceId ||
    w.activation_id !== scope.activationId
  )
    throw new Error(
      'Primary writer epoch, device or activation conflict. Preserve local evidence.',
    );
  return w;
}
function commandScope(db: DatabaseSync): CommandScope | undefined {
  return db.prepare('SELECT * FROM operations_writer_command_scope WHERE singleton=1').get() as
    CommandScope | undefined;
}
function assertNoScope(db: DatabaseSync) {
  if (commandScope(db))
    throw new Error('Primary writer command context was not cleared. Preserve local evidence.');
}
function assertOpenDay(db: DatabaseSync, scope: VerifiedWriterEpoch) {
  if (
    !db
      .prepare("SELECT 1 FROM business_days WHERE id=? AND shop_id=? AND status='OPEN'")
      .get(scope.businessDayId, scope.shopId)
  )
    throw new Error('Primary writer Business Day is not open.');
}
export function readVerifiedWriterState(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
): WriterRow['state'] {
  assertTransaction(db);
  assertNoScope(db);
  assertOpenDay(db, scope);
  return requireWriter(db, scope).state;
}
export function persistWriterEpoch(db: DatabaseSync, scope: VerifiedWriterEpoch): void {
  assertTransaction(db);
  validateEpoch(scope);
  assertNoScope(db);
  if (writer(db, scope.shopId, scope.businessDayId)) {
    requireWriter(db, scope);
    return;
  }
  assertOpenDay(db, scope);
  if (
    !db
      .prepare('SELECT 1 FROM devices WHERE id=? AND shop_id=? AND active=1')
      .get(scope.writerDeviceId, scope.shopId)
  )
    throw new Error('Primary writer device is not active in this shop.');
  // Never synthesize an empty journal over a legacy day or imported business facts.
  for (const table of [
    'outbox_events',
    'orders',
    'expenses',
    'inventory_movements',
    'reconciliations',
    'worker_sessions',
    'audit_events',
  ])
    if (
      db
        .prepare(`SELECT 1 FROM ${table} WHERE shop_id=? AND business_day_id=? LIMIT 1`)
        .get(scope.shopId, scope.businessDayId)
    )
      throw new Error(
        'Existing Business Day history requires recovery, not an empty writer journal.',
      );
  db.prepare(
    "INSERT INTO operations_writer_state(shop_id,business_day_id,epoch,writer_device_id,activation_id,state,highwater,journal_digest) VALUES(?,?,?,?,?,'OPEN',0,?)",
  ).run(
    scope.shopId,
    scope.businessDayId,
    scope.writerEpoch,
    scope.writerDeviceId,
    scope.activationId,
    primaryJournalGenesis(scope),
  );
}

function validateCommand(c: VerifiedPrimaryCommand): string {
  validateEpoch(c);
  for (const id of [c.commandId, c.requesterDeviceId, c.workerId]) uuid(id);
  if (!Object.hasOwn(COMMAND_EVENTS, c.kind) || !['LOCAL', 'SECONDARY'].includes(c.source))
    throw new Error('Unknown primary writer command.');
  if (
    (c.expectedOrderRevision !== null &&
      (!Number.isSafeInteger(c.expectedOrderRevision) || c.expectedOrderRevision < 0)) ||
    (c.expectedConfigurationVersion !== null &&
      (!Number.isSafeInteger(c.expectedConfigurationVersion) || c.expectedConfigurationVersion < 1))
  )
    throw new Error('Invalid primary writer command revision.');
  if (c.source === 'SECONDARY') {
    if (
      !SECONDARY_KINDS.has(c.kind) ||
      c.input === null ||
      typeof c.input !== 'object' ||
      Array.isArray(c.input) ||
      c.serverInputDigest === null ||
      !SHA.test(c.serverInputDigest) ||
      (['PLACE_ORDER', 'ACCEPT_ONLINE_ORDER'].includes(c.kind)
        ? c.expectedConfigurationVersion === null || c.expectedOrderRevision !== null
        : c.expectedOrderRevision === null)
    )
      throw new Error('Invalid authenticated secondary command.');
  } else if (c.requesterDeviceId !== c.writerDeviceId || c.serverInputDigest !== null)
    throw new Error('Invalid local primary command identity.');
  return sha(
    boundedJson({
      kind: c.kind,
      input: c.input,
      expectedOrderRevision: c.expectedOrderRevision,
      expectedConfigurationVersion: c.expectedConfigurationVersion,
    }),
  );
}
function receipts(db: DatabaseSync, c: VerifiedPrimaryCommand): JournalReceipt[] {
  return db
    .prepare(
      'SELECT event_id,writer_sequence,payload_digest FROM operations_writer_journal WHERE shop_id=? AND business_day_id=? AND epoch=? AND command_id=? ORDER BY writer_sequence',
    )
    .all(c.shopId, c.businessDayId, c.writerEpoch, c.commandId)
    .map((row) => ({
      eventId: String(row.event_id),
      writerSequence: Number(row.writer_sequence),
      payloadDigest: String(row.payload_digest),
    }));
}
function assertCommandNotFromAnotherDay(db: DatabaseSync, c: VerifiedPrimaryCommand) {
  for (const table of ['operations_command_receipts', 'operations_writer_negative_receipts'])
    if (
      db
        .prepare(`SELECT 1 FROM ${table} WHERE shop_id=? AND command_id=? AND business_day_id<>?`)
        .get(c.shopId, c.commandId, c.businessDayId)
    )
      throw Error('A prior day command identity cannot be reused.');
}
export function beginPrimaryCommand(
  db: DatabaseSync,
  c: VerifiedPrimaryCommand,
): PrimaryCommandOutcome | null {
  assertTransaction(db);
  assertNoScope(db);
  const digest = validateCommand(c),
    w = requireWriter(db, c);
  assertCommandNotFromAnotherDay(db, c);
  if (
    db
      .prepare(
        'SELECT 1 FROM operations_writer_negative_receipts WHERE shop_id=? AND business_day_id=? AND command_id=?',
      )
      .get(c.shopId, c.businessDayId, c.commandId)
  )
    throw Error('Primary command has a durable negative receipt; never execute it.');
  const stored = db
    .prepare(
      'SELECT * FROM operations_command_receipts WHERE shop_id=? AND business_day_id=? AND command_id=?',
    )
    .get(c.shopId, c.businessDayId, c.commandId) as StoredCommand | undefined;
  if (stored) {
    if (
      stored.epoch !== c.writerEpoch ||
      stored.source !== c.source ||
      stored.requester_device_id !== c.requesterDeviceId ||
      stored.worker_id !== c.workerId ||
      stored.command_kind !== c.kind ||
      stored.input_digest !== digest ||
      stored.server_input_digest !== c.serverInputDigest
    )
      throw new Error('Primary writer command identity conflict.');
    const committed = receipts(db, c);
    if (committed.length === 0)
      throw new Error('Primary command receipt has missing journal evidence.');
    for (const entry of committed)
      if (!readPrimaryEnvelope(db, entry.eventId))
        throw new Error('Primary journal envelope missing.');
    return {
      status: 'REPLAYED_LOCALLY',
      outcome: JSON.parse(stored.outcome_json) as JsonValue,
      receipts: committed,
    };
  }
  if (
    db
      .prepare(
        'SELECT 1 FROM operations_writer_open_hydrations h WHERE h.shop_id=? AND h.business_day_id=? AND NOT EXISTS(SELECT 1 FROM operations_writer_activation_acks a WHERE a.shop_id=h.shop_id AND a.business_day_id=h.business_day_id AND a.epoch=h.epoch AND a.activation_id=h.activation_id)',
      )
      .get(c.shopId, c.businessDayId)
  )
    throw Error(
      'Prepared Business Day is not active. Await verified stock and attendance initialization.',
    );
  if (w.state === 'FENCED' || (w.state === 'CLOSE_PREPARING' && !CLOSING_KINDS.has(c.kind)))
    throw new Error('Primary writer is fenced or preparing to close.');
  assertOpenDay(db, c);
  if (
    !db
      .prepare('SELECT 1 FROM workers WHERE id=? AND shop_id=? AND active=1')
      .get(c.workerId, c.shopId)
  )
    throw new Error('Primary command effective worker is not active.');
  db.prepare(
    'INSERT INTO operations_writer_command_scope(singleton,shop_id,business_day_id,epoch,command_id,source,requester_device_id,worker_id,command_kind,input_digest,server_input_digest,expected_order_revision,expected_configuration_version) VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    c.shopId,
    c.businessDayId,
    c.writerEpoch,
    c.commandId,
    c.source,
    c.requesterDeviceId,
    c.workerId,
    c.kind,
    digest,
    c.serverInputDigest,
    c.expectedOrderRevision,
    c.expectedConfigurationVersion,
  );
  return null;
}
function actor(payload: OperationsSyncPayloadV1): WorkerId | null {
  switch (payload.eventType) {
    case 'ORDER_PLACED':
      return payload.order.operatorWorkerId;
    case 'ORDER_READY_FOR_PICKUP':
    case 'ORDER_DISPATCHED':
    case 'ORDER_MARKED_DONE':
    case 'ORDER_DONE_UNDONE':
    case 'ORDER_CANCELLED':
    case 'DELIVERY_RETURNED':
      return payload.transition.workerId;
    case 'EXPENSE_CREATED':
      return payload.expense.createdByWorkerId;
    case 'EXPENSE_EDITED':
      return payload.expense.lifecycle.updatedByWorkerId;
    case 'EXPENSE_DELETED':
      return payload.expense.lifecycle.deletedByWorkerId;
    case 'INVENTORY_MOVEMENT_RECORDED':
      return payload.movement.workerId;
    case 'BUSINESS_DAY_STARTED':
      return payload.businessDay.startedByWorkerId;
    case 'WORKER_SIGNED_IN':
    case 'WORKER_SWITCHED':
    case 'WORKER_SIGNED_OUT':
      return payload.session.workerId;
    default:
      return null;
  }
}
function makeWire(
  event: OutboxEvent,
  sequence: number,
  w: WriterRow,
  secondaryCommandId?: string,
): PrimaryJournalEnvelope {
  return {
    ...toOperationsSyncEnvelopeV1(event),
    writerProtocolVersion: 1,
    writerEpoch: w.epoch,
    writerSequence: sequence,
    writerDeviceId: w.writer_device_id,
    ...(secondaryCommandId ? { secondaryCommandId } : {}),
  };
}
/** Called after outbox append, in the same transaction. The schema rejects unscoped managed-day inserts. */
export function appendPrimaryJournal(db: DatabaseSync, event: OutboxEvent): void {
  const c = commandScope(db);
  if (!c) return;
  assertTransaction(db);
  const w = writer(db, c.shop_id, c.business_day_id);
  if (
    !w ||
    w.epoch !== c.epoch ||
    w.state === 'FENCED' ||
    event.shopId !== c.shop_id ||
    event.businessDayId !== c.business_day_id
  )
    throw new Error('Primary writer journal scope conflict.');
  const sequence = w.highwater + 1;
  const wire = makeWire(event, sequence, w, c.source === 'SECONDARY' ? c.command_id : undefined);
  if (wire.eventType !== COMMAND_EVENTS[c.command_kind] || actor(wire.payload) !== c.worker_id)
    throw new Error('Primary writer event kind or effective actor mismatch.');
  if (
    wire.payload.eventType === 'ORDER_PLACED' &&
    c.expected_configuration_version !== null &&
    wire.payload.configurationVersion !== c.expected_configuration_version
  )
    throw new Error('Primary writer event configuration mismatch.');
  if (
    'transition' in wire.payload &&
    c.expected_order_revision !== null &&
    wire.payload.transition.revision !== c.expected_order_revision + 1
  )
    throw new Error('Primary writer event order revision mismatch.');
  if (event.attemptCount !== 0 || event.deliveredAt !== null)
    throw new Error('Primary writer requires a new undelivered event.');
  const envelope = stableJson(wire),
    digest = sha(envelope),
    chain = advancePrimaryJournalDigest(w.journal_digest, sequence, event.id, digest);
  db.prepare(
    'INSERT INTO operations_writer_journal(shop_id,business_day_id,epoch,writer_sequence,event_id,command_id,payload_digest,chain_digest,envelope_json) VALUES(?,?,?,?,?,?,?,?,?)',
  ).run(
    w.shop_id,
    w.business_day_id,
    w.epoch,
    sequence,
    event.id,
    c.command_id,
    digest,
    chain,
    envelope,
  );
  db.prepare(
    'UPDATE operations_writer_state SET highwater=?,journal_digest=? WHERE shop_id=? AND business_day_id=? AND epoch=?',
  ).run(sequence, chain, w.shop_id, w.business_day_id, w.epoch);
}
function assertTracked(db: DatabaseSync, w: WriterRow) {
  if (
    db
      .prepare(
        'SELECT 1 FROM outbox_events o WHERE o.shop_id=? AND o.business_day_id=? AND NOT EXISTS(SELECT 1 FROM operations_writer_journal j WHERE j.shop_id=o.shop_id AND j.business_day_id=o.business_day_id AND j.epoch=? AND j.event_id=o.id) LIMIT 1',
      )
      .get(w.shop_id, w.business_day_id, w.epoch)
  )
    throw new Error('Primary writer journal has untracked outbox evidence.');
}
export function finishPrimaryCommand(
  db: DatabaseSync,
  c: VerifiedPrimaryCommand,
  outcome: JsonValue,
): PrimaryCommandOutcome {
  assertTransaction(db);
  const w = requireWriter(db, c),
    scope = commandScope(db),
    digest = validateCommand(c);
  if (
    !scope ||
    scope.command_id !== c.commandId ||
    scope.shop_id !== c.shopId ||
    scope.business_day_id !== c.businessDayId ||
    scope.epoch !== c.writerEpoch ||
    scope.source !== c.source ||
    scope.requester_device_id !== c.requesterDeviceId ||
    scope.worker_id !== c.workerId ||
    scope.command_kind !== c.kind ||
    scope.input_digest !== digest ||
    scope.server_input_digest !== c.serverInputDigest ||
    scope.expected_order_revision !== c.expectedOrderRevision ||
    scope.expected_configuration_version !== c.expectedConfigurationVersion
  )
    throw new Error('Primary command identity changed before commit.');
  const committed = receipts(db, c);
  if (committed.length === 0)
    throw new Error('Primary command cannot claim success without a durable journal receipt.');
  assertTracked(db, w);
  db.prepare(
    'INSERT INTO operations_command_receipts(shop_id,business_day_id,epoch,command_id,source,requester_device_id,worker_id,command_kind,input_digest,server_input_digest,outcome_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    c.shopId,
    c.businessDayId,
    c.writerEpoch,
    c.commandId,
    c.source,
    c.requesterDeviceId,
    c.workerId,
    c.kind,
    digest,
    c.serverInputDigest,
    boundedJson(outcome),
  );
  if (c.source === 'LOCAL')
    db.prepare(
      'INSERT INTO operations_writer_local_intents(shop_id,business_day_id,epoch,command_id,input_json,expected_order_revision,expected_configuration_version) VALUES(?,?,?,?,?,?,?)',
    ).run(
      c.shopId,
      c.businessDayId,
      c.writerEpoch,
      c.commandId,
      boundedJson(c.input),
      c.expectedOrderRevision,
      c.expectedConfigurationVersion,
    );
  db.prepare('DELETE FROM operations_writer_command_scope WHERE singleton=1').run();
  return { status: 'COMMITTED_LOCALLY', outcome, receipts: committed };
}
const JOURNAL_SELECT = `SELECT j.*,o.payload_json AS outbox_payload,o.id AS outbox_id,o.shop_id AS outbox_shop,o.business_day_id AS outbox_day,o.event_type AS outbox_type,o.aggregate_type AS outbox_aggregate_type,o.aggregate_id AS outbox_aggregate_id,o.aggregate_revision AS outbox_revision,o.idempotency_key AS outbox_key,o.payload_version AS outbox_version,o.created_at AS outbox_created_at
  FROM operations_writer_journal j JOIN outbox_events o ON o.id=j.event_id`;
function verifyEnvelope(db: DatabaseSync, row: OutboxJournalRow): PrimaryJournalEnvelope {
  const w = writer(db, row.shop_id, row.business_day_id);
  if (!w || w.epoch !== row.epoch) throw new Error('Primary journal epoch evidence mismatch.');
  const receipt = db
    .prepare(
      'SELECT source FROM operations_command_receipts WHERE shop_id=? AND business_day_id=? AND epoch=? AND command_id=?',
    )
    .get(row.shop_id, row.business_day_id, row.epoch, row.command_id);
  if (!receipt) throw new Error('Primary journal command receipt is missing.');
  const event = JSON.parse(row.outbox_payload) as OutboxEvent;
  if (
    event.id !== row.outbox_id ||
    event.shopId !== row.outbox_shop ||
    event.businessDayId !== row.outbox_day ||
    event.eventType !== row.outbox_type ||
    event.aggregateType !== row.outbox_aggregate_type ||
    event.aggregateId !== row.outbox_aggregate_id ||
    event.aggregateRevision !== row.outbox_revision ||
    event.idempotencyKey !== row.outbox_key ||
    event.payloadVersion !== row.outbox_version ||
    event.createdAt !== row.outbox_created_at
  )
    throw new Error('Primary journal outbox envelope metadata mismatch.');
  const wire = makeWire(
      event,
      row.writer_sequence,
      w,
      receipt.source === 'SECONDARY' ? row.command_id : undefined,
    ),
    envelope = stableJson(wire);
  if (envelope !== row.envelope_json || sha(envelope) !== row.payload_digest)
    throw new Error('Primary journal envelope digest mismatch.');
  return wire;
}
export function readPrimaryEnvelope(
  db: DatabaseSync,
  eventId: string,
): PrimaryJournalEnvelope | null {
  assertTransaction(db);
  const row = db.prepare(JOURNAL_SELECT + ' WHERE j.event_id=?').get(eventId) as
    OutboxJournalRow | undefined;
  if (row) return verifyEnvelope(db, row);
  if (db.prepare('SELECT 1 FROM operations_writer_journal WHERE event_id=?').get(eventId))
    throw new Error('Primary journal outbox envelope missing. Preserve local evidence.');
  // A managed event without immutable journal metadata is never legacy.
  if (
    db
      .prepare(
        'SELECT 1 FROM outbox_events o JOIN operations_writer_state w ON w.shop_id=o.shop_id AND w.business_day_id=o.business_day_id WHERE o.id=?',
      )
      .get(eventId)
  )
    throw new Error('Primary writer journal envelope missing. Preserve local evidence.');
  return null;
}
/** Resume from immutable local evidence before asking the broker for another claim.
 * An ACK may have succeeded remotely while its HTTP reply was lost.
 * No bypass of pending earlier events or review/quarantine evidence. */
export interface PendingLocalTypedWork<
  K extends VerifiedPrimaryCommand['kind'] = VerifiedPrimaryCommand['kind'],
> extends JournalReceipt {
  readonly command: VerifiedPrimaryCommand & { readonly kind: K; readonly source: 'LOCAL' };
}
/** An explicitly registered adapter receives the exact first durable predecessor.
 * This does not grant transport authority: every adapter must independently
 * validate its typed domain intent against the event and server authority.
 * Unknown/unsupported local facts never fall through to a legacy sender. */
export function readPendingLocalTypedWork<K extends VerifiedPrimaryCommand['kind']>(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
  acceptedKinds: readonly K[],
): PendingLocalTypedWork<K> | null {
  assertTransaction(db);
  assertNoScope(db);
  const w = requireWriter(db, scope);
  assertTracked(db, w);
  const row = db
    .prepare(
      JOURNAL_SELECT +
        ` WHERE j.shop_id=? AND j.business_day_id=? AND j.epoch=? AND (o.delivered_at IS NULL OR o.quarantined_at IS NOT NULL OR o.permanent_failure_reason IS NOT NULL OR o.blocked_by_event_id IS NOT NULL) ORDER BY j.writer_sequence LIMIT 1`,
    )
    .get(w.shop_id, w.business_day_id, w.epoch) as OutboxJournalRow | undefined;
  if (!row) return null;
  const receipt = db
    .prepare(
      'SELECT * FROM operations_command_receipts WHERE shop_id=? AND business_day_id=? AND epoch=? AND command_id=?',
    )
    .get(w.shop_id, w.business_day_id, w.epoch, row.command_id) as StoredCommand | undefined;
  if (!receipt) throw Error('Local writer command evidence missing.');
  if (receipt.source === 'SECONDARY') return null;
  if (receipt.source !== 'LOCAL' || !acceptedKinds.includes(receipt.command_kind as K))
    throw Error('Unsupported local predecessor requires typed transport. Preserve local evidence.');
  const delivery = db
    .prepare(
      'SELECT quarantined_at,permanent_failure_reason,blocked_by_event_id FROM outbox_events WHERE id=?',
    )
    .get(row.event_id);
  if (
    !delivery ||
    delivery.quarantined_at !== null ||
    delivery.permanent_failure_reason !== null ||
    delivery.blocked_by_event_id !== null
  )
    throw Error('Local predecessor needs review. Preserve local evidence.');
  const intent = db
    .prepare(
      'SELECT * FROM operations_writer_local_intents WHERE shop_id=? AND business_day_id=? AND epoch=? AND command_id=?',
    )
    .get(w.shop_id, w.business_day_id, w.epoch, row.command_id);
  if (
    !intent ||
    typeof intent.input_json !== 'string' ||
    (intent.expected_order_revision !== null &&
      typeof intent.expected_order_revision !== 'number') ||
    (intent.expected_configuration_version !== null &&
      typeof intent.expected_configuration_version !== 'number')
  )
    throw Error('Original local typed intent missing. Preserve local evidence.');
  const command: PendingLocalTypedWork<K>['command'] = {
    ...scope,
    commandId: row.command_id,
    kind: receipt.command_kind as K,
    source: 'LOCAL',
    requesterDeviceId: scope.writerDeviceId,
    workerId: receipt.worker_id as WorkerId,
    input: JSON.parse(intent.input_json) as JsonValue,
    expectedOrderRevision: intent.expected_order_revision as number | null,
    expectedConfigurationVersion: intent.expected_configuration_version as number | null,
    serverInputDigest: null,
  };
  if (
    validateCommand(command) !== receipt.input_digest ||
    receipt.requester_device_id !== scope.writerDeviceId ||
    receipt.server_input_digest !== null
  )
    throw Error('Local typed command identity mismatch.');
  const env = verifyEnvelope(db, row);
  if (
    env.secondaryCommandId !== undefined ||
    env.eventType !== COMMAND_EVENTS[command.kind] ||
    env.eventType !== env.payload.eventType ||
    actor(env.payload) !== command.workerId
  )
    throw Error('Local typed journal mismatch. Preserve local evidence.');
  return {
    eventId: row.event_id,
    writerSequence: row.writer_sequence,
    payloadDigest: row.payload_digest,
    command,
  };
}

export interface PendingLocalPosWork extends JournalReceipt {
  readonly commandId: string;
  readonly configurationVersion: number;
  readonly kind: 'PLACE_ORDER' | 'MARK_DONE';
  readonly expectedOrderRevision: number | null;
  readonly input: JsonValue;
}
/** Only first unresolved journal event can be transported. Never skip an older
 * secondary, unsupported local, or quarantined event. */
export function readPendingLocalPosWork(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
): PendingLocalPosWork | null {
  assertTransaction(db);
  assertNoScope(db);
  const w = requireWriter(db, scope);
  assertTracked(db, w);
  const row = db
    .prepare(
      JOURNAL_SELECT +
        ` WHERE j.shop_id=? AND j.business_day_id=? AND j.epoch=? AND (o.delivered_at IS NULL OR o.quarantined_at IS NOT NULL OR o.permanent_failure_reason IS NOT NULL OR o.blocked_by_event_id IS NOT NULL) ORDER BY j.writer_sequence LIMIT 1`,
    )
    .get(w.shop_id, w.business_day_id, w.epoch) as OutboxJournalRow | undefined;
  if (!row) return null;
  const receipt = db
    .prepare(
      'SELECT * FROM operations_command_receipts WHERE shop_id=? AND business_day_id=? AND epoch=? AND command_id=?',
    )
    .get(w.shop_id, w.business_day_id, w.epoch, row.command_id) as StoredCommand | undefined;
  if (!receipt) throw Error('Local writer command evidence missing.');
  if (receipt.source === 'SECONDARY') return null;
  if (receipt.source !== 'LOCAL' || !['PLACE_ORDER', 'MARK_DONE'].includes(receipt.command_kind))
    throw Error('Unsupported local predecessor requires typed transport. Preserve local evidence.');
  const delivery = db
    .prepare(
      'SELECT quarantined_at,permanent_failure_reason,blocked_by_event_id FROM outbox_events WHERE id=?',
    )
    .get(row.event_id);
  if (
    !delivery ||
    delivery.quarantined_at !== null ||
    delivery.permanent_failure_reason !== null ||
    delivery.blocked_by_event_id !== null
  )
    throw Error('Local predecessor needs review. Preserve local evidence.');
  const intent = db
    .prepare(
      'SELECT * FROM operations_writer_local_intents WHERE shop_id=? AND business_day_id=? AND epoch=? AND command_id=?',
    )
    .get(w.shop_id, w.business_day_id, w.epoch, row.command_id);
  if (
    !intent ||
    typeof intent.input_json !== 'string' ||
    typeof intent.expected_configuration_version !== 'number' ||
    (receipt.command_kind === 'PLACE_ORDER'
      ? intent.expected_order_revision !== null
      : typeof intent.expected_order_revision !== 'number' ||
        !Number.isSafeInteger(intent.expected_order_revision) ||
        intent.expected_order_revision < 0)
  )
    throw Error('Original local POS intent missing. Preserve local evidence.');
  const input = JSON.parse(intent.input_json) as JsonValue;
  const command: VerifiedPrimaryCommand = {
    ...scope,
    commandId: row.command_id,
    kind: receipt.command_kind as 'PLACE_ORDER' | 'MARK_DONE',
    source: 'LOCAL',
    requesterDeviceId: scope.writerDeviceId,
    workerId: receipt.worker_id as WorkerId,
    input,
    expectedOrderRevision: intent.expected_order_revision as number | null,
    expectedConfigurationVersion: intent.expected_configuration_version,
    serverInputDigest: null,
  };
  if (
    validateCommand(command) !== receipt.input_digest ||
    receipt.requester_device_id !== scope.writerDeviceId ||
    receipt.server_input_digest !== null
  )
    throw Error('Local POS intent identity mismatch.');
  const env = verifyEnvelope(db, row);
  if (
    env.secondaryCommandId !== undefined ||
    (command.kind === 'PLACE_ORDER'
      ? env.eventType !== 'ORDER_PLACED' ||
        env.payload.eventType !== 'ORDER_PLACED' ||
        env.payload.configurationVersion !== intent.expected_configuration_version ||
        env.payload.order.operatorWorkerId !== receipt.worker_id
      : env.eventType !== 'ORDER_MARKED_DONE' ||
        env.payload.eventType !== 'ORDER_MARKED_DONE' ||
        env.payload.order.source !== 'POS' ||
        env.payload.transition.workerId !== receipt.worker_id ||
        env.payload.transition.revision !== Number(intent.expected_order_revision) + 1)
  )
    throw Error('Local POS immutable journal mismatch.');
  return {
    eventId: row.event_id,
    writerSequence: row.writer_sequence,
    payloadDigest: row.payload_digest,
    commandId: row.command_id,
    configurationVersion: intent.expected_configuration_version,
    kind: command.kind as 'PLACE_ORDER' | 'MARK_DONE',
    expectedOrderRevision: command.expectedOrderRevision,
    input,
  };
}
export function readPendingSecondaryManagedWork(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
):
  | (JournalReceipt & {
      readonly commandId: string;
      readonly kind: 'READY_FOR_PICKUP' | 'MARK_DONE' | 'PLACE_ORDER';
    })
  | null {
  assertTransaction(db);
  assertNoScope(db);
  const w = requireWriter(db, scope);
  assertTracked(db, w);
  const row = db
    .prepare(
      JOURNAL_SELECT +
        ` WHERE j.shop_id=? AND j.business_day_id=? AND j.epoch=?
    AND (o.delivered_at IS NULL OR o.quarantined_at IS NOT NULL OR o.permanent_failure_reason IS NOT NULL OR o.blocked_by_event_id IS NOT NULL)
    ORDER BY j.writer_sequence LIMIT 1`,
    )
    .get(w.shop_id, w.business_day_id, w.epoch) as OutboxJournalRow | undefined;
  if (!row) return null;
  const delivery = db
    .prepare(
      'SELECT delivered_at,quarantined_at,permanent_failure_reason,blocked_by_event_id FROM outbox_events WHERE id=?',
    )
    .get(row.event_id);
  if (
    !delivery ||
    delivery.quarantined_at !== null ||
    delivery.permanent_failure_reason !== null ||
    delivery.blocked_by_event_id !== null
  )
    throw new Error('Primary Ready journal has unresolved review evidence.');
  const envelope = verifyEnvelope(db, row);
  if (
    !['ORDER_READY_FOR_PICKUP', 'ORDER_MARKED_DONE', 'ORDER_PLACED'].includes(envelope.eventType) ||
    envelope.secondaryCommandId !== row.command_id
  )
    throw new Error(
      'Primary Ready predecessor requires versioned transport. Preserve local events.',
    );
  return {
    eventId: row.event_id,
    writerSequence: row.writer_sequence,
    payloadDigest: row.payload_digest,
    commandId: row.command_id,
    kind:
      envelope.eventType === 'ORDER_PLACED'
        ? 'PLACE_ORDER'
        : envelope.eventType === 'ORDER_MARKED_DONE'
          ? 'MARK_DONE'
          : 'READY_FOR_PICKUP',
  };
}

export function readPendingSecondarySettlement(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
):
  | (JournalReceipt & {
      readonly commandId: string;
      readonly kind: 'READY_FOR_PICKUP' | 'MARK_DONE';
    })
  | null {
  const result = readPendingSecondaryManagedWork(db, scope);
  if (result?.kind === 'PLACE_ORDER')
    throw Error('Primary Ready predecessor requires versioned transport. Preserve local events.');
  return result === null ? null : { ...result, kind: result.kind };
}
export function readPendingSecondaryReady(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
): (JournalReceipt & { readonly commandId: string }) | null {
  const result = readPendingSecondarySettlement(db, scope);
  if (result === null) return null;
  if (result.kind !== 'READY_FOR_PICKUP')
    throw new Error(
      'Primary Ready predecessor requires versioned settlement transport. Preserve local events.',
    );
  return {
    eventId: result.eventId,
    writerSequence: result.writerSequence,
    payloadDigest: result.payloadDigest,
    commandId: result.commandId,
  };
}
export function prepareWriterClose(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
  sealId: string,
): void {
  assertTransaction(db);
  assertNoScope(db);
  uuid(sealId);
  const w = requireWriter(db, scope);
  if (w.state !== 'OPEN') {
    if (w.seal_id !== sealId) throw new Error('Primary writer seal conflict.');
    return;
  }
  assertOpenDay(db, scope);
  db.prepare(
    "UPDATE operations_writer_state SET state='CLOSE_PREPARING',seal_id=? WHERE shop_id=? AND business_day_id=? AND epoch=?",
  ).run(sealId, w.shop_id, w.business_day_id, w.epoch);
}
function fenceValue(w: WriterRow, sealId: string, localFenceId: string): LocalJournalFence {
  if (w.state !== 'FENCED' || w.seal_id !== sealId || w.local_fence_id !== localFenceId)
    throw new Error('Primary writer seal identity conflict.');
  return {
    writerEpoch: w.epoch,
    sealId,
    localFenceId,
    highwater: w.highwater,
    journalDigest: w.journal_digest,
  };
}
export function fenceWriter(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
  sealId: string,
  localFenceId: string,
): LocalJournalFence {
  assertTransaction(db);
  assertNoScope(db);
  uuid(sealId);
  uuid(localFenceId);
  const w = requireWriter(db, scope);
  if (w.state === 'FENCED') return fenceValue(w, sealId, localFenceId);
  if (w.state !== 'CLOSE_PREPARING' || w.seal_id !== sealId)
    throw new Error('Primary writer seal preparation required.');
  if (
    db
      .prepare(
        "SELECT 1 FROM orders WHERE shop_id=? AND business_day_id=? AND status='ACTIVE' LIMIT 1",
      )
      .get(w.shop_id, w.business_day_id)
  )
    throw new Error('Active orders must be resolved before primary writer fence.');
  assertTracked(db, w);
  db.prepare(
    "UPDATE operations_writer_state SET state='FENCED',local_fence_id=? WHERE shop_id=? AND business_day_id=? AND epoch=?",
  ).run(localFenceId, w.shop_id, w.business_day_id, w.epoch);
  return fenceValue(requireWriter(db, scope), sealId, localFenceId);
}
/** Atomic local proof: every draft scope, parked evidence and delivered
 * immutable journal are checked in the same SQLite write transaction.
 * Earlier journal-only fences cannot be retroactively upgraded. */
export function fenceWriterForRemoteClose(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
  sealId: string,
  localFenceId: string,
): StrictRemoteCloseProof {
  assertTransaction(db);
  assertNoScope(db);
  const w = requireWriter(db, scope);
  if (
    db
      .prepare(
        'SELECT 1 FROM operations_writer_negative_receipts WHERE shop_id=? AND business_day_id=? AND epoch=? AND acknowledged=0',
      )
      .get(w.shop_id, w.business_day_id, w.epoch)
  )
    throw Error('Pending durable rejection acknowledgment. Preserve local evidence.');
  const existing = db
    .prepare(
      'SELECT * FROM operations_writer_remote_close_proofs WHERE shop_id=? AND business_day_id=? AND epoch=?',
    )
    .get(w.shop_id, w.business_day_id, w.epoch);
  if (w.state === 'FENCED' && !existing)
    throw new Error('Journal-only fence lacks strict remote close proof. Preserve local evidence.');
  if (existing && (existing.seal_id !== sealId || existing.local_fence_id !== localFenceId))
    throw new Error('Strict remote close seal identity conflict.');
  for (const name of ['local_draft_schema_migrations', 'order_drafts', 'parked_order_drafts'])
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name))
      throw new Error('Remote close requires initialized draft schema.');
  if (!db.prepare('SELECT 1 FROM local_draft_schema_migrations WHERE version=2').get())
    throw new Error('Remote close draft schema is incomplete.');
  for (const row of db
    .prepare(
      'SELECT payload_json,draft_scope_id FROM order_drafts WHERE shop_id=? AND business_day_id=?',
    )
    .all(w.shop_id, w.business_day_id)) {
    if (typeof row.payload_json !== 'string')
      throw new Error('Remote close draft evidence invalid.');
    const draft = parseOrderDraft(JSON.parse(row.payload_json));
    if (
      draft.shopId !== w.shop_id ||
      draft.businessDayId !== w.business_day_id ||
      draft.draftScopeId !== row.draft_scope_id
    )
      throw new Error('Remote close draft scope evidence invalid.');
    if (hasMeaningfulOrderDraft(draft))
      throw new Error('Unfinished order draft must be resolved before remote close.');
  }
  if (
    db
      .prepare(
        "SELECT 1 FROM parked_order_drafts WHERE shop_id=? AND business_day_id=? AND state='PARKED' LIMIT 1",
      )
      .get(w.shop_id, w.business_day_id)
  )
    throw new Error('Parked order drafts must be resolved before remote close.');
  // The drafts store uses an independent connection. SQLite BEGIN IMMEDIATE
  // plus durable triggers prevent another tab/process inserting a draft after
  // the exact proof. Other business days and legacy shops are unaffected.
  for (const table of ['order_drafts', 'parked_order_drafts']) {
    for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
      const rows = action === 'INSERT' ? ['NEW'] : action === 'DELETE' ? ['OLD'] : ['OLD', 'NEW'];
      const condition = rows
        .map(
          (row) =>
            `EXISTS(SELECT 1 FROM operations_writer_state w WHERE w.shop_id=${row}.shop_id AND w.business_day_id=${row}.business_day_id AND w.state='FENCED')`,
        )
        .join(' OR ');
      db.exec(
        `CREATE TRIGGER IF NOT EXISTS remote_close_fenced_${table}_${action.toLowerCase()} BEFORE ${action} ON ${table} WHEN ${condition} BEGIN SELECT RAISE(ABORT,'Remote close draft authority is fenced.'); END;`,
      );
    }
  }
  const proof = fenceWriter(db, scope, sealId, localFenceId);
  // If pending/quarantined events exist this throws, rolling back both fence
  // and trigger changes; the primary can reconnect and safely retry.
  const verified = readJournalProof(db, scope, sealId, localFenceId);
  if (proof.highwater !== verified.highwater || proof.journalDigest !== verified.journalDigest)
    throw new Error('Strict remote close journal mismatch.');
  if (existing) {
    if (
      existing.highwater !== verified.highwater ||
      existing.journal_digest !== verified.journalDigest ||
      existing.drafts_resolved !== 1
    )
      throw new Error('Strict remote close durable proof mismatch.');
  } else
    db.prepare(
      'INSERT INTO operations_writer_remote_close_proofs(shop_id,business_day_id,epoch,seal_id,local_fence_id,highwater,journal_digest,drafts_resolved) VALUES(?,?,?,?,?,?,?,1)',
    ).run(
      w.shop_id,
      w.business_day_id,
      w.epoch,
      sealId,
      localFenceId,
      verified.highwater,
      verified.journalDigest,
    );
  return { ...verified, draftsResolved: true };
}

/** Journal completeness only, NOT remote End Day approval or proof of draft state. */
export function readJournalProof(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
  sealId: string,
  localFenceId: string,
): LocalJournalFence {
  assertTransaction(db);
  assertNoScope(db);
  const w = requireWriter(db, scope),
    proof = fenceValue(w, sealId, localFenceId);
  assertTracked(db, w);
  if (
    db
      .prepare(
        'SELECT 1 FROM outbox_events WHERE shop_id=? AND business_day_id=? AND (delivered_at IS NULL OR quarantined_at IS NOT NULL OR permanent_failure_reason IS NOT NULL OR blocked_by_event_id IS NOT NULL) LIMIT 1',
      )
      .get(w.shop_id, w.business_day_id)
  )
    throw new Error('Primary journal has pending or quarantined delivery evidence.');
  let digest = primaryJournalGenesis(scope),
    sequence = 0;
  for (const row of db
    .prepare(
      JOURNAL_SELECT +
        ' WHERE j.shop_id=? AND j.business_day_id=? AND j.epoch=? ORDER BY j.writer_sequence',
    )
    .iterate(w.shop_id, w.business_day_id, w.epoch) as Iterable<OutboxJournalRow>) {
    sequence++;
    if (row.writer_sequence !== sequence) throw new Error('Primary journal sequence gap.');
    verifyEnvelope(db, row);
    digest = advancePrimaryJournalDigest(digest, sequence, row.event_id, row.payload_digest);
    if (row.chain_digest !== digest) throw new Error('Primary journal chain digest mismatch.');
  }
  if (sequence !== w.highwater || digest !== w.journal_digest)
    throw new Error('Primary journal highwater digest mismatch.');
  return proof;
}

/** Old transport must never send a journaled event without its versioned metadata. */
export function assertLegacyOutboxReadable(db: DatabaseSync, shopId?: ShopId): void {
  const managed =
    shopId === undefined
      ? db.prepare('SELECT 1 FROM operations_writer_state LIMIT 1').get()
      : db.prepare('SELECT 1 FROM operations_writer_state WHERE shop_id=? LIMIT 1').get(shopId);
  if (managed)
    throw new Error(
      'Primary writer journal requires versioned transport; legacy outbox is disabled. Preserve all local events.',
    );
}

export type PrimaryPosRejectionReason =
  | 'VALIDATION_FAILED'
  | 'STALE_CONFIGURATION'
  | 'STOCK_UNAVAILABLE'
  | 'BUSINESS_DAY_RECOVERY_REQUIRED'
  | 'WORKER_NOT_AUTHORIZED';
export interface PrimaryNegativeReceipt {
  readonly commandId: string;
  readonly rejectionId: string;
  readonly serverInputDigest: string;
  readonly reason: PrimaryPosRejectionReason;
}
const POS_REJECTION_REASONS = new Set<PrimaryPosRejectionReason>([
  'VALIDATION_FAILED',
  'STALE_CONFIGURATION',
  'STOCK_UNAVAILABLE',
  'BUSINESS_DAY_RECOVERY_REQUIRED',
  'WORKER_NOT_AUTHORIZED',
]);
function noEconomicReceipt(db: DatabaseSync, scope: VerifiedWriterEpoch, commandId: string) {
  if (
    db
      .prepare(
        'SELECT 1 FROM operations_command_receipts WHERE shop_id=? AND business_day_id=? AND command_id=?',
      )
      .get(scope.shopId, scope.businessDayId, commandId) ||
    db
      .prepare(
        'SELECT 1 FROM operations_writer_journal WHERE shop_id=? AND business_day_id=? AND command_id=?',
      )
      .get(scope.shopId, scope.businessDayId, commandId)
  )
    throw Error('Economic command receipt exists; negative rejection forbidden.');
}
function negativeValue(row: Record<string, unknown>): PrimaryNegativeReceipt {
  const reason = row.reason as PrimaryPosRejectionReason;
  if (
    !POS_REJECTION_REASONS.has(reason) ||
    typeof row.server_input_digest !== 'string' ||
    !SHA.test(row.server_input_digest)
  )
    throw Error('Invalid durable negative receipt.');
  const commandId = String(row.command_id),
    rejectionId = String(row.rejection_id);
  uuid(commandId);
  uuid(rejectionId);
  return { commandId, rejectionId, serverInputDigest: row.server_input_digest, reason };
}
export function recordPrimaryPosRejection(
  db: DatabaseSync,
  c: VerifiedPrimaryCommand,
  rejectionId: string,
  reason: PrimaryPosRejectionReason,
): PrimaryNegativeReceipt {
  assertTransaction(db);
  assertNoScope(db);
  const digest = validateCommand(c),
    w = requireWriter(db, c);
  assertCommandNotFromAnotherDay(db, c);
  uuid(rejectionId);
  if (
    !['PLACE_ORDER','READY_FOR_PICKUP','MARK_DONE'].includes(c.kind) ||
    c.source !== 'SECONDARY' ||
    c.serverInputDigest === null ||
    !POS_REJECTION_REASONS.has(reason) ||
    w.state === 'FENCED'
  )
    throw Error('Negative receipt authority invalid.');
  assertTracked(db, w);
  noEconomicReceipt(db, c, c.commandId);
  const old = db
    .prepare(
      'SELECT * FROM operations_writer_negative_receipts WHERE shop_id=? AND business_day_id=? AND command_id=?',
    )
    .get(c.shopId, c.businessDayId, c.commandId);
  if (old) {
    if (
      old.epoch !== c.writerEpoch ||
      old.worker_id !== c.workerId ||
      old.requester_device_id !== c.requesterDeviceId ||
      old.input_digest !== digest ||
      old.server_input_digest !== c.serverInputDigest ||
      old.rejection_id !== rejectionId ||
      old.reason !== reason
    )
      throw Error('Negative receipt identity conflict.');
    return negativeValue(old);
  }
  db.prepare(
    'INSERT INTO operations_writer_negative_receipts(shop_id,business_day_id,epoch,command_id,rejection_id,worker_id,requester_device_id,command_kind,input_digest,server_input_digest,reason) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    c.shopId,
    c.businessDayId,
    c.writerEpoch,
    c.commandId,
    rejectionId,
    c.workerId,
    c.requesterDeviceId,
    c.kind,
    digest,
    c.serverInputDigest,
    reason,
  );
  return { commandId: c.commandId, rejectionId, serverInputDigest: c.serverInputDigest, reason };
}
export function readPendingPrimaryRejection(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
): PrimaryNegativeReceipt | null {
  assertTransaction(db);
  assertNoScope(db);
  const w = requireWriter(db, scope);
  assertTracked(db, w);
  const row = db
    .prepare(
      'SELECT * FROM operations_writer_negative_receipts WHERE shop_id=? AND business_day_id=? AND epoch=? AND acknowledged=0 ORDER BY command_id LIMIT 1',
    )
    .get(scope.shopId, scope.businessDayId, scope.writerEpoch);
  if (!row) return null;
  const value = negativeValue(row);
  noEconomicReceipt(db, scope, value.commandId);
  return value;
}
export function acknowledgePrimaryRejection(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
  proof: PrimaryNegativeReceipt,
): void {
  assertTransaction(db);
  assertNoScope(db);
  requireWriter(db, scope);
  noEconomicReceipt(db, scope, proof.commandId);
  const row = db
    .prepare(
      'SELECT * FROM operations_writer_negative_receipts WHERE shop_id=? AND business_day_id=? AND epoch=? AND command_id=?',
    )
    .get(scope.shopId, scope.businessDayId, scope.writerEpoch, proof.commandId);
  if (!row || stableJson(negativeValue(row)) !== stableJson(proof))
    throw Error('Negative receipt acknowledgment mismatch.');
  if (row.acknowledged === 0)
    db.prepare(
      'UPDATE operations_writer_negative_receipts SET acknowledged=1 WHERE shop_id=? AND business_day_id=? AND epoch=? AND command_id=?',
    ).run(scope.shopId, scope.businessDayId, scope.writerEpoch, proof.commandId);
}
