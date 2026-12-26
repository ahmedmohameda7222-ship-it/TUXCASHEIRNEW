import type { AdminSessionPrincipal, OwnerProfile, StaffCommandResult } from '@tux/admin-contracts';
import { AdminAuthorizationError } from '../authorization.js';
import { hashPin, pinLookupHash } from '../pin.js';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';

function requireOwner(principal: AdminSessionPrincipal, shopId: string) {
  if (principal.role !== 'OWNER' || !principal.shopIds.includes(shopId)) {
    throw new AdminAuthorizationError('owner_access_forbidden');
  }
}

type CommandBase = { shopId: string; commandId: string };
export type CreateOwnerProfileCommand = CommandBase & { displayName: string; newPin: string };
export type RemoveOwnerProfileCommand = CommandBase & {
  employeeId: string;
  expectedVersion: number;
};

export async function loadOwnerProfiles(
  client: AdminSupabaseClient,
  principal: AdminSessionPrincipal,
  shopId: string,
) {
  requireOwner(principal, shopId);
  return client.rpc<{ ok: boolean; owners?: OwnerProfile[]; code?: string }>(
    'read_owner_profiles_v1',
    {
      p_actor_employee_id: principal.employeeId,
      p_shop_id: shopId,
    },
  );
}

export async function createOwnerProfile(
  client: AdminSupabaseClient,
  principal: AdminSessionPrincipal,
  command: CreateOwnerProfileCommand,
  lookupSecret: string,
): Promise<StaffCommandResult> {
  requireOwner(principal, command.shopId);
  const [lookupHash, verifier] = await Promise.all([
    pinLookupHash(command.newPin, lookupSecret),
    hashPin(command.newPin),
  ]);
  return client.rpc<StaffCommandResult>('create_owner_profile_v1', {
    p_actor_employee_id: principal.employeeId,
    p_shop_id: command.shopId,
    p_display_name: command.displayName.trim(),
    p_pin_lookup_hash: lookupHash,
    p_pin_hash: verifier,
    p_command_id: command.commandId,
  });
}

export async function removeOwnerProfile(
  client: AdminSupabaseClient,
  principal: AdminSessionPrincipal,
  command: RemoveOwnerProfileCommand,
): Promise<StaffCommandResult> {
  requireOwner(principal, command.shopId);
  if (command.employeeId === principal.employeeId)
    throw new AdminAuthorizationError('owner_self_removal_forbidden');
  return client.rpc<StaffCommandResult>('remove_owner_profile_v1', {
    p_actor_employee_id: principal.employeeId,
    p_shop_id: command.shopId,
    p_employee_id: command.employeeId,
    p_expected_profile_version: command.expectedVersion,
    p_command_id: command.commandId,
  });
}
