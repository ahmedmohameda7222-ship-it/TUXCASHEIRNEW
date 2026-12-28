import { describe,it,expect,vi } from 'vitest';
import { instant,parseEntityId,type ShopId,type DeviceId,type WorkerId,type BusinessDayId,type WorkerSessionId } from '@tux/domain';
import { randomUUID } from 'node:crypto';
import { openOrRecoverManagedPrimary } from './managedPrimaryStartup';
type Input=Parameters<typeof openOrRecoverManagedPrimary>[0];
function fixture(){
 const shopId=parseEntityId<ShopId>(randomUUID()),deviceId=parseEntityId<DeviceId>(randomUUID()),workerId=parseEntityId<WorkerId>(randomUUID()),businessDayId=parseEntityId<BusinessDayId>(randomUUID());
 const scope={shopId,writerDeviceId:deviceId,businessDayId,writerEpoch:1,activationId:randomUUID()};
 const intent={shopId,deviceId,workerId,activationId:scope.activationId,hydrationId:randomUUID()};
 const hydration={state:'LOCAL_PREPARED',businessDayId,activationId:intent.activationId,hydrationId:intent.hydrationId,genesisDigest:'a'.repeat(64)};
 const reservation={activationId:intent.activationId,workerSessionId:parseEntityId<WorkerSessionId>(randomUUID()),digest:'b'.repeat(64),reservationOnly:true};
 const activation={...scope,attemptId:randomUUID(),workerId,workerSessionId:reservation.workerSessionId,hydrationId:intent.hydrationId,genesisDigest:hydration.genesisDigest,stockProofId:randomUUID(),configurationVersion:1,attendanceDigest:reservation.digest};
 const proof={...activation,state:'PREFLIGHT_VERIFIED_NOT_ACTIVE',proofDigest:'c'.repeat(64)};
 const outcome={...scope,state:'SERVER_ACTIVATED',attemptId:proof.attemptId,proofDigest:proof.proofDigest,workerId,workerSessionId:proof.workerSessionId,startedAt:instant('2026-12-28T15:00:02.000Z'),configurationVersion:1,stockProofId:proof.stockProofId};
 const db={readManagedOpeningCheckpoint:vi.fn(async()=>({intent,scope,hydration,reservation})),prepareLocalPrimaryOpen:vi.fn(),readCanonicalPrimaryActivation:vi.fn(async()=>null),readPendingPrimaryActivation:vi.fn(async()=>({intent:activation,proof})),persistPreparedActivationProof:vi.fn(),importCanonicalPrimaryActivation:vi.fn(async()=>outcome),markPrimaryActivationStale:vi.fn(),persistPrimaryClockAnchor:vi.fn()};
 let monotonic=0;const gateway={verifyManagedPrimaryPin:vi.fn(async()=>workerId),preparePrimaryOpen:vi.fn(),preflightPrimaryActivation:vi.fn(),commitPrimaryActivation:vi.fn(async()=>outcome),readPrimaryClock:vi.fn(async()=>({businessDayId,startedAt:instant('2026-12-28T15:00:00.000Z'),serverNow:instant('2026-12-28T15:00:10.000Z')}))};
 const sync=vi.fn();
 const input={database:db,gateway,shopId,deviceId,pin:'0512',allowNewDay:true,sample:()=>({bootIdentity:'test-native-boot-identity',monotonicMs:monotonic++}),synchronizeInventory:sync,synchronizeConfiguration:sync} as unknown as Input;
 return {input,db,gateway,sync,proof,outcome,workerId,businessDayId};
}
describe('managed primary startup recovery',()=>{
 it('replays exact committed proof before stock or cutoff checks after lost activation ACK',async()=>{
  const f=fixture();f.gateway.commitPrimaryActivation.mockRejectedValueOnce(Error('lost ACK'));
  await expect(openOrRecoverManagedPrimary(f.input)).rejects.toThrow('lost ACK');
  expect(f.db.importCanonicalPrimaryActivation).not.toHaveBeenCalled();expect(f.db.markPrimaryActivationStale).not.toHaveBeenCalled();
  await expect(openOrRecoverManagedPrimary(f.input)).resolves.toMatchObject({state:'ACTIVE',businessDayId:f.businessDayId});
  expect(f.gateway.commitPrimaryActivation.mock.calls).toEqual([[f.proof,'0512'],[f.proof,'0512']]);
  expect(f.db.importCanonicalPrimaryActivation).toHaveBeenCalledTimes(1);expect(f.sync).not.toHaveBeenCalled();expect(f.gateway.preparePrimaryOpen).not.toHaveBeenCalled();
 });
 it('imports actual committed wages before enforcing next morning Cairo cutoff',async()=>{
  const f=fixture();f.gateway.readPrimaryClock.mockResolvedValueOnce({businessDayId:f.businessDayId,startedAt:instant('2026-12-28T15:00:00Z'),serverNow:instant('2026-12-29T04:00:00Z')});
  await expect(openOrRecoverManagedPrimary(f.input)).resolves.toMatchObject({state:'RECOVERY_REQUIRED'});
  expect(f.db.importCanonicalPrimaryActivation).toHaveBeenCalledTimes(1);expect(f.sync).not.toHaveBeenCalled();
 });
 it('does not open a new day from passive sign-in',async()=>{
  const f=fixture();f.db.readManagedOpeningCheckpoint.mockResolvedValueOnce(null as unknown as Awaited<ReturnType<typeof f.db.readManagedOpeningCheckpoint>>);
  await expect(openOrRecoverManagedPrimary({...f.input,allowNewDay:false})).resolves.toEqual({state:'START_REQUIRED'});
  expect(f.db.prepareLocalPrimaryOpen).not.toHaveBeenCalled();expect(f.gateway.preparePrimaryOpen).not.toHaveBeenCalled();
 });
 it('rejects a different authenticated worker before reusing prepared proof',async()=>{
  const f=fixture();f.gateway.verifyManagedPrimaryPin.mockResolvedValueOnce(parseEntityId<WorkerId>(randomUUID()));
  await expect(openOrRecoverManagedPrimary(f.input)).resolves.toEqual({state:'ORIGINAL_WORKER_REQUIRED'});
  expect(f.gateway.commitPrimaryActivation).not.toHaveBeenCalled();expect(f.db.importCanonicalPrimaryActivation).not.toHaveBeenCalled();
 });
});
