import { describe, expect, it, vi } from 'vitest';
import type { AdminSessionPrincipal } from '@tux/admin-contracts';
import type { AdminSupabaseClient } from '../supabaseAdmin';
import { createOwnerProfile, loadOwnerProfiles, removeOwnerProfile } from './ownerProfiles';

const principal: AdminSessionPrincipal = {
  employeeId: 'owner-1',
  businessId: 'business-1',
  role: 'OWNER',
  permissions: ['staff.view', 'staff.manage'],
  shopIds: ['shop-1'],
};
const client = () => ({
  rpc: vi.fn(async () => ({ ok: true, owners: [], employeeId: 'new-owner' })),
});
const command = {
  shopId: 'shop-1',
  displayName: '  New Owner ',
  newPin: '482731',
  commandId: 'request-1',
};
const lookupSecret = 'test-secret-long-enough';

describe('trusted owner profiles', () => {
  it('rejects non-owners and unauthorized shop contexts before RPC', async () => {
    const db = client();
    const transport = db as unknown as AdminSupabaseClient;
    await expect(
      loadOwnerProfiles(transport, { ...principal, role: 'ADMIN' }, 'shop-1'),
    ).rejects.toThrow('owner_access_forbidden');
    await expect(
      createOwnerProfile(transport, { ...principal, role: 'ADMIN' }, command, lookupSecret),
    ).rejects.toThrow('owner_access_forbidden');
    await expect(
      removeOwnerProfile(transport, principal, {
        shopId: 'other',
        employeeId: 'owner-2',
        expectedVersion: 1,
        commandId: 'request-2',
      }),
    ).rejects.toThrow();
    expect(db.rpc).not.toHaveBeenCalled();
  });
  it('creates atomically with trusted actor and derived verifier, not raw PIN', async () => {
    const db = client();
    await createOwnerProfile(
      db as unknown as AdminSupabaseClient,
      principal,
      command,
      lookupSecret,
    );
    expect(db.rpc).toHaveBeenCalledOnce();
    const args = db.rpc.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(args[0]).toBe('create_owner_profile_v1');
    expect(args[1]).toMatchObject({
      p_actor_employee_id: 'owner-1',
      p_shop_id: 'shop-1',
      p_display_name: 'New Owner',
      p_command_id: 'request-1',
      p_pin_lookup_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      p_pin_hash: expect.stringMatching(/^pbkdf2-sha256\$/),
    });
    expect(JSON.stringify(args[1])).not.toContain('"482731"');
  });
  it('never sends a self-removal command and scopes all removal through the trusted actor', async () => {
    const db = client();
    const transport = db as unknown as AdminSupabaseClient;
    const removal = {
      shopId: 'shop-1',
      employeeId: 'owner-1',
      expectedVersion: 2,
      commandId: 'request-2',
    };
    await expect(removeOwnerProfile(transport, principal, removal)).rejects.toThrow(
      'owner_self_removal_forbidden',
    );
    expect(db.rpc).not.toHaveBeenCalled();
    await removeOwnerProfile(transport, principal, { ...removal, employeeId: 'owner-2' });
    expect(db.rpc).toHaveBeenCalledWith('remove_owner_profile_v1', {
      p_actor_employee_id: 'owner-1',
      p_shop_id: 'shop-1',
      p_employee_id: 'owner-2',
      p_expected_profile_version: 2,
      p_command_id: 'request-2',
    });
  });
});
