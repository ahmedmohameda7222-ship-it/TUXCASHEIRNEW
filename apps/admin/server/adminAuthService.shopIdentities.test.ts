import { describe, expect, it } from 'vitest';

import { loadAdminSession } from './adminAuthService';
import type { AdminSupabaseClient } from './supabaseAdmin';

const token = 'a'.repeat(64);

function sessionClient(role: 'OWNER' | 'MANAGER', failNames = false, conflict = false) {
  const calls: Array<{ table: string; query: string }> = [];
  const client = {
    async select(table: string, query: URLSearchParams) {
      calls.push({ table, query: query.toString() });
      if (table === 'admin_sessions') {
        return [
          {
            id: 'session-1',
            business_id: 'biz-1',
            employee_id: 'emp-1',
            csrf_token_hash: 'b'.repeat(64),
            expires_at: '2099-01-01T00:00:00.000Z',
            revoked_at: null,
            reauthenticated_at: null,
            credential_version: 1,
          },
        ];
      }
      if (table === 'business_employees') {
        return [
          {
            id: 'emp-1',
            business_id: 'biz-1',
            display_name: role === 'OWNER' ? 'Owner' : 'Manager',
            role,
            pin_hash: 'hash',
            active: true,
            credential_version: 1,
          },
        ];
      }
      if (table === 'business_shops') {
        expect(query.get('shops.active')).toBe('eq.true');
        expect(query.get('shops.lifecycle_state')).toBe('eq.ACTIVE');
        return conflict ? [{ shop_id: 'shop-a' }, { shop_id: 'shop-b' }] : [{ shop_id: 'shop-a' }];
      }
      if (table === 'employee_shop_assignments') {
        return [{ shop_id: 'shop-b' }, { shop_id: 'shop-a' }];
      }
      if (table === 'admin_role_permissions') return [{ permission_key: 'orders.view' }];
      if (table === 'admin_employee_permissions') return [];
      if (table === 'shops') {
        if (failNames) throw new Error('shop_metadata_unavailable');
        return [
          { id: 'shop-a', name: 'TUX Maadi', active: true, temporary_closed: false },
          { id: 'shop-b', name: 'TUX Zamalek', active: false, temporary_closed: true },
          { id: 'shop-secret', name: 'Secret Shop', active: true, temporary_closed: false },
        ];
      }
      throw new Error(`unexpected table ${table}`);
    },
  } as unknown as AdminSupabaseClient;
  return { client, calls };
}

describe('authorized shop identity projection', () => {
  it('returns owner scope without exposing another shop', async () => {
    const { client, calls } = sessionClient('OWNER');
    const result = await loadAdminSession(token, client, undefined, true);
    expect(result.principal.shopSummaries).toEqual([
      { id: 'shop-a', name: 'TUX Maadi', active: true, temporaryClosed: false },
    ]);
    expect(result.principal.shopIds).toEqual(['shop-a']);
    expect(calls.filter((call) => call.table === 'shops')).toHaveLength(1);
    expect(calls.find((call) => call.table === 'shops')?.query).toContain('id=in.%28shop-a%29');
  });

  it('fails closed on conflicting active restaurant records', async () => {
    const { client } = sessionClient('OWNER', false, true);
    const result = await loadAdminSession(token, client, undefined, true);
    expect(result.principal.shopIds).toEqual([]);
    expect(result.principal.shopSummaries).toEqual([]);
  });

  it('rejects manager sessions before reading scope or permission grants', async () => {
    const { client, calls } = sessionClient('MANAGER');
    await expect(loadAdminSession(token, client, undefined, true)).rejects.toMatchObject({
      code: 'session_required',
      status: 401,
    });
    expect(calls.map((c) => c.table)).toEqual(['admin_sessions', 'business_employees']);
  });

  it('does not query shops for ordinary authorized API session checks', async () => {
    const { client, calls } = sessionClient('OWNER');
    const result = await loadAdminSession(token, client);
    expect(result.principal.shopIds).toEqual(['shop-a']);
    expect(result.principal.displayName).toBe('Owner');
    expect(calls.some((call) => call.table === 'shops')).toBe(false);
  });

  it('keeps authentication usable when the optional shop-label query fails', async () => {
    const { client } = sessionClient('OWNER', true);
    const result = await loadAdminSession(token, client, undefined, true);
    expect(result.principal.shopIds).toEqual(['shop-a']);
    expect(result.principal.displayName).toBe('Owner');
    expect(result.principal.shopSummaries).toEqual([]);
  });
});
