import type { DatabaseSync } from 'node:sqlite';
import type { WorkerId } from '@tux/domain';
import type { OperationsTransaction } from '../contracts';
import type { LocalOpeningIntent } from './primaryOpenPreparation';
import { fencePreparedEmptyDay, type PreparedEmptyServerPreview } from './primaryPreparedRecovery';
import { primaryJournalGenesis, type VerifiedWriterEpoch } from './primaryWriterJournal';
import { importCanonicalManagedClose, type CanonicalManagedClose } from './primaryManagedClose';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = /^[a-f0-9]{64}$/;
export interface PreparedRecoveryPreview extends PreparedEmptyServerPreview {
  readonly methods: readonly {
    readonly paymentMethodId: string;
    readonly label: string;
    readonly logicType: 'CASH' | 'DIGITAL' | 'CARD';
    readonly expectedMinor: 0;
  }[];
}
export interface PreparedRecoveryCount {
  readonly paymentMethodId: string;
  readonly actualMinor: number;
  readonly varianceReason?: string;
}
/** Exact 114000 prepared finalizer request; no PIN, credential digest or bearer token. */
export interface PreparedRecoveryIntent {
  readonly expectedWorkerId: WorkerId;
  readonly commandId: string;
  readonly fingerprint: string;
  readonly sealId: string;
  readonly localFenceId: string;
  readonly highwater: 0;
  readonly journalDigest: string;
  readonly draftsResolved: true;
  readonly counts: readonly PreparedRecoveryCount[];
}
export type DurablePreparedRecovery = {
  readonly scope: VerifiedWriterEpoch;
  readonly opening: LocalOpeningIntent;
  readonly preview: PreparedRecoveryPreview;
  readonly request: PreparedRecoveryIntent;
} & (
  | { readonly state: 'PENDING'; readonly outcome: null }
  | { readonly state: 'ACKED'; readonly outcome: CanonicalManagedClose }
);
export const PRIMARY_PREPARED_RECOVERY_INTENT_SCHEMA = `
CREATE TABLE operations_writer_prepared_recovery_intents (
 shop_id TEXT NOT NULL, business_day_id TEXT NOT NULL, epoch INTEGER NOT NULL,
 writer_device_id TEXT NOT NULL, activation_id TEXT NOT NULL, hydration_id TEXT NOT NULL,
 worker_id TEXT NOT NULL, command_id TEXT NOT NULL UNIQUE,
 seal_id TEXT NOT NULL UNIQUE, local_fence_id TEXT NOT NULL UNIQUE,
 preview_fingerprint TEXT NOT NULL, journal_digest TEXT NOT NULL,
 opening_json TEXT NOT NULL CHECK(json_valid(opening_json)),
 preview_json TEXT NOT NULL CHECK(json_valid(preview_json)),
 request_json TEXT NOT NULL CHECK(json_valid(request_json)),
 state TEXT NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','ACKED')),
 outcome_json TEXT CHECK(outcome_json IS NULL OR json_valid(outcome_json)),
 CHECK((state='PENDING' AND outcome_json IS NULL) OR (state='ACKED' AND outcome_json IS NOT NULL)),
 PRIMARY KEY(shop_id,business_day_id,epoch),
 FOREIGN KEY(shop_id,business_day_id,epoch) REFERENCES operations_writer_state(shop_id,business_day_id,epoch)
);
CREATE TRIGGER primary_prepared_recovery_no_delete BEFORE DELETE ON operations_writer_prepared_recovery_intents
BEGIN SELECT RAISE(ABORT,'Prepared recovery intent is immutable.'); END;
CREATE TRIGGER primary_prepared_recovery_no_mutation BEFORE UPDATE ON operations_writer_prepared_recovery_intents
WHEN OLD.state<>'PENDING' OR NEW.state<>'ACKED' OR NEW.outcome_json IS NULL
 OR NEW.shop_id<>OLD.shop_id OR NEW.business_day_id<>OLD.business_day_id OR NEW.epoch<>OLD.epoch
 OR NEW.writer_device_id<>OLD.writer_device_id OR NEW.activation_id<>OLD.activation_id OR NEW.hydration_id<>OLD.hydration_id
 OR NEW.worker_id<>OLD.worker_id OR NEW.command_id<>OLD.command_id OR NEW.seal_id<>OLD.seal_id OR NEW.local_fence_id<>OLD.local_fence_id
 OR NEW.preview_fingerprint<>OLD.preview_fingerprint OR NEW.journal_digest<>OLD.journal_digest
 OR NEW.opening_json<>OLD.opening_json OR NEW.preview_json<>OLD.preview_json OR NEW.request_json<>OLD.request_json
 OR NOT EXISTS (SELECT 1 FROM operations_writer_canonical_close_acks a WHERE a.shop_id=OLD.shop_id AND a.business_day_id=OLD.business_day_id AND a.epoch=OLD.epoch AND a.activation_id=OLD.activation_id AND a.seal_id=OLD.seal_id AND a.local_fence_id=OLD.local_fence_id AND a.highwater=0 AND a.journal_digest=OLD.journal_digest AND a.outcome_json=NEW.outcome_json)
BEGIN SELECT RAISE(ABORT,'Prepared recovery intent or acknowledgment conflict.'); END;
`;
function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const json = JSON.stringify(value);
    if (json === undefined) throw Error('Invalid prepared recovery value.');
    return json;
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
function transaction(db: DatabaseSync) {
  if (!db.isTransaction) throw Error('Prepared recovery must be atomic.');
}
export function validatePreparedRecoveryPreview(
  scope: VerifiedWriterEpoch,
  raw: unknown,
): PreparedRecoveryPreview {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw Error('Canonical prepared recovery preview unavailable.');
  const p = raw as PreparedRecoveryPreview;
  if (
    p.state !== 'PREPARED_EMPTY_RECONCILIATION_REQUIRED' ||
    p.shopId !== scope.shopId ||
    p.businessDayId !== scope.businessDayId ||
    p.writerEpoch !== scope.writerEpoch ||
    p.activationId !== scope.activationId ||
    p.genesisDigest !== primaryJournalGenesis(scope) ||
    p.requiredHighwater !== 0 ||
    !uuid.test(p.hydrationId) ||
    !digest.test(p.fingerprint) ||
    !Array.isArray(p.methods) ||
    p.methods.length === 0 ||
    p.methods.length > 100
  )
    throw Error(
      'Canonical empty prepared day requires explicit recovery. Preserve local evidence.',
    );
  const methods: PreparedRecoveryPreview['methods'] = p.methods.map((m) => {
    if (
      !m ||
      typeof m !== 'object' ||
      !uuid.test(m.paymentMethodId) ||
      typeof m.label !== 'string' ||
      !m.label.trim() ||
      !['CASH', 'DIGITAL', 'CARD'].includes(m.logicType) ||
      m.expectedMinor !== 0
    )
      throw Error('Canonical prepared recovery payment method invalid.');
    return {
      paymentMethodId: m.paymentMethodId,
      label: m.label,
      logicType: m.logicType,
      expectedMinor: 0,
    };
  });
  if (
    new Set(methods.map((m) => m.paymentMethodId)).size !== methods.length ||
    methods.filter((m) => m.logicType === 'CASH').length !== 1
  )
    throw Error('Canonical prepared recovery payment methods conflict.');
  return {
    state: p.state,
    shopId: p.shopId,
    businessDayId: p.businessDayId,
    writerEpoch: p.writerEpoch,
    activationId: p.activationId,
    hydrationId: p.hydrationId,
    genesisDigest: p.genesisDigest,
    requiredHighwater: 0,
    fingerprint: p.fingerprint,
    methods,
  };
}
function normalizeCounts(
  preview: PreparedRecoveryPreview,
  counts: readonly PreparedRecoveryCount[],
): readonly PreparedRecoveryCount[] {
  if (
    !Array.isArray(counts) ||
    counts.length !== preview.methods.length ||
    counts.some((c) => !c || typeof c !== 'object') ||
    new Set(counts.map((c) => c.paymentMethodId)).size !== counts.length
  )
    throw Error('Enter physical counts for every payment method.');
  return preview.methods.map((m) => {
    const c = counts.find((x) => x.paymentMethodId === m.paymentMethodId);
    if (
      !c ||
      !Number.isSafeInteger(c.actualMinor) ||
      c.actualMinor < 0 ||
      c.actualMinor > 999999999999999 ||
      (c.varianceReason !== undefined && typeof c.varianceReason !== 'string') ||
      (c.varianceReason?.trim().length ?? 0) > 500 ||
      (c.actualMinor !== 0 && !c.varianceReason?.trim())
    )
      throw Error('Enter explicit physical counts and variance reason.');
    const varianceReason = c.varianceReason?.trim();
    return {
      paymentMethodId: c.paymentMethodId,
      actualMinor: c.actualMinor,
      ...(varianceReason ? { varianceReason } : {}),
    };
  });
}
function checkOpening(
  scope: VerifiedWriterEpoch,
  opening: LocalOpeningIntent,
  preview: PreparedRecoveryPreview,
): LocalOpeningIntent {
  if (
    opening.shopId !== scope.shopId ||
    opening.deviceId !== scope.writerDeviceId ||
    opening.activationId !== scope.activationId ||
    opening.hydrationId !== preview.hydrationId ||
    !uuid.test(opening.workerId)
  )
    throw Error('Original prepared opening scope mismatch.');
  return {
    shopId: opening.shopId,
    deviceId: opening.deviceId,
    workerId: opening.workerId,
    activationId: opening.activationId,
    hydrationId: opening.hydrationId,
  };
}
export function readPreparedRecoveryIntent(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
): DurablePreparedRecovery | null {
  transaction(db);
  const row = db
    .prepare(
      'SELECT * FROM operations_writer_prepared_recovery_intents WHERE shop_id=? AND business_day_id=? AND epoch=?',
    )
    .get(scope.shopId, scope.businessDayId, scope.writerEpoch);
  if (!row) return null;
  if (row.writer_device_id !== scope.writerDeviceId || row.activation_id !== scope.activationId)
    throw Error('Prepared recovery scope mismatch. Preserve local evidence.');
  const opening = JSON.parse(String(row.opening_json)) as LocalOpeningIntent,
    preview = validatePreparedRecoveryPreview(scope, JSON.parse(String(row.preview_json))),
    request = JSON.parse(String(row.request_json)) as PreparedRecoveryIntent;
  const normalizedOpening = checkOpening(scope, opening, preview);
  const normalizedRequest: PreparedRecoveryIntent = {
    expectedWorkerId: request.expectedWorkerId,
    commandId: request.commandId,
    fingerprint: preview.fingerprint,
    sealId: request.sealId,
    localFenceId: request.localFenceId,
    highwater: 0,
    journalDigest: preview.genesisDigest,
    draftsResolved: true,
    counts: normalizeCounts(preview, request.counts),
  };
  if (
    stable(normalizedOpening) !== stable(opening) ||
    stable(normalizedRequest) !== stable(request) ||
    stable(preview) !== String(row.preview_json) ||
    row.hydration_id !== opening.hydrationId ||
    row.worker_id !== request.expectedWorkerId ||
    row.command_id !== request.commandId ||
    row.seal_id !== request.sealId ||
    row.local_fence_id !== request.localFenceId ||
    row.preview_fingerprint !== preview.fingerprint ||
    row.journal_digest !== preview.genesisDigest ||
    request.fingerprint !== preview.fingerprint ||
    request.journalDigest !== preview.genesisDigest ||
    request.highwater !== 0 ||
    request.draftsResolved !== true ||
    ![request.expectedWorkerId, request.commandId, request.sealId, request.localFenceId].every(
      (v) => uuid.test(v),
    ) ||
    stable(normalizeCounts(preview, request.counts)) !== stable(request.counts)
  )
    throw Error('Prepared recovery durable evidence conflict.');
  const evidence = db
    .prepare(
      'SELECT * FROM operations_writer_remote_close_proofs WHERE shop_id=? AND business_day_id=? AND epoch=?',
    )
    .get(scope.shopId, scope.businessDayId, scope.writerEpoch);
  if (
    !evidence ||
    evidence.seal_id !== request.sealId ||
    evidence.local_fence_id !== request.localFenceId ||
    evidence.highwater !== 0 ||
    evidence.journal_digest !== request.journalDigest ||
    evidence.drafts_resolved !== 1
  )
    throw Error('Prepared recovery strict proof missing. Preserve local events.');
  const base = { scope, opening, preview, request };
  if (row.state === 'PENDING' && row.outcome_json === null)
    return { ...base, state: 'PENDING', outcome: null };
  if (row.state === 'ACKED' && typeof row.outcome_json === 'string') {
    const ack = db
      .prepare(
        'SELECT outcome_json FROM operations_writer_canonical_close_acks WHERE shop_id=? AND business_day_id=? AND epoch=?',
      )
      .get(scope.shopId, scope.businessDayId, scope.writerEpoch);
    if (!ack || ack.outcome_json !== row.outcome_json)
      throw Error('Prepared recovery durable acknowledgment conflict.');
    const outcome = JSON.parse(row.outcome_json) as CanonicalManagedClose;
    assertOutcome(base, outcome);
    return { ...base, state: 'ACKED', outcome };
  }
  throw Error('Malformed prepared recovery intent state.');
}
export function preparePreparedRecoveryIntent(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
  opening: LocalOpeningIntent,
  actor: WorkerId,
  ids: { commandId: string; sealId: string; localFenceId: string },
  rawPreview: unknown,
  counts: readonly PreparedRecoveryCount[],
): DurablePreparedRecovery {
  transaction(db);
  const preview = validatePreparedRecoveryPreview(scope, rawPreview);
  const canonicalOpening = checkOpening(scope, opening, preview);
  if (![actor, ids.commandId, ids.sealId, ids.localFenceId].every((v) => uuid.test(v)))
    throw Error('Prepared recovery identity invalid.');
  const request: PreparedRecoveryIntent = {
    expectedWorkerId: actor,
    commandId: ids.commandId,
    fingerprint: preview.fingerprint,
    sealId: ids.sealId,
    localFenceId: ids.localFenceId,
    highwater: 0,
    journalDigest: preview.genesisDigest,
    draftsResolved: true,
    counts: normalizeCounts(preview, counts),
  };
  const prior = readPreparedRecoveryIntent(db, scope);
  if (prior) {
    if (
      stable(prior.preview) !== stable(preview) ||
      stable(prior.request) !== stable(request) ||
      stable(prior.opening) !== stable(canonicalOpening)
    )
      throw Error('Existing prepared recovery must be resumed unchanged. Preserve local evidence.');
    return prior;
  }
  if (
    !db
      .prepare('SELECT 1 FROM workers WHERE shop_id=? AND id=? AND active=1')
      .get(scope.shopId, actor)
  )
    throw Error('Prepared recovery worker unavailable.');
  const proof = fencePreparedEmptyDay(
    db,
    scope,
    canonicalOpening,
    request.sealId,
    request.localFenceId,
    preview,
  );
  if (
    proof.journalDigest !== request.journalDigest ||
    proof.highwater !== 0 ||
    proof.draftsResolved !== true
  )
    throw Error('Prepared recovery proof mismatch.');
  db.prepare(
    'INSERT INTO operations_writer_prepared_recovery_intents(shop_id,business_day_id,epoch,writer_device_id,activation_id,hydration_id,worker_id,command_id,seal_id,local_fence_id,preview_fingerprint,journal_digest,opening_json,preview_json,request_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    scope.shopId,
    scope.businessDayId,
    scope.writerEpoch,
    scope.writerDeviceId,
    scope.activationId,
    canonicalOpening.hydrationId,
    actor,
    request.commandId,
    request.sealId,
    request.localFenceId,
    preview.fingerprint,
    request.journalDigest,
    stable(canonicalOpening),
    stable(preview),
    stable(request),
  );
  return readPreparedRecoveryIntent(db, scope)!;
}
function assertOutcome(
  record: Pick<DurablePreparedRecovery, 'scope' | 'preview' | 'request'>,
  outcome: CanonicalManagedClose,
) {
  const { scope, preview, request } = record;
  if (
    !outcome ||
    outcome.state !== 'CLOSED' ||
    outcome.shopId !== scope.shopId ||
    outcome.businessDayId !== scope.businessDayId ||
    outcome.writerEpoch !== scope.writerEpoch ||
    outcome.writerDeviceId !== scope.writerDeviceId ||
    outcome.activationId !== scope.activationId ||
    outcome.sealId !== request.sealId ||
    outcome.localFenceId !== request.localFenceId ||
    outcome.highwater !== 0 ||
    outcome.journalDigest !== request.journalDigest ||
    outcome.endedByWorkerId !== request.expectedWorkerId ||
    outcome.lastAllocatedDisplayOrderNo !== 0 ||
    !Array.isArray(outcome.sessions) ||
    outcome.sessions.length !== 0 ||
    !outcome.reconciliation ||
    !Array.isArray(outcome.reconciliation.lines) ||
    outcome.reconciliation.lines.length !== preview.methods.length ||
    outcome.reconciliation.createdByWorkerId !== request.expectedWorkerId
  )
    throw Error('Canonical prepared recovery outcome mismatch. Preserve local evidence.');
  for (const count of request.counts) {
    const method = preview.methods.find((m) => m.paymentMethodId === count.paymentMethodId)!;
    const matches = outcome.reconciliation.lines.filter(
      (l) => l.paymentMethod?.id === count.paymentMethodId,
    );
    const line = matches[0];
    if (
      matches.length !== 1 ||
      !line ||
      line.paymentMethod.label !== method.label ||
      line.paymentMethod.logicType !== method.logicType ||
      line.expectedMinor !== 0 ||
      line.actualMinor !== count.actualMinor ||
      line.differenceMinor !== count.actualMinor ||
      line.varianceReason !== (count.varianceReason ?? null) ||
      line.varianceReasonCode !== undefined
    )
      throw Error('Canonical prepared recovery counts differ. Preserve local evidence.');
  }
}
export async function acknowledgePreparedRecoveryIntent(
  db: DatabaseSync,
  tx: OperationsTransaction,
  scope: VerifiedWriterEpoch,
  outcome: CanonicalManagedClose,
): Promise<CanonicalManagedClose> {
  transaction(db);
  const record = readPreparedRecoveryIntent(db, scope);
  if (!record) throw Error('Original explicit prepared recovery intent missing.');
  assertOutcome(record, outcome);
  if (record.state === 'ACKED') {
    if (stable(record.outcome) !== stable(outcome))
      throw Error('Prepared recovery close replay conflict.');
    return record.outcome;
  }
  const close = await importCanonicalManagedClose(db, tx, scope, outcome);
  const changed = db
    .prepare(
      "UPDATE operations_writer_prepared_recovery_intents SET state='ACKED',outcome_json=? WHERE shop_id=? AND business_day_id=? AND epoch=? AND state='PENDING'",
    )
    .run(stable(close), scope.shopId, scope.businessDayId, scope.writerEpoch);
  if (changed.changes !== 1) throw Error('Prepared recovery durable acknowledgment conflict.');
  return close;
}
