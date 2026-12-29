import { describe, expect, it, vi } from 'vitest';
import { handleCustomerAccountDeletion } from './customer-account-delete';
const uid = 'c3300000-0000-4000-8000-000000000001',
  sid = 'c3300000-0000-4000-8000-000000000002',
  proof = 'a'.repeat(64),
  origin = 'https://tux-menu.vercel.app';
const req = (action: string, token?: string, extra: Record<string, string> = {}) =>
  new Request('https://fixture/delete', {
    method: 'POST',
    headers: {
      origin,
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify({ action, proof, ...extra }),
  });
const auth = (method: string) => ({ userId: uid, sessionId: sid, method });
const store = () => ({
  verify: vi.fn(async () => auth('password')),
  prepare: vi.fn(async () => ({ status: 'PREPARED' })),
  complete: vi.fn<
    (_: string, __: string, ___: string, ____: string) => Promise<{ status: string }>
  >(async () => ({
    status: 'DELETED',
  })),
  status: vi.fn(async () => ({ status: 'DELETED' })),
});
describe('customer account deletion transport', () => {
  it('rejects unauthorized and ignores no caller-selected subject', async () => {
    const s = store();
    expect((await handleCustomerAccountDeletion(req('complete'), s, origin)).status).toBe(401);
    expect(
      (await handleCustomerAccountDeletion(req('complete', 'jwt', { userId: 'other' }), s, origin))
        .status,
    ).toBe(400);
    expect(s.complete).not.toHaveBeenCalled();
  });
  it('uses verified identity/session, hashes proof, never passes raw proof to DB', async () => {
    const s = store();
    const r = await handleCustomerAccountDeletion(req('complete', 'jwt'), s, origin);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: 'DELETED' });
    expect(s.verify).toHaveBeenCalledWith('jwt');
    expect(s.complete).toHaveBeenCalledWith(
      uid,
      sid,
      expect.stringMatching(/^[a-f0-9]{64}$/),
      'password',
    );
    expect(s.complete.mock.calls[0]?.[2]).not.toBe(proof);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
  it('requires password or OAuth AMR and same verified Auth token', async () => {
    const s = store();
    s.verify.mockResolvedValue(auth('recovery'));
    expect((await handleCustomerAccountDeletion(req('complete', 'jwt'), s, origin)).status).toBe(
      403,
    );
    expect(s.complete).not.toHaveBeenCalled();
  });
  it('lost-response receipt exposes only generic status, no account identity', async () => {
    const s = store();
    const r = await handleCustomerAccountDeletion(req('status'), s, origin);
    expect(await r.json()).toEqual({ status: 'DELETED' });
    expect(s.verify).not.toHaveBeenCalled();
    expect(s.status).toHaveBeenCalledWith(expect.stringMatching(/^[a-f0-9]{64}$/));
  });
  it('fails closed on active orders and transport failures without raw errors', async () => {
    const s = store();
    s.complete.mockResolvedValue({ status: 'ORDER_IN_PROGRESS' });
    expect((await handleCustomerAccountDeletion(req('complete', 'jwt'), s, origin)).status).toBe(
      409,
    );
    s.complete.mockRejectedValue(new Error('secret data'));
    const r = await handleCustomerAccountDeletion(req('complete', 'jwt'), s, origin);
    expect(r.status).toBe(503);
    expect(await r.text()).not.toContain('secret');
  });
});
