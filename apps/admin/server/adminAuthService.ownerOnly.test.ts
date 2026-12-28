import { beforeAll, describe, expect, it, vi } from 'vitest';
import { loadAdminSession, loginAdmin } from './adminAuthService';
import { hashPin } from './pin';
import type { AdminServerEnv } from './env';
import type { AdminSupabaseClient } from './supabaseAdmin';

let pinHash: string;
const pin = '581930'; // synthetic test-only credential
const now = new Date('2026-12-26T14:00:00Z');
const env = {
  rateLimitSecret: 'test-rate-limit-secret-long',
  pinLookupSecret: 'test-pin-lookup-secret-long',
  sessionTtlSeconds: 1800,
} as AdminServerEnv;
function db(
  role: 'OWNER' | 'ADMIN' | 'MANAGER' | 'STAFF',
  employeeVersion = 3,
  sessionVersion = 3,
) {
  const select = vi.fn(async (table: string) => {
    if (table === 'admin_sessions')
      return [
        {
          id: 's1',
          employee_id: 'e1',
          business_id: 'b1',
          csrf_token_hash: 'a'.repeat(64),
          expires_at: '2099-12-26T14:00:00Z',
          revoked_at: null,
          reauthenticated_at: null,
          credential_version: sessionVersion,
        },
      ];
    if (table === 'business_employees')
      return [
        {
          id: 'e1',
          business_id: 'b1',
          display_name: role,
          active: true,
          role,
          pin_hash: pinHash,
          credential_version: employeeVersion,
        },
      ];
    if (table === 'business_shops') return [{ shop_id: 'shop1' }];
    if (table === 'shops') return [];
    if (table === 'employee_shop_assignments') return [{ shop_id: 'shop1' }];
    if (table === 'admin_role_permissions' || table === 'admin_employee_permissions') return [];
    throw new Error(table);
  });
  const rpc = vi.fn(async (name: string) => {
    if (name === 'claim_tux_admin_pin_attempt') return [{ allowed: true, retry_after_seconds: 0 }];
    if (name === 'load_tux_admin_session_context_v1')
      return {
        session: (await select('admin_sessions'))[0],
        employee: (await select('business_employees'))[0],
        scope: [
          {
            shop_id: 'shop1',
            name: 'Fixture',
            active: true,
            lifecycle_state: 'ACTIVE',
            temporary_closed: false,
          },
        ],
      };
    return null;
  });
  const insert = vi.fn(async () => null);
  return { client: { select, insert, rpc } as unknown as AdminSupabaseClient, select, insert, rpc };
}

beforeAll(async () => {
  pinHash = await hashPin(pin);
});

describe('owner-only Admin session authority', () => {
  for (const role of ['ADMIN', 'MANAGER', 'STAFF'] as const) {
    it(`denies valid ${role} PIN and pre-existing sessions`, async () => {
      const fixture = db(role);
      await expect(
        loginAdmin(pin, { ip: '192.0.2.1', userAgent: 'test' }, fixture.client, env, now),
      ).rejects.toMatchObject({ code: 'invalid_pin', status: 401 });
      expect(fixture.insert).not.toHaveBeenCalled();
      await expect(loadAdminSession('token', fixture.client, now)).rejects.toMatchObject({
        code: 'session_required',
        status: 401,
      });
    });
  }
  it('denies before owner PIN lookup when the shared budget is exhausted', async () => {
    const fixture = db('OWNER');
    fixture.rpc.mockResolvedValueOnce([{ allowed: false, retry_after_seconds: 321 }]);
    await expect(
      loginAdmin(pin, { ip: '192.0.2.1', userAgent: 'test' }, fixture.client, env, now),
    ).rejects.toMatchObject({ code: 'too_many_pin_attempts', retryAfterSeconds: 321 });
    expect(fixture.select).not.toHaveBeenCalled();
    expect(fixture.insert).not.toHaveBeenCalled();
  });
  it('fails closed before owner lookup if the rate-limit RPC is unavailable', async () => {
    const fixture = db('OWNER');
    fixture.rpc.mockRejectedValueOnce(new Error('synthetic limiter unavailable'));
    await expect(
      loginAdmin(pin, { ip: '192.0.2.1', userAgent: 'test' }, fixture.client, env, now),
    ).rejects.toThrow('synthetic limiter unavailable');
    expect(fixture.select).not.toHaveBeenCalled();
    expect(fixture.insert).not.toHaveBeenCalled();
  });
  it('creates an owner session with the exact verified credential generation', async () => {
    const fixture = db('OWNER');
    await expect(
      loginAdmin(pin, { ip: '192.0.2.1', userAgent: 'test' }, fixture.client, env, now),
    ).resolves.toMatchObject({ principal: { role: 'OWNER' } });
    expect(fixture.insert).toHaveBeenCalledWith(
      'admin_sessions',
      expect.objectContaining({ credential_version: 3 }),
    );
  });
  it('denies a session whose credential generation is stale even if its revoke was raced', async () => {
    const fixture = db('OWNER', 4, 3);
    await expect(loadAdminSession('token', fixture.client, now)).rejects.toMatchObject({
      code: 'session_required',
      status: 401,
    });
  });
});
