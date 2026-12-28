import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  parseEntityId,
  type ShopId,
  type BusinessDayId,
  type DeviceId,
  type WorkerId,
} from '@tux/domain';
import type { VerifiedPrimaryDoneCommand, VerifiedPrimaryReadyCommand } from '@tux/application';
import { PrimaryReadyHttpGateway, PrimarySettlementConsumer } from './primaryReadyConsumer';

it('typed settlement consumer resumes lost Done ACK without a second claim', async () => {
  const shopId = parseEntityId<ShopId>(randomUUID()),
    businessDayId = parseEntityId<BusinessDayId>(randomUUID()),
    writerDeviceId = parseEntityId<DeviceId>(randomUUID());
  const scope = {
    shopId,
    businessDayId,
    writerDeviceId,
    writerEpoch: 8,
    activationId: randomUUID(),
  };
  const commandId = randomUUID(),
    eventId = randomUUID(),
    payloadDigest = 'a'.repeat(64),
    workerId = parseEntityId<WorkerId>(randomUUID()),
    requesterDeviceId = parseEntityId<DeviceId>(randomUUID());
  const session = {
    shopId,
    deviceId: writerDeviceId,
    accessToken: 'fixture',
    refreshToken: 'fixture',
    expiresAt: 1000,
  };
  const auth = {
    requiredSession: vi.fn(async () => session),
    authorizationHeadersFor: vi.fn(() => ({
      authorization: 'Bearer fixture',
      'x-tux-device-id': writerDeviceId,
      apikey: 'fixture',
    })),
  };
  let attempt = 0;
  let claimedAlready = false;
  let pending = false;
  const claimed = {
    commandId,
    state: 'CLAIMED',
    kind: 'MARK_DONE',
    receiptIds: null,
    reason: null,
    input: { orderId: randomUUID() },
    inputDigest: 'b'.repeat(64),
    workerId,
    requesterDeviceId,
    expectedOrderRevision: 0,
    expectedConfigurationVersion: 1,
  };
  const envelope = {
    shopId,
    businessDayId,
    eventId,
    writerProtocolVersion: 1,
    writerEpoch: 8,
    writerSequence: 2,
    writerDeviceId,
    secondaryCommandId: commandId,
    eventType: 'ORDER_MARKED_DONE',
  };
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    expect(String(url)).toBe('https://fixture.supabase.co/functions/v1/operations-multidevice');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture');
    expect(new Headers(init?.headers).get('x-tux-device-id')).toBe(writerDeviceId);
    const body = JSON.parse(String(init?.body));
    expect(body.workerId).toBeUndefined();
    expect(body.authId).toBeUndefined();
    if (body.action === 'CLAIM_SETTLEMENT') {
      if (claimedAlready) return Response.json(null);
      claimedAlready = true;
      return Response.json(claimed);
    }
    expect(body).toEqual({ action: 'MATERIALIZE_DONE', dayId: businessDayId, epoch: 8, envelope });
    attempt++;
    if (attempt === 1) throw Error('response lost');
    if (attempt === 2)
      return Response.json({ status: 'ACKNOWLEDGED', eventId, payloadDigest: 'b'.repeat(64) });
    return Response.json({ status: 'ACKNOWLEDGED', eventId, payloadDigest });
  });
  const gateway = new PrimaryReadyHttpGateway({
    projectUrl: 'https://fixture.supabase.co',
    sessionManager: auth,
    fetcher,
  });
  const execute = vi.fn(
    async (_command: VerifiedPrimaryDoneCommand | VerifiedPrimaryReadyCommand) => {
      expect(_command.commandId).toBe(commandId);
      pending = true;
      return {
        status: 'REPLAYED_LOCALLY' as const,
        outcome: { orderId: claimed.input.orderId, revision: 1 },
        receipts: [{ eventId, writerSequence: 2, payloadDigest }],
      };
    },
  );
  const readEnvelope = vi.fn(async () => envelope),
    markDelivered = vi.fn(async () => {
      pending = false;
    });
  const consumer = new PrimarySettlementConsumer({
    scope,
    gateway,
    execute,
    readEnvelope,
    readPending: async () =>
      pending
        ? { commandId, eventId, writerSequence: 2, payloadDigest, kind: 'MARK_DONE' as const }
        : null,
    markDelivered,
  });
  await expect(consumer.runOnce()).rejects.toThrow('response lost');
  await expect(consumer.runOnce()).rejects.toThrow(/receipt/i);
  expect(markDelivered).not.toHaveBeenCalled();
  await expect(consumer.runOnce()).resolves.toBe('ACKNOWLEDGED');
  expect(markDelivered).toHaveBeenCalledWith(eventId);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0]?.[0]).toMatchObject({
    workerId,
    requesterDeviceId,
    commandId,
    source: 'SECONDARY',
    expectedOrderRevision: 0,
    serverInputDigest: 'b'.repeat(64),
  });
  const count = fetcher.mock.calls.length;
  await expect(
    gateway.claimSettlement({ ...scope, writerDeviceId: parseEntityId<DeviceId>(randomUUID()) }),
  ).rejects.toThrow(/scope/i);
  expect(fetcher.mock.calls).toHaveLength(count);
});
