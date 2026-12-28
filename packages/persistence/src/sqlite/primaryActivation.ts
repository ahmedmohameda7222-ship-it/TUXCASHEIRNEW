import type { DatabaseSync } from 'node:sqlite';
import { instant,parseEntityId,type Instant,type WorkerId,type WorkerSessionId } from '@tux/domain';
import type {OperationsTransaction} from '../contracts';
import type {VerifiedWriterEpoch} from './primaryWriterJournal';
import {primaryJournalGenesis,readVerifiedWriterState} from './primaryWriterJournal';
export interface LocalActivationIntent extends VerifiedWriterEpoch {
 readonly attemptId:string;readonly workerId:WorkerId;readonly workerSessionId:WorkerSessionId;readonly hydrationId:string;readonly genesisDigest:string;readonly stockProofId:string;readonly configurationVersion:number;readonly attendanceDigest:string;
}
export interface PreparedActivationProof extends VerifiedWriterEpoch {
 readonly state:'PREFLIGHT_VERIFIED_NOT_ACTIVE';readonly attemptId:string;readonly workerId:WorkerId;readonly workerSessionId:WorkerSessionId;readonly hydrationId:string;readonly genesisDigest:string;readonly stockProofId:string;readonly configurationVersion:number;readonly attendanceDigest:string;readonly proofDigest:string;
}
export interface CanonicalPrimaryActivation extends VerifiedWriterEpoch {
 readonly state:'SERVER_ACTIVATED';readonly attemptId:string;readonly proofDigest:string;readonly workerId:WorkerId;readonly workerSessionId:WorkerSessionId;readonly startedAt:Instant;readonly configurationVersion:number;readonly stockProofId:string;
}
const SHA=/^[0-9a-f]{64}$/;
function stable(v:unknown):string{if(v===null||typeof v!=='object'){const result=JSON.stringify(v);if(result===undefined)throw Error('Activation data invalid.');return result;}if(Array.isArray(v))return '['+v.map(stable).join(',')+']';return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable((v as Record<string,unknown>)[k])).join(',')+'}';}
function verifyScope(db:DatabaseSync, scope:VerifiedWriterEpoch,value:VerifiedWriterEpoch){
 if(!db.isTransaction||value.shopId!==scope.shopId||value.businessDayId!==scope.businessDayId||value.writerEpoch!==scope.writerEpoch||value.writerDeviceId!==scope.writerDeviceId||value.activationId!==scope.activationId)throw Error('Primary activation scope mismatch.');
 if(readVerifiedWriterState(db,scope)!=='OPEN')throw Error('Primary activation requires an open prepared day.');
}
export function readPendingPrimaryActivation(db:DatabaseSync,scope:VerifiedWriterEpoch){
 if(!db.isTransaction)throw Error('Activation intent requires transaction.');
 const rows=db.prepare("SELECT i.* FROM operations_writer_activation_intents i WHERE i.shop_id=? AND i.business_day_id=? AND i.epoch=? AND i.activation_id=? AND i.state='PENDING' AND NOT EXISTS(SELECT 1 FROM operations_writer_activation_acks a WHERE a.activation_id=i.activation_id)").all(scope.shopId,scope.businessDayId,scope.writerEpoch,scope.activationId);
 if(rows.length>1)throw Error('Multiple activation intents require review.');const row=rows[0];if(!row)return null;
 const intent=JSON.parse(String(row.intent_json)) as LocalActivationIntent;
 const proof=db.prepare('SELECT proof_json FROM operations_writer_activation_preflights WHERE attempt_id=?').get(intent.attemptId);
 return {intent,proof:proof?JSON.parse(String(proof.proof_json)) as PreparedActivationProof:null};
}
export async function prepareLocalPrimaryActivationIntent(db:DatabaseSync,tx:OperationsTransaction,scope:VerifiedWriterEpoch,intent:LocalActivationIntent){
 verifyScope(db,scope,intent);const prior=readPendingPrimaryActivation(db,scope);if(prior){if(prior.intent.workerId!==intent.workerId)throw Error('Original activation worker required.');return prior.intent;}
 for(const id of [intent.attemptId,intent.workerId,intent.workerSessionId,intent.hydrationId,intent.stockProofId])parseEntityId(id);
 if(intent.genesisDigest!==primaryJournalGenesis(scope)||!SHA.test(intent.attendanceDigest)||!Number.isSafeInteger(intent.configurationVersion)||intent.configurationVersion<1)throw Error('Activation intent invalid.');
 const h=db.prepare('SELECT * FROM operations_writer_open_hydrations WHERE shop_id=? AND business_day_id=? AND activation_id=?').get(scope.shopId,scope.businessDayId,scope.activationId),a=db.prepare('SELECT * FROM operations_writer_initial_attendance WHERE shop_id=? AND business_day_id=? AND activation_id=?').get(scope.shopId,scope.businessDayId,scope.activationId),stock=db.prepare('SELECT 1 FROM operations_writer_stock_baselines WHERE shop_id=? AND business_day_id=? AND activation_id=? AND proof_id=?').get(scope.shopId,scope.businessDayId,scope.activationId,intent.stockProofId);
 if(!h||h.hydration_id!==intent.hydrationId||h.genesis_digest!==intent.genesisDigest||!a||a.reservation_only!==1||a.worker_id!==intent.workerId||a.worker_session_id!==intent.workerSessionId||a.digest!==intent.attendanceDigest||!stock||(await tx.configuration.getForShop(scope.shopId))?.version!==intent.configurationVersion||(await tx.workerSessions.listByBusinessDay(scope.businessDayId)).length!==0)throw Error('Activation requires exact prepared local evidence.');
 db.prepare("INSERT INTO operations_writer_activation_intents(shop_id,business_day_id,epoch,activation_id,attempt_id,intent_json,state) VALUES(?,?,?,?,?,?,'PENDING')").run(scope.shopId,scope.businessDayId,scope.writerEpoch,scope.activationId,intent.attemptId,stable(intent));return intent;
}
export function markPrimaryActivationStale(db:DatabaseSync,scope:VerifiedWriterEpoch,response:{state:'SYNC_REQUIRED';businessDayId:string;attemptId:string}){
 const pending=readPendingPrimaryActivation(db,scope);if(response.state!=='SYNC_REQUIRED'||response.businessDayId!==scope.businessDayId||!pending||pending.intent.attemptId!==response.attemptId)throw Error('Exact stale activation response required.');
 db.prepare("UPDATE operations_writer_activation_intents SET state='STALE' WHERE shop_id=? AND business_day_id=? AND epoch=? AND attempt_id=? AND state='PENDING'").run(scope.shopId,scope.businessDayId,scope.writerEpoch,response.attemptId);
}
export function readCanonicalPrimaryActivation(db:DatabaseSync,scope:VerifiedWriterEpoch){
 if(!db.isTransaction)throw Error('Activation read requires transaction.');
 const row=db.prepare('SELECT outcome_json FROM operations_writer_activation_acks WHERE shop_id=? AND business_day_id=? AND epoch=? AND activation_id=?').get(scope.shopId,scope.businessDayId,scope.writerEpoch,scope.activationId);return row?JSON.parse(String(row.outcome_json)) as CanonicalPrimaryActivation:null;
}
export async function persistPreparedActivationProof(db:DatabaseSync,tx:OperationsTransaction,scope:VerifiedWriterEpoch,p:PreparedActivationProof){
 verifyScope(db,scope,p);const pending=readPendingPrimaryActivation(db,scope);const {state:_state,proofDigest:_digest,...plain}=p;if(!pending||stable(pending.intent)!==stable(plain))throw Error('Exact durable activation intent required.');\n for(const id of [p.attemptId,p.workerId,p.workerSessionId,p.hydrationId,p.stockProofId])parseEntityId(id);
 if(p.state!=='PREFLIGHT_VERIFIED_NOT_ACTIVE'||!SHA.test(p.genesisDigest)||!SHA.test(p.attendanceDigest)||!SHA.test(p.proofDigest)||p.genesisDigest!==primaryJournalGenesis(scope)||!Number.isSafeInteger(p.configurationVersion)||p.configurationVersion<1)throw Error('Activation proof invalid.');
 const h=db.prepare('SELECT * FROM operations_writer_open_hydrations WHERE shop_id=? AND business_day_id=? AND epoch=? AND activation_id=?').get(scope.shopId,scope.businessDayId,scope.writerEpoch,scope.activationId),a=db.prepare('SELECT * FROM operations_writer_initial_attendance WHERE shop_id=? AND business_day_id=? AND epoch=? AND activation_id=?').get(scope.shopId,scope.businessDayId,scope.writerEpoch,scope.activationId);
 const stock=db.prepare('SELECT 1 FROM operations_writer_stock_baselines WHERE shop_id=? AND business_day_id=? AND epoch=? AND activation_id=? AND proof_id=?').get(scope.shopId,scope.businessDayId,scope.writerEpoch,scope.activationId,p.stockProofId);
 if(!h||h.hydration_id!==p.hydrationId||h.genesis_digest!==p.genesisDigest||h.worker_id!==p.workerId||!a||a.reservation_only!==1||a.worker_id!==p.workerId||a.worker_session_id!==p.workerSessionId||a.digest!==p.attendanceDigest||!stock||(await tx.configuration.getForShop(scope.shopId))?.version!==p.configurationVersion|| (await tx.workerSessions.listByBusinessDay(scope.businessDayId)).length!==0)throw Error('Exact local opening, stock and reserved attendance proof required.');
 const existing=db.prepare('SELECT * FROM operations_writer_activation_preflights WHERE attempt_id=?').get(p.attemptId),serialized=stable(p);
 if(existing){if(existing.shop_id!==scope.shopId||existing.business_day_id!==scope.businessDayId||existing.proof_digest!==p.proofDigest||existing.proof_json!==serialized)throw Error('Activation attempt identity conflict.');return p;}
 db.prepare('INSERT INTO operations_writer_activation_preflights(shop_id,business_day_id,epoch,activation_id,attempt_id,proof_digest,proof_json) VALUES(?,?,?,?,?,?,?)').run(scope.shopId,scope.businessDayId,scope.writerEpoch,scope.activationId,p.attemptId,p.proofDigest,serialized);return p;
}
/** Actual wage starts at server activation, never at reservation timestamp. */
export async function importCanonicalPrimaryActivation(db:DatabaseSync,tx:OperationsTransaction,scope:VerifiedWriterEpoch,c:CanonicalPrimaryActivation){
 verifyScope(db,scope,c);if(c.state!=='SERVER_ACTIVATED'||!SHA.test(c.proofDigest))throw Error('Canonical activation outcome invalid.');
 const old=db.prepare('SELECT * FROM operations_writer_activation_acks WHERE shop_id=? AND business_day_id=?').get(scope.shopId,scope.businessDayId),serialized=stable(c);
 if(old){if(old.outcome_json!==serialized)throw Error('Canonical activation replay conflict.');return c;}
 const proof=db.prepare('SELECT * FROM operations_writer_activation_preflights WHERE shop_id=? AND business_day_id=? AND epoch=? AND activation_id=? AND attempt_id=?').get(scope.shopId,scope.businessDayId,scope.writerEpoch,scope.activationId,c.attemptId),a=db.prepare('SELECT * FROM operations_writer_initial_attendance WHERE shop_id=? AND business_day_id=? AND activation_id=?').get(scope.shopId,scope.businessDayId,scope.activationId);
 if(!proof||proof.proof_digest!==c.proofDigest||!a||a.reservation_only!==1||a.worker_id!==c.workerId||a.worker_session_id!==c.workerSessionId)throw Error('Canonical activation does not match local readiness.');
 const p=JSON.parse(String(proof.proof_json)) as PreparedActivationProof,startedAt=instant(c.startedAt);
 if(p.workerId!==c.workerId||p.workerSessionId!==c.workerSessionId||p.configurationVersion!==c.configurationVersion||p.stockProofId!==c.stockProofId||startedAt<instant(String(a.started_at))||(await tx.workerSessions.listByBusinessDay(scope.businessDayId)).length!==0)throw Error('Canonical activation wage session mismatch.');
 db.prepare('INSERT INTO operations_writer_initial_attendance_scope(singleton,shop_id,business_day_id,worker_id,worker_session_id,started_at) VALUES(1,?,?,?,?,?)').run(scope.shopId,scope.businessDayId,c.workerId,c.workerSessionId,startedAt);
 await tx.workerSessions.put({id:c.workerSessionId,shopId:scope.shopId,businessDayId:scope.businessDayId,workerId:c.workerId,startedAt,endedAt:null});
 db.prepare('DELETE FROM operations_writer_initial_attendance_scope WHERE singleton=1').run();
 db.prepare('INSERT INTO operations_writer_activation_acks(shop_id,business_day_id,epoch,activation_id,attempt_id,worker_session_id,outcome_json) VALUES(?,?,?,?,?,?,?)').run(scope.shopId,scope.businessDayId,scope.writerEpoch,scope.activationId,c.attemptId,c.workerSessionId,serialized);return c;
}
