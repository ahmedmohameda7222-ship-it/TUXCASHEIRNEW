import { randomUUID } from 'node:crypto';
import { parseOrderDraft,parseEntityId,type JsonValue,type WorkerId,type Instant } from '@tux/domain';
import type { NativeClockSample,OperationsOrdersService } from '@tux/application';
import type { LocalOpeningIntent,SqliteOperationsDatabase,VerifiedWriterEpoch } from '@tux/persistence/sqlite';
import { windowsClockDecision } from './managedWindowsBootClock';

export type ManagedLocalOrderDatabase=Pick<SqliteOperationsDatabase,'readCanonicalPrimaryActivation'|'verifyPersistedPrimaryWriter'|'readPrimaryClockAnchor'|'transaction'>;
/** Main-process authority, never constructed from renderer IPC parameters. */
export interface VerifiedManagedLocalActor {
 readonly scope:VerifiedWriterEpoch;readonly opening:LocalOpeningIntent;readonly workerId:WorkerId;
}
export interface ManagedCommandClock {now():Instant;createUuid():string;}
export async function managedLocalCommandClock(input:{database:ManagedLocalOrderDatabase;actor:VerifiedManagedLocalActor;sample:()=>NativeClockSample}):Promise<ManagedCommandClock>{
 const {database:db,actor,sample}=input,{scope,opening,workerId}=actor;
 if(opening.shopId!==scope.shopId||opening.deviceId!==scope.writerDeviceId||opening.activationId!==scope.activationId)throw Error('Local Business Day authority mismatch.');
 if(await db.verifyPersistedPrimaryWriter(scope)!=='OPEN')throw Error('Business Day must be recovered or closed before taking another order.');
 const activation=await db.readCanonicalPrimaryActivation(scope);
 // Initial rollout supports original worker only; a separately verified
 // attendance transition is required before changing this authority.
 if(!activation||activation.workerId!==workerId)throw Error('Sign in with the active worker before taking an order.');
 const active=await db.transaction(async(tx)=>(await tx.workerSessions.listByBusinessDay(scope.businessDayId)).some(x=>x.workerId===workerId&&x.endedAt===null));
 if(!active)throw Error('Worker attendance is not active.');
 const stamp=sample(),anchor=await db.readPrimaryClockAnchor(opening,stamp.bootIdentity);
 if(!anchor)throw Error('Reconnect to verify the Business Day before taking an order.');
 const now=()=>{
  const decision=windowsClockDecision(anchor,scope.businessDayId,sample());
  if(decision.state==='RECOVERY_REQUIRED')throw Error('Close the previous Business Day before taking another order.');
  if(decision.state!=='CONTINUE_EXISTING')throw Error('Reconnect to verify the Business Day before taking an order.');
  return decision.earliest;
 };
 now();
 return {now,createUuid:randomUUID};
}
/** Existing checkout renderer submits only a draft and published config version.
 * The main process fills the immutable journal's identity from trusted state. */
export async function placeManagedLocalOrder(input:{
 database:ManagedLocalOrderDatabase;actor:VerifiedManagedLocalActor;sample:()=>NativeClockSample;
 createOrders:(runtime:ManagedCommandClock)=>Pick<OperationsOrdersService,'placeVerifiedLocalPosOrder'>;
 draft:unknown;configurationVersion:number;
}){
 const {scope,workerId}=input.actor,draft=parseOrderDraft(input.draft);
 if(draft.shopId!==scope.shopId||draft.businessDayId!==scope.businessDayId||!Number.isSafeInteger(input.configurationVersion)||input.configurationVersion<1)
  throw Error('Checkout is not for the active Business Day or current menu.');
 parseEntityId(draft.checkoutIntentKey);
 const runtime=await managedLocalCommandClock(input);
 return input.createOrders(runtime).placeVerifiedLocalPosOrder({...scope,commandId:draft.checkoutIntentKey,kind:'PLACE_ORDER',source:'LOCAL',requesterDeviceId:scope.writerDeviceId,workerId,input:JSON.parse(JSON.stringify({draft})) as JsonValue,serverInputDigest:null,expectedOrderRevision:null,expectedConfigurationVersion:input.configurationVersion});
}
