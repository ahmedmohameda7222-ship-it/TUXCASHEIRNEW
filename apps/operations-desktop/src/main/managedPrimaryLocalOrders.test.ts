import { describe,it,expect,vi } from 'vitest';
import { instant,parseEntityId,type ShopId,type DeviceId,type WorkerId,type BusinessDayId } from '@tux/domain';
import { randomUUID } from 'node:crypto';
import { managedLocalCommandClock,type ManagedLocalOrderDatabase } from './managedPrimaryLocalOrders';
function fixture(){
 const shopId=parseEntityId<ShopId>(randomUUID()),deviceId=parseEntityId<DeviceId>(randomUUID()),workerId=parseEntityId<WorkerId>(randomUUID()),businessDayId=parseEntityId<BusinessDayId>(randomUUID());
 const scope={shopId,writerDeviceId:deviceId,businessDayId,writerEpoch:1,activationId:randomUUID()};
 const actor={scope,opening:{shopId,deviceId,workerId,activationId:scope.activationId,hydrationId:randomUUID()},workerId};
 let ticks=1000,boot='windows-kernel:fixture-boot';
 const anchor={businessDayId,startedAt:instant('2026-12-28T15:00:00Z'),serverNow:instant('2026-12-28T15:00:00Z'),bootIdentity:boot,sentMonotonicMs:1000,receivedMonotonicMs:1000};
 const db={verifyPersistedPrimaryWriter:vi.fn(async()=> 'OPEN'),readCanonicalPrimaryActivation:vi.fn(async()=>({workerId})),transaction:vi.fn(async()=>true),readPrimaryClockAnchor:vi.fn(async()=>anchor)};
 return {actor,db,anchor,setTicks:(v:number)=>{ticks=v;},setBoot:(v:string)=>{boot=v;},input:{database:db as unknown as ManagedLocalOrderDatabase,actor,sample:()=>({bootIdentity:boot,monotonicMs:ticks+=100})}};
}
describe('managed local order clock',()=>{
 it('permits offline current-day anchored operations but blocks at 06:00 and on reboot',async()=>{
  const f=fixture(),clock=await managedLocalCommandClock(f.input);expect(clock.now()).toBe('2026-12-28T15:00:00.268Z');
  f.setTicks(1000+13*60*60*1000+100);expect(()=>clock.now()).toThrow(/Close the previous/);
  f.setBoot('windows-kernel:other-boot');expect(()=>clock.now()).toThrow(/Reconnect/);
 });
 it('cannot construct a mutation clock for a fenced Business Day or unverified worker',async()=>{
  const f=fixture();f.db.verifyPersistedPrimaryWriter.mockResolvedValueOnce('FENCED');await expect(managedLocalCommandClock(f.input)).rejects.toThrow(/recovered or closed/);
  f.db.readCanonicalPrimaryActivation.mockResolvedValueOnce({workerId:parseEntityId<WorkerId>(randomUUID())});await expect(managedLocalCommandClock(f.input)).rejects.toThrow(/active worker/);
 });
});
