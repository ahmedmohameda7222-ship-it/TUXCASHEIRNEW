import { randomUUID } from 'node:crypto';
import type { ShopId, DeviceId } from '@tux/domain';
import type { NativeClockSample } from '@tux/application';
import type { SqliteOperationsDatabase, LocalActivationIntent, LocalOpeningIntent, VerifiedWriterEpoch, PreparedActivationProof } from '@tux/persistence/sqlite';
import type { PrimaryReadyHttpGateway } from './primaryReadyConsumer';
import { refreshManagedPrimaryClock } from './managedPrimaryClockRuntime';
import { verifyPreparedStockBaseline } from './managedPrimaryOpening';

type StartupDatabase=Pick<SqliteOperationsDatabase,
 'readManagedOpeningCheckpoint'|'prepareLocalPrimaryOpen'|'hydratePreparedPrimaryOpen'|'readCanonicalPrimaryActivation'|
 'readPendingPrimaryActivation'|'prepareLocalPrimaryActivationIntent'|'persistPreparedActivationProof'|
 'markPrimaryActivationStale'|'importCanonicalPrimaryActivation'|'readPreparedLocalStockBaseline'|
 'prepareInitialAttendanceRequest'|'markInitialAttendanceRequestStale'|'hydratePreparedInitialAttendance'|
 'persistPrimaryClockAnchor'|'transaction'>;
type StartupGateway=Pick<PrimaryReadyHttpGateway,
 'verifyManagedPrimaryPin'|'preparePrimaryOpen'|'acknowledgePrimaryHydration'|'readPrimaryClock'|
 'acknowledgePrimaryStockBaseline'|'prepareInitialAttendance'|'acknowledgeInitialAttendance'|
 'preflightPrimaryActivation'|'commitPrimaryActivation'>;

/** Main-process-only bootstrap. An explicit Start is the only path which can
 * create a new canonical day. A pending activation is resumed before reading
 * stock: a lost server activation ACK may already have started real payroll.
 * Never call this through V1 worker/session mutation or renderer persistence. */
