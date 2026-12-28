import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  instant,
  parseEntityId,
  type BusinessDayId,
  type ShopId,
  type WorkerId,
  type WorkerSessionId,
  type Instant,
} from '@tux/domain';
import type { OperationsTransaction } from '../contracts';
import type { LocalOpeningIntent } from './primaryOpenPreparation';
import type { LocalStockBaselineProof } from './primaryStockBaseline';
export interface InitialAttendanceRequest {
  readonly activationId: string;
  readonly stockProofId: string;
  readonly configurationVersion: number;
}
export interface PreparedInitialAttendance extends InitialAttendanceRequest {
  readonly state: 'ATTENDANCE_PREPARED';
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId;
  readonly workerId: WorkerId;
  readonly workerSessionId: WorkerSessionId;
  readonly startedAt: Instant;
  readonly reservationOnly:boolean;
  readonly requiresPreviousDayClose: boolean;
}
export interface InitialAttendanceProof {
  readonly activationId: string;
  readonly workerSessionId: WorkerSessionId;
  readonly digest: string;
}
function hydration(db: DatabaseSync, intent: LocalOpeningIntent) {
  if (!db.isTransaction) throw Error('Initial attendance requires atomic transaction.');
  const h = db
    .prepare(
      'SELECT * FROM operations_writer_open_hydrations WHERE shop_id=? AND activation_id=? AND hydration_id=? AND worker_id=?',
    )
    .get(intent.shopId, intent.activationId, intent.hydrationId, intent.workerId);
  if (!h) throw Error('Prepared opening hydration required.');
  return h;
}
function pending(db: DatabaseSync, intent: LocalOpeningIntent) {
  return db
    .prepare(
      "SELECT * FROM operations_writer_initial_attendance_requests WHERE shop_id=? AND activation_id=? AND state='PENDING'",
    )
    .get(intent.shopId, intent.activationId);
}
export async function prepareInitialAttendanceRequest(
  db: DatabaseSync,
  tx: OperationsTransaction,
  intent: LocalOpeningIntent,
  proof: LocalStockBaselineProof,
): Promise<InitialAttendanceRequest> {
  const h = hydration(db, intent),
    old = pending(db, intent);
  if (old)
    return {
      activationId: intent.activationId,
      stockProofId: String(old.stock_proof_id),
      configurationVersion: Number(old.configuration_version),
    };
  if (
    proof.activationId !== intent.activationId ||
    !db
      .prepare(
        'SELECT 1 FROM operations_writer_stock_baselines WHERE shop_id=? AND activation_id=? AND proof_id=? AND watermark=? AND digest=?',
      )
      .get(intent.shopId, intent.activationId, proof.proofId, proof.watermark, proof.digest)
  )
    throw Error('Exact stock baseline proof required.');
  const config = await tx.configuration.getForShop(intent.shopId);
  if (!config) throw Error('Current configuration unavailable.');
  db.prepare(
    "INSERT INTO operations_writer_initial_attendance_requests(shop_id,business_day_id,epoch,activation_id,stock_proof_id,configuration_version,state) VALUES(?,?,?,?,?,?,'PENDING')",
  ).run(
    intent.shopId,
    h.business_day_id!,
    h.epoch!,
    intent.activationId,
    proof.proofId,
    config.version,
  );
  return {
    activationId: intent.activationId,
    stockProofId: proof.proofId,
    configurationVersion: config.version,
  };
}
export function markInitialAttendanceRequestStale(
  db: DatabaseSync,
  intent: LocalOpeningIntent,
  request: InitialAttendanceRequest,
) {
  hydration(db, intent);
  const old = pending(db, intent);
  if (
    !old ||
    request.activationId !== intent.activationId ||
    old.stock_proof_id !== request.stockProofId ||
    old.configuration_version !== request.configurationVersion ||
    db
      .prepare(
        'SELECT 1 FROM operations_writer_initial_attendance WHERE shop_id=? AND activation_id=?',
      )
      .get(intent.shopId, intent.activationId)
  )
    throw Error('Exact stale attendance response required.');
  db.prepare(
    "UPDATE operations_writer_initial_attendance_requests SET state='STALE' WHERE shop_id=? AND activation_id=? AND stock_proof_id=? AND configuration_version=? AND state='PENDING'",
  ).run(intent.shopId, intent.activationId, request.stockProofId, request.configurationVersion);
}
export async function hydratePreparedInitialAttendance(
  db: DatabaseSync,
  tx: OperationsTransaction,
  intent: LocalOpeningIntent,
  server: PreparedInitialAttendance,
): Promise<InitialAttendanceProof> {
  const h = hydration(db, intent),
    request = pending(db, intent);
  if (
    !request ||
    server.state !== 'ATTENDANCE_PREPARED' ||
    typeof server.reservationOnly!=='boolean' ||
    server.shopId !== intent.shopId ||
    server.businessDayId !== h.business_day_id ||
    server.activationId !== intent.activationId ||
    server.workerId !== intent.workerId ||
    server.stockProofId !== request.stock_proof_id ||
    server.configurationVersion !== request.configuration_version
  )
    throw Error('Canonical attendance does not match the saved request.');
  const sessionId = parseEntityId<WorkerSessionId>(server.workerSessionId),
    startedAt = instant(server.startedAt);
  if (startedAt < instant(String(h.started_at)))
    throw Error('Canonical attendance precedes prepared day.');
  const digest = createHash('sha256')
    .update(
      `TUX_MANAGED_ATTENDANCE_V1:${server.shopId}:${server.businessDayId}:${server.workerId}:${sessionId}:${startedAt}`,
    )
    .digest('hex');
  const old = db
    .prepare(
      'SELECT * FROM operations_writer_initial_attendance WHERE shop_id=? AND activation_id=?',
    )
    .get(intent.shopId, intent.activationId);
  if (old) {
    if (
      old.business_day_id !== server.businessDayId ||
      old.activation_id !== server.activationId ||
      old.worker_session_id !== sessionId ||
      old.worker_id !== server.workerId ||
      old.started_at !== startedAt ||
      old.digest !== digest || old.reservation_only!==(server.reservationOnly?1:0)
    )
      throw Error('Initial attendance proof identity conflict.');
  } else {
    if ((await tx.workerSessions.listByBusinessDay(server.businessDayId)).length !== 0)
      throw Error('Existing attendance requires recovery; not silently adopted.');
    if(!server.reservationOnly){
    db.prepare(
      'INSERT INTO operations_writer_initial_attendance_scope(singleton,shop_id,business_day_id,worker_id,worker_session_id,started_at) VALUES(1,?,?,?,?,?)',
    ).run(server.shopId, server.businessDayId, server.workerId, sessionId, startedAt);
    await tx.workerSessions.put({
      id: sessionId,
      shopId: server.shopId,
      businessDayId: server.businessDayId,
      workerId: server.workerId,
      startedAt,
      endedAt: null,
    });
    db.prepare('DELETE FROM operations_writer_initial_attendance_scope WHERE singleton=1').run();
    }
    db.prepare(
      'INSERT INTO operations_writer_initial_attendance(shop_id,business_day_id,epoch,activation_id,worker_id,worker_session_id,stock_proof_id,configuration_version,started_at,digest,reservation_only) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      server.shopId,
      server.businessDayId,
      h.epoch!,
      server.activationId,
      server.workerId,
      sessionId,
      server.stockProofId,
      server.configurationVersion,
      startedAt,
      digest,
      server.reservationOnly?1:0,
    );
  }
  const sessions = await tx.workerSessions.listByBusinessDay(server.businessDayId);
  if(server.reservationOnly){if(sessions.length!==0)throw Error('Reserved attendance must not create wage session.');}
  else if (
    sessions.length !== 1 ||
    sessions[0]!.id !== sessionId ||
    sessions[0]!.workerId !== server.workerId ||
    sessions[0]!.startedAt !== startedAt ||
    sessions[0]!.endedAt !== null
  )
    throw Error('Initial local attendance mismatch.');
  return { activationId: server.activationId, workerSessionId: sessionId, digest };
}
