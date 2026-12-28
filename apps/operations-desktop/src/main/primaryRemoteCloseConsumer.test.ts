import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { parseEntityId, type ShopId, type DeviceId, type BusinessDayId } from '@tux/domain';
import { PrimaryRemoteCloseConsumer } from './primaryReadyConsumer';
it('waits for registered draft, refuses undrained local journal, and repeats same proof after lost ACK/restart', async () => {
  const scope = {
    shopId: parseEntityId<ShopId>(randomUUID()),
    businessDayId: parseEntityId<BusinessDayId>(randomUUID()),
    writerDeviceId: parseEntityId<DeviceId>(randomUUID()),
    writerEpoch: 1,
    activationId: randomUUID(),
  };
  const sealId = randomUUID();
  let status = {
    businessDayId: scope.businessDayId,
    epoch: 1,
    sealId,
    state: 'CLOSE_PREPARING' as const,
    activeOrderCount: 0,
    pendingCommandCount: 0,
    registeredDraftCount: 1,
    conflictCount: 0,
    requiresPreviousDayClose: true,
    primaryProofReceived: false,
  };
  const gateway = {
    primaryCloseStatus: vi.fn(async () => status),
    requestFinalCloseFreeze: vi.fn(async () => 'FINAL_SEAL_REQUESTED' as const),
    verifyCloseProof: vi.fn(async () => 'JOURNAL_VERIFIED' as const),
  };
  let localPending = true;
  const local = {
    preparePrimaryClose: vi.fn(async () => {}),
    fencePrimaryWriterForRemoteClose: vi.fn(
      async (_scope: typeof scope, seal: string, fence: string) => {
        if (localPending) throw new Error('Undrained local events');
        return {
          writerEpoch: 1,
          sealId: seal,
          localFenceId: fence,
          highwater: 3,
          journalDigest: 'a'.repeat(64),
          draftsResolved: true as const,
        };
      },
    ),
  };
  let consumer = new PrimaryRemoteCloseConsumer(scope, gateway, local);
  await expect(consumer.tick()).resolves.toBe('WAITING_FOR_WORK');
  expect(gateway.requestFinalCloseFreeze).not.toHaveBeenCalled();
  status = { ...status, registeredDraftCount: 0 };
  await expect(consumer.tick()).rejects.toThrow('Undrained');
  expect(gateway.verifyCloseProof).not.toHaveBeenCalled();
  localPending = false;
  gateway.verifyCloseProof.mockRejectedValueOnce(new Error('ACK lost'));
  await expect(consumer.tick()).rejects.toThrow('ACK lost');
  consumer = new PrimaryRemoteCloseConsumer(scope, gateway, local);
  await expect(consumer.tick()).resolves.toBe('JOURNAL_VERIFIED');
  expect(local.fencePrimaryWriterForRemoteClose.mock.calls[1]?.[2]).toBe(
    local.fencePrimaryWriterForRemoteClose.mock.calls[2]?.[2],
  );
  expect(gateway.verifyCloseProof).toHaveBeenCalledTimes(2);
});
