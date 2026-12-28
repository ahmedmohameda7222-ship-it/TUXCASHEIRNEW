import { randomUUID, pbkdf2Sync, createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  createSecondaryReadyBrokerHandler,
  verifyReadyWorkerPin,
} from './primaryReadyBrokerHandler';

it('issues only verified worker presence, hashes opaque token, refuses client-supplied actor, and reads canonical state', async () => {
  const authUserId = randomUUID(),
    deviceId = randomUUID(),
    dayId = randomUUID(),
    presenceId = randomUUID(),
    workerId = randomUUID(),
    orderId = randomUUID(),
    commandId = randomUUID();
  const salt = '8b'.repeat(16),
    pin = '1234',
    digest = pbkdf2Sync(pin, Buffer.from(salt, 'hex'), 100000, 32, 'sha256').toString('hex'),
    pinHash = `pbkdf2-sha256$100000$${salt}$${digest}`,
    proof = '9a'.repeat(32);
  const auth = vi.fn(async (token: string) => (token === 'correct' ? authUserId : null));
  const authenticatePin = vi.fn(async (_scope: unknown, entered: string) =>
    verifyReadyWorkerPin(entered, [{ workerId, pinHash }]),
  );
  const login = vi.fn(async (input: unknown) => ({
    presenceId,
    workerSessionId: randomUUID(),
    input,
  }));
  const submit = vi.fn(async (input: unknown) => ({ commandId, state: 'QUEUED', input }));
  const read = vi.fn(async (input: unknown) => ({
    id: orderId,
    revision: 0,
    readyForPickup: false,
    input,
  }));
  const submitDone = vi.fn(async (input: unknown) => ({ commandId, state: 'QUEUED', input }));
  const handler = createSecondaryReadyBrokerHandler({
    authenticate: auth,
    authenticatePin,
    login,
    submit,
    status: read,
    read,
    disconnect: read,
    submitDone,
    readCollection: read,
  });
  const req = (body: unknown, token = 'correct') =>
    handler(
      new Request('https://fixture/secondary', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tux-device-id': deviceId,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
    );
  const base = { dayId, presenceId, proof };
  expect((await req({ ...base, action: 'LOGIN_READY', pin: '1234' }, 'wrong')).status).toBe(401);
  expect((await req({ ...base, action: 'LOGIN_READY', pin: '0000' })).status).toBe(401);
  expect((await req({ ...base, action: 'LOGIN_READY', pin, workerId })).status).toBe(400);
  expect(login).not.toHaveBeenCalled();
  expect((await req({ ...base, action: 'LOGIN_READY', pin })).status).toBe(200);
  const proofDigest = createHash('sha256').update(proof).digest('hex');
  const credentialDigest = createHash('sha256').update(pinHash).digest('hex');
  expect(login).toHaveBeenCalledWith({
    authUserId,
    deviceId,
    dayId,
    presenceId,
    proofDigest,
    workerId,
    credentialDigest,
  });
  expect(
    (await req({ ...base, action: 'SUBMIT_READY', commandId, orderId, revision: 0, workerId }))
      .status,
  ).toBe(400);
  expect(
    (await req({ ...base, action: 'SUBMIT_READY', commandId, orderId, revision: 0 })).status,
  ).toBe(200);
  expect(submit).toHaveBeenCalledWith({
    authUserId,
    deviceId,
    dayId,
    presenceId,
    proofDigest,
    commandId,
    orderId,
    revision: 0,
  });
  expect((await req({ ...base, action: 'READ_READY', orderId })).status).toBe(200);
  expect(read).toHaveBeenCalledWith({
    authUserId,
    deviceId,
    dayId,
    presenceId,
    proofDigest,
    orderId,
  });
  expect(
    (
      await req({
        ...base,
        action: 'SUBMIT_DONE',
        commandId,
        orderId,
        revision: 1,
        configurationVersion: 7,
        payment: { mode: 'CASH' },
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await req({
        ...base,
        action: 'SUBMIT_DONE',
        commandId,
        orderId,
        revision: 1,
        configurationVersion: 7,
      })
    ).status,
  ).toBe(200);
  expect(submitDone).toHaveBeenCalledWith({
    authUserId,
    deviceId,
    dayId,
    presenceId,
    proofDigest,
    commandId,
    orderId,
    revision: 1,
    configurationVersion: 7,
  });
});
