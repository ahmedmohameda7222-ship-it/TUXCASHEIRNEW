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

it('only durable typed validation rejection survives lost ACK without re-execution; generic I/O remains pending', async () => {
  const { VerifiedPrimaryPosRejectedError } = await import('@tux/application');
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
  const proof = {
    commandId: command.commandId,
    rejectionId: randomUUID(),
    serverInputDigest: command.serverInputDigest!,
    reason: 'STOCK_UNAVAILABLE' as const,
  };
  let pending: typeof proof | null = null;
  const record = vi.fn(async () => {
    pending = proof;
    return proof;
  });
  const send = vi.fn(async () => ({ state: 'REJECTED', ...proof }));
  send.mockRejectedValueOnce(Error('lost negative ACK'));
  const acknowledge = vi.fn(async () => {
    pending = null;
  });
  const execute = vi.fn(async () => {
    throw new VerifiedPrimaryPosRejectedError('STOCK_UNAVAILABLE', 'Insufficient stock');
  });
  const input = {
    scope,
    gateway: { claimManaged: vi.fn(async () => command), materializeManaged: vi.fn() },
    execute,
    readPending: async () => null,
    readEnvelope: vi.fn(),
    markDelivered: vi.fn(),
    rejection: { readPending: async () => pending, record, send, acknowledge },
  };
  await expect(new PrimaryManagedWorkConsumer(input).runOnce()).rejects.toThrow(
    'lost negative ACK',
  );
  expect(pending).toEqual(proof);
  expect(acknowledge).not.toHaveBeenCalled();
  await expect(new PrimaryManagedWorkConsumer(input).runOnce()).resolves.toBe('REJECTED');
  expect(execute).toHaveBeenCalledTimes(1);
  expect(input.gateway.claimManaged).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenNthCalledWith(1, proof);
  expect(send).toHaveBeenNthCalledWith(2, proof);
  expect(acknowledge).toHaveBeenCalledWith(proof);
  expect(input.gateway.materializeManaged).not.toHaveBeenCalled();
  execute.mockRejectedValueOnce(Error('SQLite I/O uncertain'));
  await expect(new PrimaryManagedWorkConsumer(input).runOnce()).rejects.toThrow(
    'SQLite I/O uncertain',
  );
  expect(record).toHaveBeenCalledTimes(1);
});

it('drains frozen local POS intent before claiming secondary and retries exact receipt on lost ACK', async () => {
  const scope = {
    shopId: parseEntityId<ShopId>(randomUUID()),
    writerDeviceId: parseEntityId<DeviceId>(randomUUID()),
    businessDayId: parseEntityId<BusinessDayId>(randomUUID()),
    writerEpoch: 1,
    activationId: randomUUID(),
  };
  const proof = {
    eventId: randomUUID(),
    writerSequence: 1,
    payloadDigest: 'b'.repeat(64),
    commandId: randomUUID(),
    configurationVersion: 1,
    kind: 'PLACE_ORDER' as const,
    expectedOrderRevision: null,
    input: { draft: { checkoutIntentKey: randomUUID() } },
  };
  let pending: typeof proof | null = proof;
  const envelope = {
    eventId: proof.eventId,
    writerSequence: 1,
    writerProtocolVersion: 1,
    writerEpoch: 1,
    writerDeviceId: scope.writerDeviceId,
    shopId: scope.shopId,
    businessDayId: scope.businessDayId,
    eventType: 'ORDER_PLACED',
  };
  const send = vi.fn(async () => ({
    status: 'ACKNOWLEDGED',
    eventId: proof.eventId,
    payloadDigest: proof.payloadDigest,
  }));
  send.mockRejectedValueOnce(Error('lost local ACK'));
  const claimManaged = vi.fn(async () => null),
    execute = vi.fn(),
    markDelivered = vi.fn(async () => {
      pending = null;
    });
  const input = {
    scope,
    gateway: { claimManaged, materializeManaged: vi.fn() },
    execute,
    readPending: async () => null,
    readEnvelope: async () => envelope,
    markDelivered,
    localPos: { readPending: async () => pending, send },
  };
  await expect(new PrimaryManagedWorkConsumer(input).runOnce()).rejects.toThrow('lost local ACK');
  expect(markDelivered).not.toHaveBeenCalled();
  expect(claimManaged).not.toHaveBeenCalled();
  await expect(new PrimaryManagedWorkConsumer(input).runOnce()).resolves.toBe('ACKNOWLEDGED');
  expect(send).toHaveBeenNthCalledWith(1, proof, envelope);
  expect(send).toHaveBeenNthCalledWith(2, proof, envelope);
  expect(markDelivered).toHaveBeenCalledWith(proof.eventId);
  expect(execute).not.toHaveBeenCalled();
  await expect(new PrimaryManagedWorkConsumer(input).runOnce()).resolves.toBe('IDLE');
  expect(claimManaged).toHaveBeenCalledTimes(1);
});
