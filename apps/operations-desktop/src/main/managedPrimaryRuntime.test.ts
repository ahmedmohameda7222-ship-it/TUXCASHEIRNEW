import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { parseEntityId, type ShopId, type DeviceId, type BusinessDayId } from '@tux/domain';
import {
  createVerifiedManagedPrimaryRuntime,
  recoverPendingManagedClose,
} from './managedPrimaryRuntime';
it('refuses remote writer discovery without exact durable local epoch, never creates a fresh journal on restart', async () => {
  const scope = {
    shopId: parseEntityId<ShopId>(randomUUID()),
    writerDeviceId: parseEntityId<DeviceId>(randomUUID()),
    businessDayId: parseEntityId<BusinessDayId>(randomUUID()),
    writerEpoch: 1,
    activationId: randomUUID(),
  };
  const gateway = {
    discoverPrimary: vi.fn(async () => scope),
    claimSettlement: vi.fn(async () => null),
    materializeSettlement: vi.fn(),
    primaryCloseStatus: vi.fn(async () => null),
    requestFinalCloseFreeze: vi.fn(),
    verifyCloseProof: vi.fn(),
  };
  const database = {
    verifyPersistedPrimaryWriter: vi.fn(async () => {
      throw Error('Missing local writer');
    }),
    transaction: vi.fn(),
    readPrimaryJournalEnvelope: vi.fn(),
    readPendingSecondarySettlement: vi.fn(),
    preparePrimaryClose: vi.fn(),
    fencePrimaryWriterForRemoteClose: vi.fn(),
  };
  const board = { executeVerifiedPrimaryReady: vi.fn(), executeVerifiedPrimaryDone: vi.fn() };
  await expect(createVerifiedManagedPrimaryRuntime({ database, board, gateway })).rejects.toThrow(
    'Missing local writer',
  );
  expect(gateway.claimSettlement).not.toHaveBeenCalled();
  expect(database.transaction).not.toHaveBeenCalled();
});

it('recovers the exact sealed local day before discovery and never guesses missing canonical close', async () => {
  const scope = {
    shopId: parseEntityId<ShopId>(randomUUID()),
    writerDeviceId: parseEntityId<DeviceId>(randomUUID()),
    businessDayId: parseEntityId<BusinessDayId>(randomUUID()),
    writerEpoch: 1,
    activationId: randomUUID(),
  };
  const database = {
      readPendingCanonicalCloseScope: vi.fn(async () => scope),
      importCanonicalManagedClose: vi.fn(),
    },
    gateway = { readFinalClose: vi.fn(async () => null) };
  expect(await recoverPendingManagedClose({ database, gateway })).toBe(
    'WAITING_FOR_CANONICAL_CLOSE',
  );
  expect(database.importCanonicalManagedClose).not.toHaveBeenCalled();
  const outcome = {
    ...scope,
    state: 'CLOSED',
  } as unknown as import('@tux/persistence/sqlite').CanonicalManagedClose;
  const confirmed = { readFinalClose: vi.fn(async () => outcome) };
  expect(await recoverPendingManagedClose({ database, gateway: confirmed })).toBe('CLOSED');
  expect(database.importCanonicalManagedClose).toHaveBeenCalledWith(scope, outcome);
});
