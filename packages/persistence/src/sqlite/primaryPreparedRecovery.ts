import type { DatabaseSync } from 'node:sqlite';
import type { LocalOpeningIntent } from './primaryOpenPreparation';
import {
  fenceWriterForRemoteClose,
  prepareWriterClose,
  primaryJournalGenesis,
  type StrictRemoteCloseProof,
  type VerifiedWriterEpoch,
} from './primaryWriterJournal';
export interface PreparedEmptyServerPreview {
  readonly state: 'PREPARED_EMPTY_RECONCILIATION_REQUIRED';
  readonly shopId: string;
  readonly businessDayId: string;
  readonly writerEpoch: number;
  readonly activationId: string;
  readonly hydrationId: string;
  readonly genesisDigest: string;
  readonly requiredHighwater: 0;
  readonly fingerprint: string;
}
export interface PreparedEmptyLocalFence extends StrictRemoteCloseProof {
  readonly shopId: string;
  readonly businessDayId: string;
  readonly activationId: string;
  readonly hydrationId: string;
  readonly previewFingerprint: string;
}
/** Caller must authenticate canonical server preview, request explicit recovery,
 * and run within a managed BEGIN IMMEDIATE transaction that rolls back on ANY
 * error. Never invoke as background startup or assume no canonical attendance.
 * Strict existing draft/journal fences are reused; the local day stays OPEN
 * until a server-authorized reconciliation completes. */
export function fencePreparedEmptyDay(
  db: DatabaseSync,
  scope: VerifiedWriterEpoch,
  intent: LocalOpeningIntent,
  sealId: string,
  localFenceId: string,
  preview: PreparedEmptyServerPreview,
): PreparedEmptyLocalFence {
  if (!db.isTransaction) throw Error('Prepared recovery requires atomic transaction.');
  const genesis = primaryJournalGenesis(scope);
  if (
    preview.state !== 'PREPARED_EMPTY_RECONCILIATION_REQUIRED' ||
    preview.shopId !== scope.shopId ||
    preview.businessDayId !== scope.businessDayId ||
    preview.writerEpoch !== scope.writerEpoch ||
    preview.activationId !== scope.activationId ||
    preview.hydrationId !== intent.hydrationId ||
    preview.genesisDigest !== genesis ||
    preview.requiredHighwater !== 0 ||
    !/^[a-f0-9]{64}$/.test(preview.fingerprint)
  )
    throw Error('Canonical prepared recovery preview mismatch.');
  if (
    intent.shopId !== scope.shopId ||
    intent.deviceId !== scope.writerDeviceId ||
    intent.activationId !== scope.activationId
  )
    throw Error('Prepared opening identity mismatch.');
  const h = db
    .prepare(
      'SELECT * FROM operations_writer_open_hydrations WHERE shop_id=? AND business_day_id=? AND epoch=? AND activation_id=? AND hydration_id=? AND worker_id=?',
    )
    .get(
      scope.shopId,
      scope.businessDayId,
      scope.writerEpoch,
      scope.activationId,
      intent.hydrationId,
      intent.workerId,
    );
  const w = db
    .prepare(
      'SELECT * FROM operations_writer_state WHERE shop_id=? AND business_day_id=? AND epoch=? AND activation_id=? AND writer_device_id=?',
    )
    .get(
      scope.shopId,
      scope.businessDayId,
      scope.writerEpoch,
      scope.activationId,
      scope.writerDeviceId,
    );
  const day = db
    .prepare('SELECT * FROM business_days WHERE shop_id=? AND id=?')
    .get(scope.shopId, scope.businessDayId);
  if (
    !h ||
    h.genesis_digest !== genesis ||
    !w ||
    w.highwater !== 0 ||
    w.journal_digest !== genesis ||
    !day ||
    day.status !== 'OPEN' ||
    day.started_at !== h.started_at ||
    day.started_by_worker_id !== intent.workerId ||
    day.last_allocated_display_order_no !== 0
  )
    throw Error('Prepared day is not an exact empty local opening.');
  for (const table of [
    'orders',
    'expenses',
    'inventory_movements',
    'reconciliations',
    'worker_sessions',
    'audit_events',
    'outbox_events',
    'operations_writer_initial_attendance',
    'operations_writer_initial_attendance_scope',
    'operations_command_receipts',
    'operations_writer_journal',
    'operations_writer_negative_receipts',
    'operations_writer_local_intents',
  ]) {
    if (
      db
        .prepare(`SELECT 1 FROM ${table} WHERE shop_id=? AND business_day_id=? LIMIT 1`)
        .get(scope.shopId, scope.businessDayId)
    )
      throw Error(
        'Prepared recovery has local facts or unresolved authority. Preserve all local evidence.',
      );
  }
  if (
    db
      .prepare(
        "SELECT 1 FROM operations_writer_initial_attendance_requests WHERE shop_id=? AND business_day_id=? AND state='PENDING'",
      )
      .get(scope.shopId, scope.businessDayId)
  )
    throw Error('Initial attendance response must be recovered first.');
  prepareWriterClose(db, scope, sealId);
  const proof = fenceWriterForRemoteClose(db, scope, sealId, localFenceId);
  if (proof.highwater !== 0 || proof.journalDigest !== genesis)
    throw Error('Prepared recovery journal is not empty.');
  return {
    ...proof,
    shopId: scope.shopId,
    businessDayId: scope.businessDayId,
    activationId: scope.activationId,
    hydrationId: intent.hydrationId,
    previewFingerprint: preview.fingerprint,
  };
}
