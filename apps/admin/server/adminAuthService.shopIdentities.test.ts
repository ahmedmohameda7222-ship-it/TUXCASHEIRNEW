import { describe, expect, it, vi } from 'vitest';
import { loadAdminSession } from './adminAuthService';
import { sha256Hex } from './session';
import type { AdminSupabaseClient } from './supabaseAdmin';
const token = 'a'.repeat(64);
const shop = {
  shop_id: 'shop-a',
  name: 'TUX Maadi',
  active: true,
  lifecycle_state: 'ACTIVE',
  temporary_closed: false,
};
function fixture(overrides: Record<string, unknown> = {}) {
  const payload = {
    session: {
      id: 'session-1',
      business_id: 'biz-1',
      employee_id: 'emp-1',
      csrf_token_hash: 'b'.repeat(64),
      expires_at: '2099-01-01T00:00:00.000Z',
      revoked_at: null,
      reauthenticated_at: null,
      credential_version: 1,
    },
    employee: {
      id: 'emp-1',
      business_id: 'biz-1',
      display_name: 'Owner',
      role: 'OWNER',
      pin_hash: 'hash',
      active: true,
      credential_version: 1,
    },
    scope: [shop],
    ...overrides,
  };
  const rpc = vi.fn(async () => payload);
  const select = vi.fn(async () => {
    throw Error('Multiple remote reads not permitted in authenticated session loading');
  });
  return { client: { rpc, select } as unknown as AdminSupabaseClient, rpc, select, payload };
}
describe('one atomic owner authentication read', () => {
  it('loads the authorized shop and names in one service-only RPC, no raw token', async () => {
    const f = fixture();
    const context = await loadAdminSession(token, f.client, undefined, true);
    expect(context.principal.shopIds).toEqual(['shop-a']);
    expect(context.principal.shopSummaries).toEqual([
      { id: 'shop-a', name: 'TUX Maadi', active: true, temporaryClosed: false },
    ]);
    expect(f.rpc).toHaveBeenCalledOnce();
    expect(f.rpc).toHaveBeenCalledWith('load_tux_admin_session_context_v1', {
      p_token_hash: sha256Hex(token),
    });
    expect(f.select).not.toHaveBeenCalled();
  });
  it('rejects multiple active restaurant records rather than selecting one', async () => {
    const f = fixture({ scope: [shop, { ...shop, shop_id: 'shop-b' }] });
    const result = await loadAdminSession(token, f.client, undefined, true);
    expect(result.principal.shopIds).toEqual([]);
    expect(result.principal.shopSummaries).toEqual([]);
  });
  it('does not expose labels on ordinary API requests or invalid labels with a valid scope', async () => {
    const f = fixture({ scope: [{ ...shop, name: null }] });
    expect((await loadAdminSession(token, f.client)).principal.shopSummaries).toEqual([]);
    const result = await loadAdminSession(token, f.client, undefined, true);
    expect(result.principal.shopIds).toEqual(['shop-a']);
    expect(result.principal.shopSummaries).toEqual([]);
  });
  it('rejects non-owner, revoked, expired and mismatched credential version', async () => {
    const base = fixture().payload;
    for (const override of [
      { employee: { ...base.employee, role: 'MANAGER' } },
      { session: { ...base.session, revoked_at: '2026-01-01T00:00:00Z' } },
      { session: { ...base.session, expires_at: '2020-01-01T00:00:00Z' } },
      { employee: { ...base.employee, credential_version: 2 } },
      { employee: { ...base.employee, business_id: 'wrong' } },
    ]) {
      await expect(loadAdminSession(token, fixture(override).client)).rejects.toMatchObject({
        status: 401,
      });
    }
  });
});
