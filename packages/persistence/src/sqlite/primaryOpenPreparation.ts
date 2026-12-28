import type { DatabaseSync } from 'node:sqlite';
import {
  createOpenBusinessDay,
  instant,
  parseEntityId,
  type BusinessDayId,
  type DeviceId,
  type ShopId,
  type WorkerId,
  type Instant,
} from '@tux/domain';
import type { OperationsTransaction } from '../contracts';
import {
  persistWriterEpoch,
  primaryJournalGenesis,
  readVerifiedWriterState,
  type VerifiedWriterEpoch,
} from './primaryWriterJournal';
export interface LocalOpeningIntent {
  readonly shopId: ShopId;
  readonly deviceId: DeviceId;
  readonly workerId: WorkerId;
  readonly activationId: string;
  readonly hydrationId: string;
}
export interface ServerPreparedOpening extends VerifiedWriterEpoch {
  readonly state: 'SERVER_PREPARED';
  readonly workerId: WorkerId;
  readonly configurationVersion: number;
  readonly startedAt: Instant;
  readonly serverNow: Instant;
  readonly requiresPreviousDayClose: boolean;
}
export interface LocalHydrationProof {
  readonly state: 'LOCAL_PREPARED';
  readonly businessDayId: BusinessDayId;
  readonly activationId: string;
  readonly hydrationId: string;
  readonly genesisDigest: string;
}
function verifyIntent(i: LocalOpeningIntent) {
  for (const id of [i.shopId, i.deviceId, i.workerId, i.activationId, i.hydrationId])
    parseEntityId(id);
}
function storedIntent(row: Record<string, unknown>): LocalOpeningIntent {
  return {
    shopId: parseEntityId<ShopId>(String(row.shop_id)),
    deviceId: parseEntityId<DeviceId>(String(row.device_id)),
    workerId: parseEntityId<WorkerId>(String(row.worker_id)),
    activationId: parseEntityId(String(row.activation_id)),
    hydrationId: parseEntityId(String(row.hydration_id)),
  };
}
export function prepareLocalPrimaryOpen(
  db: DatabaseSync,
  request: LocalOpeningIntent,
): LocalOpeningIntent {
  if (!db.isTransaction) throw Error('Local opening must be atomic.');
  verifyIntent(request);
  const old = db
    .prepare(
      `SELECT i.* FROM operations_writer_open_intents i LEFT JOIN operations_writer_open_hydrations h ON h.activation_id=i.activation_id LEFT JOIN operations_writer_canonical_close_acks c ON c.activation_id=i.activation_id WHERE i.shop_id=? AND c.activation_id IS NULL ORDER BY i.rowid DESC LIMIT 1`,
    )
    .get(request.shopId);
  if (old) {
    const previous = storedIntent(old);
    if (previous.deviceId !== request.deviceId || previous.workerId !== request.workerId)
      throw Error('Existing opening needs the original authenticated worker and device.');
    return previous;
  }
  if (
    db
      .prepare(
        'SELECT 1 FROM operations_writer_open_intents WHERE activation_id=? OR hydration_id=?',
      )
      .get(request.activationId, request.hydrationId)
  )
    throw Error('Prior completed opening identity cannot be reused.');
  if (
    !db.prepare('SELECT 1 FROM shops WHERE id=? AND active=1').get(request.shopId) ||
    !db
      .prepare('SELECT 1 FROM devices WHERE shop_id=? AND id=? AND active=1')
      .get(request.shopId, request.deviceId) ||
    !db
      .prepare('SELECT 1 FROM workers WHERE shop_id=? AND id=? AND active=1')
      .get(request.shopId, request.workerId)
  )
    throw Error('Local opening authority unavailable.');
  if (
    db
      .prepare("SELECT 1 FROM business_days WHERE shop_id=? AND status='OPEN'")
      .get(request.shopId) ||
    db
      .prepare(
        'SELECT 1 FROM outbox_events WHERE shop_id=? AND (delivered_at IS NULL OR quarantined_at IS NOT NULL OR permanent_failure_reason IS NOT NULL OR blocked_by_event_id IS NOT NULL)',
      )
      .get(request.shopId)
  )
    throw Error('Existing Business Day or unsynced work must be recovered first.');
  db.prepare(
    'INSERT INTO operations_writer_open_intents(shop_id,device_id,worker_id,activation_id,hydration_id) VALUES(?,?,?,?,?)',
  ).run(
    request.shopId,
    request.deviceId,
    request.workerId,
    request.activationId,
    request.hydrationId,
  );
  return request;
}
export async function hydratePreparedPrimaryOpen(
  db: DatabaseSync,
  tx: OperationsTransaction,
  server: ServerPreparedOpening,
): Promise<LocalHydrationProof> {
  if (
    !db.isTransaction ||
    server.state !== 'SERVER_PREPARED' ||
    !Number.isSafeInteger(server.configurationVersion) ||
    server.configurationVersion < 1 ||
    !Number.isSafeInteger(server.writerEpoch) ||
    server.writerEpoch < 1 ||
    typeof server.requiresPreviousDayClose !== 'boolean'
  )
    throw Error('Invalid prepared opening.');
  const row = db
    .prepare('SELECT * FROM operations_writer_open_intents WHERE shop_id=? AND activation_id=?')
    .get(server.shopId, server.activationId);
  if (!row) throw Error('Original durable opening intent missing.');
  const intent = storedIntent(row);
  if (
    intent.activationId !== server.activationId ||
    intent.deviceId !== server.writerDeviceId ||
    intent.workerId !== server.workerId
  )
    throw Error('Canonical opening does not match the saved intent.');
  const startedAt = instant(server.startedAt),
    serverNow = instant(server.serverNow);
  if (serverNow < startedAt) throw Error('Canonical opening timestamp invalid.');
  const genesis = primaryJournalGenesis(server),
    existing = db
      .prepare(
        'SELECT * FROM operations_writer_open_hydrations WHERE shop_id=? AND activation_id=?',
      )
      .get(server.shopId, server.activationId);
  if (existing) {
    if (
      existing.business_day_id !== server.businessDayId ||
      existing.epoch !== server.writerEpoch ||
      existing.activation_id !== server.activationId ||
      existing.hydration_id !== intent.hydrationId ||
      existing.worker_id !== server.workerId ||
      existing.configuration_version !== server.configurationVersion ||
      existing.started_at !== startedAt ||
      existing.genesis_digest !== genesis ||
      readVerifiedWriterState(db, server) !== 'OPEN'
    )
      throw Error('Prepared hydration identity conflict. Preserve local evidence.');
  } else {
    const config = await tx.configuration.getForShop(server.shopId);
    if (config?.version !== server.configurationVersion)
      throw Error('Canonical opening configuration must be synchronized first.');
    if (await tx.businessDays.getOpenForShop(server.shopId))
      throw Error('Existing local day must be recovered, not overwritten.');
    if (
      db
        .prepare(
          'SELECT 1 FROM outbox_events WHERE shop_id=? AND (delivered_at IS NULL OR quarantined_at IS NOT NULL OR permanent_failure_reason IS NOT NULL OR blocked_by_event_id IS NOT NULL)',
        )
        .get(server.shopId)
    )
      throw Error('Existing local work must be recovered first.');
    await tx.businessDays.put(
      createOpenBusinessDay({
        id: server.businessDayId,
        shopId: server.shopId,
        startedAt,
        startedByWorkerId: server.workerId,
      }),
    );
    persistWriterEpoch(db, server);
    db.prepare(
      'INSERT INTO operations_writer_open_hydrations(shop_id,business_day_id,epoch,activation_id,hydration_id,worker_id,configuration_version,started_at,genesis_digest) VALUES(?,?,?,?,?,?,?,?,?)',
    ).run(
      server.shopId,
      server.businessDayId,
      server.writerEpoch,
      server.activationId,
      intent.hydrationId,
      server.workerId,
      server.configurationVersion,
      startedAt,
      genesis,
    );
  }
  const day = await tx.businessDays.getOpenForShop(server.shopId);
  if (
    !day ||
    day.id !== server.businessDayId ||
    day.startedAt !== startedAt ||
    day.startedByWorkerId !== server.workerId ||
    day.lastAllocatedDisplayOrderNo !== 0
  )
    throw Error('Prepared local day mismatch.');
  return {
    state: 'LOCAL_PREPARED',
    businessDayId: server.businessDayId,
    activationId: server.activationId,
    hydrationId: intent.hydrationId,
    genesisDigest: genesis,
  };
}