export async function openOrRecoverManagedPrimary(input:{
 database:StartupDatabase;gateway:StartupGateway;shopId:ShopId;deviceId:DeviceId;pin:string;
 allowNewDay:boolean;sample:()=>NativeClockSample;
 synchronizeConfiguration:(shopId:ShopId)=>Promise<unknown>;
 synchronizeInventory:(shopId:ShopId)=>Promise<unknown>;
}){
 const {database:db,gateway,shopId,deviceId,pin}=input;
 const workerId=await gateway.verifyManagedPrimaryPin(pin);
 let checkpoint=await db.readManagedOpeningCheckpoint(shopId,deviceId);
 if(!checkpoint&&!input.allowNewDay)return {state:'START_REQUIRED' as const};
 if(checkpoint&&checkpoint.intent.workerId!==workerId)return {state:'ORIGINAL_WORKER_REQUIRED' as const};
 const opening:LocalOpeningIntent=checkpoint?.intent??await db.prepareLocalPrimaryOpen({shopId,deviceId,workerId,activationId:randomUUID(),hydrationId:randomUUID()});
 if(!checkpoint?.scope){
  await input.synchronizeConfiguration(shopId);
  const remote=await gateway.preparePrimaryOpen(opening,pin);
  if(remote.state==='RECOVERY_REQUIRED')return remote;
  const hydration=await db.hydratePreparedPrimaryOpen(remote);
  await gateway.acknowledgePrimaryHydration(opening,hydration);
  checkpoint=await db.readManagedOpeningCheckpoint(shopId,deviceId);
 }
 if(!checkpoint?.scope||!checkpoint.hydration)throw Error('Prepared opening checkpoint missing.');
 const scope:VerifiedWriterEpoch=checkpoint.scope;
 const clock=()=>refreshManagedPrimaryClock({database:db,gateway,intent:opening,businessDayId:scope.businessDayId,sample:input.sample});
 const readiness=async()=>{
  const result=await clock();
  if(result.state!=='CONTINUE_EXISTING')return {state:result.state,businessDayId:scope.businessDayId};
  return {state:'ACTIVE' as const,businessDayId:scope.businessDayId,scope,workerId};
 };
 if(await db.readCanonicalPrimaryActivation(scope))return readiness();

 // A locally durable proof can have a server-committed outcome already. Do not
 // discard or replace it when transport fails or when local time passes 06:00.
 const attempt=async(intent:LocalActivationIntent,existingProof:PreparedActivationProof|null)=>{
  let proof=existingProof;
  if(!proof){
   const remote=await gateway.preflightPrimaryActivation(intent,pin);
   if(remote.state!=='PREFLIGHT_VERIFIED_NOT_ACTIVE'){
    if(remote.state==='SYNC_REQUIRED')await db.markPrimaryActivationStale(scope,{...remote,state:'SYNC_REQUIRED'});
    return remote.state;
   }
   proof=await db.persistPreparedActivationProof(scope,remote);
  }
  const result=await gateway.commitPrimaryActivation(proof,pin);
  if(result.state==='SERVER_ACTIVATED'){await db.importCanonicalPrimaryActivation(scope,result);return 'SERVER_ACTIVATED' as const;}
  if(result.state==='SYNC_REQUIRED')await db.markPrimaryActivationStale(scope,{...result,state:'SYNC_REQUIRED'});
  return result.state;
 };
 const pending=await db.readPendingPrimaryActivation(scope);
 if(pending){
  if(pending.intent.workerId!==workerId) return {state:'ORIGINAL_WORKER_REQUIRED' as const};
  const result=await attempt(pending.intent,pending.proof);
  if(result==='SERVER_ACTIVATED')return readiness();
  if(result==='RECOVERY_REQUIRED')return {state:result,businessDayId:scope.businessDayId};
 }
 const time=await clock();
 if(time.state!=='CONTINUE_EXISTING')return {state:time.state,businessDayId:scope.businessDayId};
 await gateway.acknowledgePrimaryHydration(opening,checkpoint.hydration);
 for(let retries=0;retries<2;retries++){
  await input.synchronizeConfiguration(shopId);
  const stock=await verifyPreparedStockBaseline({database:db,gateway,intent:opening,synchronizeInventory:input.synchronizeInventory});
  if(stock.state!=='BASELINE_RECORDED')return {state:stock.state,businessDayId:scope.businessDayId};
  checkpoint=await db.readManagedOpeningCheckpoint(shopId,deviceId);
  if(!checkpoint?.hydration)throw Error('Prepared opening proof missing.');
  let reservation=checkpoint.reservation;
  if(!reservation){
   const request=await db.prepareInitialAttendanceRequest(opening,stock.proof);
   const canonical=await gateway.prepareInitialAttendance(opening,request,pin);
   if(canonical.state==='SYNC_REQUIRED'){await db.markInitialAttendanceRequestStale(opening,canonical);continue;}
   if(canonical.state==='RECOVERY_REQUIRED')return canonical;
   if(!canonical.reservationOnly) return {state:'ATTENDANCE_REVIEW_REQUIRED' as const,businessDayId:scope.businessDayId};
   const p=await db.hydratePreparedInitialAttendance(opening,canonical);
   reservation={...p,reservationOnly:true};
  }
  if(!reservation.reservationOnly)return {state:'ATTENDANCE_REVIEW_REQUIRED' as const,businessDayId:scope.businessDayId};
  await gateway.acknowledgeInitialAttendance(opening,{activationId:reservation.activationId,workerSessionId:reservation.workerSessionId,digest:reservation.digest});
  const configurationVersion=await db.transaction(async(tx)=>(await tx.configuration.getForShop(shopId))?.version);
  if(!configurationVersion)throw Error('Current configuration unavailable.');
  const intent=await db.prepareLocalPrimaryActivationIntent(scope,{...scope,attemptId:randomUUID(),workerId,workerSessionId:reservation.workerSessionId,hydrationId:opening.hydrationId,genesisDigest:checkpoint.hydration.genesisDigest,stockProofId:stock.proof.proofId,configurationVersion,attendanceDigest:reservation.digest});
  const result=await attempt(intent,null);
  if(result==='SERVER_ACTIVATED')return readiness();
  if(result==='RECOVERY_REQUIRED')return {state:result,businessDayId:scope.businessDayId};
 }
 return {state:'WAITING_FOR_STOCK_SYNC' as const,businessDayId:scope.businessDayId};
}
