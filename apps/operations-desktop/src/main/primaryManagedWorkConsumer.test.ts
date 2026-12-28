import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  parseEntityId,
  type ShopId,
  type DeviceId,
  type BusinessDayId,
  type WorkerId,
} from '@tux/domain';
import type { VerifiedPrimaryPosPlacement } from '@tux/application';
import { PrimaryManagedWorkConsumer } from './primaryReadyConsumer';
it('managed POS retries exact pending receipt after lost ACK rather than claiming or executing twice', async () => {
  const scope = {
    shopId: parseEntityId<ShopId>(randomUUID()),
    writerDeviceId: parseEntityId<DeviceId>(randomUUID()),
    businessDayId: parseEntityId<BusinessDayId>(randomUUID()),
    writerEpoch: 1,
    activationId: randomUUID(),
  };
  const command: VerifiedPrimaryPosPlacement = {
    ...scope,
    kind: 'PLACE_ORDER',
    source: 'SECONDARY',
    requesterDeviceId: parseEntityId<DeviceId>(randomUUID()),
    workerId: parseEntityId<WorkerId>(randomUUID()),
    commandId: randomUUID(),
    input: { draft: {} },
    serverInputDigest: 'a'.repeat(64),
    expectedConfigurationVersion: 1,
    expectedOrderRevision: null,
  };
  const receipt = { eventId: randomUUID(), writerSequence: 1, payloadDigest: 'b'.repeat(64) },
    pendingReceipt = { ...receipt, commandId: command.commandId, kind: 'PLACE_ORDER' as const };
  let pending: typeof pendingReceipt | null = null;
  const claimManaged = vi.fn(async () => command),
    materializeManaged = vi.fn(async () => ({
      status: 'ACKNOWLEDGED',
      eventId: receipt.eventId,
      payloadDigest: receipt.payloadDigest,
    }));
  materializeManaged.mockRejectedValueOnce(Error('lost ACK'));
  const execute = vi.fn(async () => {
    pending = pendingReceipt;
    return {
      status: 'COMMITTED_LOCALLY' as const,
      outcome: { orderId: randomUUID() },
      receipts: [receipt],
    };
  });
  const input = {
    scope,
    gateway: { claimManaged, materializeManaged },
    execute,
    readPending: async () => pending,
    readEnvelope: async () => ({
      eventId: receipt.eventId,
      writerSequence: 1,
      writerProtocolVersion: 1,
      writerEpoch: 1,
      writerDeviceId: scope.writerDeviceId,
      shopId: scope.shopId,
      businessDayId: scope.businessDayId,
      eventType: 'ORDER_PLACED',
      secondaryCommandId: command.commandId,
    }),
    markDelivered: vi.fn(async () => {
      pending = null;
    }),
  };
  await expect(new PrimaryManagedWorkConsumer(input).runOnce()).rejects.toThrow('lost ACK');
  expect(input.markDelivered).not.toHaveBeenCalled();
  await expect(new PrimaryManagedWorkConsumer(input).runOnce()).resolves.toBe('ACKNOWLEDGED');
  expect(claimManaged).toHaveBeenCalledTimes(1);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(materializeManaged).toHaveBeenCalledTimes(2);
  expect(input.markDelivered).toHaveBeenCalledWith(receipt.eventId);
});
