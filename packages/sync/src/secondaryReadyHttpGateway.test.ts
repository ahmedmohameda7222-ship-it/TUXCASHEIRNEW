import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { parseEntityId, type ShopId } from '@tux/domain';
import { SecondaryReadyHttpGateway } from './secondaryReadyHttpGateway';
it('uses enrolled browser device session and one opaque presence across retry; never sends actor authority', async () => {
  const shopId = parseEntityId<ShopId>(randomUUID()),
    deviceId = randomUUID(),
    dayId = randomUUID(),
    orderId = randomUUID(),
    commandId = randomUUID();
  const session = {
    shopId,
    deviceId,
    accessToken: 'fixture',
    refreshToken: 'fixture',
    expiresAt: 1000,
  };
  let first: Record<string, unknown> | null = null;
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    expect(String(url)).toBe(
      'https://fixture.supabase.co/functions/v1/operations-multidevice-secondary',
    );
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body['workerId']).toBeUndefined();
    expect(body['shopId']).toBeUndefined();
    if (body['action'] === 'LOGIN_READY') {
      if (first === null) {
        first = body;
        throw Error('response lost');
      }
      expect(body).toEqual(first);
      return Response.json({
        presenceId: body['presenceId'],
        workerSessionId: randomUUID(),
        expiresAt: new Date().toISOString(),
      });
    }
    expect(body['presenceId']).toBe(first?.['presenceId']);
    expect(body['proof']).toBe(first?.['proof']);
    if (body['action'] === 'SUBMIT_READY' || body['action'] === 'SUBMIT_DONE')
      return Response.json({ commandId, state: 'QUEUED', receiptIds: null, reason: null });
    if (body['action'] === 'READ_COLLECTION')
      return Response.json({
        id: orderId,
        status: 'ACTIVE',
        revision: 1,
        readyForPickup: true,
        configurationVersion: 7,
        eligible: true,
        requestedTotalMinor: 1000,
        paymentPreference: 'CASH',
        paymentAllocations: [{ method: 'CASH', amountMinor: 1000 }],
      });
    return Response.json({ id: orderId, status: 'ACTIVE', revision: 1, readyForPickup: true });
  });
  const gateway = new SecondaryReadyHttpGateway({
    projectUrl: 'https://fixture.supabase.co',
    shopId,
    deviceId,
    dayId,
    sessionManager: {
      requiredSession: async () => session,
      authorizationHeadersFor: () => ({
        authorization: 'Bearer fixture',
        'x-tux-device-id': deviceId,
      }),
    },
    fetcher,
  });
  await expect(gateway.login('1234')).rejects.toThrow('response lost');
  await expect(gateway.login('1234')).resolves.toMatchObject({
    workerSessionId: expect.any(String),
  });
  expect(first?.['proof']).toMatch(/^[a-f0-9]{64}$/);
  await expect(gateway.submitReady({ commandId, orderId, revision: 0 })).resolves.toMatchObject({
    state: 'QUEUED',
  });
  await expect(gateway.readCollection(orderId)).resolves.toMatchObject({
    configurationVersion: 7,
    eligible: true,
    requestedTotalMinor: 1000,
  });
  await expect(
    gateway.submitDone({ commandId, orderId, revision: 1, configurationVersion: 7 }),
  ).resolves.toMatchObject({ state: 'QUEUED' });
  await expect(gateway.readReady(orderId)).resolves.toMatchObject({
    revision: 1,
    readyForPickup: true,
  });
});