/** Read-only durable bootstrap snapshot. A reboot never creates a replacement
 * day or payroll identity merely to recover a lost network acknowledgement. */
export function readManagedOpeningCheckpoint(db:DatabaseSync,shopId:ShopId,deviceId:DeviceId){
 if(!db.isTransaction)throw Error('Opening checkpoint requires transaction.');
 const i=db.prepare(`SELECT i.* FROM operations_writer_open_intents i LEFT JOIN operations_writer_canonical_close_acks c ON c.activation_id=i.activation_id WHERE i.shop_id=? AND c.activation_id IS NULL ORDER BY i.rowid DESC LIMIT 1`).get(shopId);
 if(!i)return null;const intent=storedIntent(i);
 if(intent.deviceId!==deviceId)throw Error('Existing opening belongs to a different primary.');
 const h=db.prepare('SELECT * FROM operations_writer_open_hydrations WHERE shop_id=? AND activation_id=?').get(shopId,intent.activationId);
 if(!h)return {intent,scope:null,hydration:null,reservation:null};
 const scope:VerifiedWriterEpoch={shopId,businessDayId:parseEntityId<BusinessDayId>(String(h.business_day_id)),writerEpoch:Number(h.epoch),writerDeviceId:deviceId,activationId:intent.activationId};
 const hydration:LocalHydrationProof={state:'LOCAL_PREPARED',businessDayId:scope.businessDayId,activationId:intent.activationId,hydrationId:intent.hydrationId,genesisDigest:String(h.genesis_digest)};
 const a=db.prepare('SELECT * FROM operations_writer_initial_attendance WHERE shop_id=? AND activation_id=?').get(shopId,intent.activationId);
 const reservation=a?{activationId:intent.activationId,workerSessionId:parseEntityId<import('@tux/domain').WorkerSessionId>(String(a.worker_session_id)),digest:String(a.digest),reservationOnly:a.reservation_only===1}:null;
 return {intent,scope,hydration,reservation};
}
