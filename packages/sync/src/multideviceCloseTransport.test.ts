import { randomUUID, createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { parseEntityId, type ShopId } from '@tux/domain';
import {
  createPrimaryReadyBrokerHandler,
  createSecondaryReadyBrokerHandler,
} from './primaryReadyBrokerHandler';
import { SecondaryReadyHttpGateway } from './secondaryReadyHttpGateway';
it('rejects forged scope/counts, validates canonical close receipt, and retains exact submit identity on lost acknowledgment', async () => {
  const shopId = parseEntityId<ShopId>(randomUUID()),
    dayId = randomUUID(),
    deviceId = randomUUID(),
    authUserId = randomUUID(),
    workerId = randomUUID(),
    workerSessionId = randomUUID(),
    sealId = randomUUID(),
    commandId = randomUUID(),
    method = randomUUID(),
    rec = randomUUID(),
    fingerprint = 'a'.repeat(64);
  const session = {
    shopId,
    deviceId,
    accessToken: 'fixture',
    refreshToken: 'fixture',
    expiresAt: 1000,
  };
  const opened = vi.fn(async (x: { presenceId: string }) => ({
    presenceId: x.presenceId,
    workerSessionId,
    expiresAt: new Date().toISOString(),
  }));
  const status = {
    businessDayId: dayId,
    epoch: 1,
    sealId,
    state: 'JOURNAL_VERIFIED',
    activeOrderCount: 0,
    pendingCommandCount: 0,
    registeredDraftCount: 0,
    conflictCount: 0,
    requiresPreviousDayClose: true,
    primaryProofReceived: true,
  };
  const finalize = vi.fn(async (_input: unknown) => ({
    state: 'CLOSED',
    businessDayId: dayId,
    sealId,
    reconciliationId: rec,
    endedAt: new Date().toISOString(),
  }));
  const methodSet = [
    { paymentMethodId: method, label: 'Cash', logicType: 'CASH', expectedMinor: 1000 },
  ];
  const broker = createSecondaryReadyBrokerHandler({
    authenticate: async (t) => (t === 'fixture' ? authUserId : null),
    authenticatePin: async () => ({ workerId, credentialDigest: 'b'.repeat(64) }),
    login: opened,
    submit: async () => null,
    status: async () => null,
    read: async () => null,
    disconnect: async () => null,
    close: {
      prepare: async () => status,
      status: async () => status,
      preview: async () => ({
        businessDayId: dayId,
        epoch: 1,
        sealId,
        state: 'JOURNAL_VERIFIED',
        fingerprint,
        methods: methodSet,
      }),
      finalize,
    },
  });
  let failAck = true;
  let lastBody: Record<string, unknown> | null = null;
  const fetcher: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    lastBody = body;
    const reply = await broker(new Request(url, init));
    if (body['action'] === 'CLOSE_FINALIZE' && failAck) {
      failAck = false;
      throw new Error('lost acknowledgment');
    }
    return reply;
  };
  const g = new SecondaryReadyHttpGateway({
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
  await expect(g.prepareClose(sealId)).rejects.toThrow('presence');
  await g.login('1234');
  await expect(g.prepareClose(sealId)).resolves.toMatchObject({ requiresPreviousDayClose: true });
  await expect(g.previewClose(sealId)).resolves.toMatchObject({ fingerprint, methods: methodSet });
  const request = {
    sealId,
    commandId,
    fingerprint,
    counts: [{ paymentMethodId: method, actualMinor: 1000 }],
  };
  await expect(
    g.finalizeClose({ ...request, counts: [{ paymentMethodId: method, actualMinor: -1 }] }),
  ).rejects.toThrow();
  expect(finalize).not.toHaveBeenCalled();
  await expect(g.finalizeClose(request)).rejects.toThrow('lost acknowledgment');
  const previous = lastBody;
  await expect(g.finalizeClose(request)).resolves.toMatchObject({
    state: 'CLOSED',
    reconciliationId: rec,
  });
  expect(lastBody).toEqual(previous);
  expect(finalize).toHaveBeenCalledTimes(2);
  expect(finalize.mock.calls[0]?.[0]).toEqual(finalize.mock.calls[1]?.[0]);
  const p = previous as unknown as Record<string, unknown>;
  expect(finalize.mock.calls[0]?.[0]).toMatchObject({
    authUserId,
    deviceId,
    dayId,
    presenceId: p['presenceId'],
    proofDigest: createHash('sha256').update(String(p['proof'])).digest('hex'),
    commandId,
    sealId,
    fingerprint,
  });
  const forged = await broker(
    new Request('https://fixture', {
      method: 'POST',
      headers: { authorization: 'Bearer fixture', 'x-tux-device-id': deviceId },
      body: JSON.stringify({ ...p, workerId: randomUUID() }),
    }),
  );
  expect(forged.status).toBe(400);
  expect(finalize).toHaveBeenCalledTimes(2);
});
it('primary close broker accepts exact scoped proof only and never client actor/epoch override', async () => {
  const authUserId = randomUUID(),
    deviceId = randomUUID(),
    dayId = randomUUID(),
    sealId = randomUUID(),
    localFenceId = randomUUID();
  const verify = vi.fn(async (_x: unknown) => 'JOURNAL_VERIFIED');
  const h = createPrimaryReadyBrokerHandler({
    authenticate: async () => authUserId,
    claim: async () => null,
    materialize: async () => 'ACKNOWLEDGED',
    close: { status: async () => null, freeze: async () => 'FINAL_SEAL_REQUESTED', verify },
  });
  const req = (x: unknown) =>
    h(
      new Request('https://fixture', {
        method: 'POST',
        headers: { authorization: 'Bearer fixture', 'x-tux-device-id': deviceId },
        body: JSON.stringify(x),
      }),
    );
  const body = {
    action: 'PRIMARY_CLOSE_VERIFY',
    dayId,
    epoch: 1,
    sealId,
    localFenceId,
    highwater: 3,
    journalDigest: 'a'.repeat(64),
    draftsResolved: true,
  };
  expect((await req({ ...body, draftsResolved: false })).status).toBe(400);
  expect((await req({ ...body, workerId: randomUUID() })).status).toBe(400);
  expect(verify).not.toHaveBeenCalled();
  expect((await req(body)).status).toBe(200);
  expect(verify).toHaveBeenCalledWith({
    authUserId,
    deviceId,
    dayId,
    epoch: 1,
    sealId,
    localFenceId,
    highwater: 3,
    journalDigest: 'a'.repeat(64),
    draftsResolved: true,
  });
});
