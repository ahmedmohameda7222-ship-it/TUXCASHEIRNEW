import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  instant,
  parseEntityId,
  type ShopId,
  type DeviceId,
  type WorkerId,
  type BusinessDayId,
} from '@tux/domain';
import type {
  LocalOpeningIntent,
  LocalHydrationProof,
  ServerPreparedOpening,
} from '@tux/persistence/sqlite';
import { prepareVerifiedManagedOpening } from './managedPrimaryOpening';
it('opening intent persists before network, response and hydration ACK replay after crash without reporting active', async () => {
  const shopId = parseEntityId<ShopId>(randomUUID()),
    deviceId = parseEntityId<DeviceId>(randomUUID()),
    workerId = parseEntityId<WorkerId>(randomUUID()),
    businessDayId = parseEntityId<BusinessDayId>(randomUUID());
  let saved: LocalOpeningIntent | null = null,
    proof: LocalHydrationProof | null = null;
  const prepareLocalPrimaryOpen = vi.fn(async (request: LocalOpeningIntent) => (saved ??= request));
  const preparePrimaryOpen = vi.fn(
    async (intent: LocalOpeningIntent): Promise<ServerPreparedOpening> => ({
      state: 'SERVER_PREPARED',
      shopId,
      businessDayId,
      writerDeviceId: deviceId,
      writerEpoch: 1,
      activationId: intent.activationId,
      workerId,
      configurationVersion: 1,
      startedAt: instant('2026-12-27T13:00:00Z'),
      serverNow: instant('2026-12-28T04:00:00Z'),
      requiresPreviousDayClose: true,
    }),
  );
  preparePrimaryOpen.mockRejectedValueOnce(Error('lost opening ACK'));
  const hydratePreparedPrimaryOpen = vi.fn(
    async (open: ServerPreparedOpening) =>
      (proof ??= {
        state: 'LOCAL_PREPARED',
        businessDayId: open.businessDayId,
        activationId: open.activationId,
        hydrationId: saved!.hydrationId,
        genesisDigest: 'a'.repeat(64),
      }),
  );
  const acknowledgePrimaryHydration = vi.fn(async () => {});
  acknowledgePrimaryHydration.mockRejectedValueOnce(Error('lost hydration ACK'));
  const input = {
    database: { prepareLocalPrimaryOpen, hydratePreparedPrimaryOpen },
    gateway: { preparePrimaryOpen, acknowledgePrimaryHydration },
    shopId,
    deviceId,
    workerId,
    pin: '1234',
  };
  await expect(prepareVerifiedManagedOpening(input)).rejects.toThrow('lost opening ACK');
  expect(saved).not.toBeNull();
  expect(hydratePreparedPrimaryOpen).not.toHaveBeenCalled();
  await expect(prepareVerifiedManagedOpening(input)).rejects.toThrow('lost hydration ACK');
  expect(proof).not.toBeNull();
  const result = await prepareVerifiedManagedOpening(input);
  expect(result).toMatchObject({
    state: 'PREPARATION_RECORDED',
    requiresPreviousDayClose: true,
    proof,
  });
  expect(
    preparePrimaryOpen.mock.calls.every((c) => c[0].activationId === saved!.activationId),
  ).toBe(true);
  expect(acknowledgePrimaryHydration).toHaveBeenCalledTimes(2);
});
