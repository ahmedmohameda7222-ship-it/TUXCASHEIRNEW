import type { AdminSessionPrincipal } from '@tux/admin-contracts';

import { ADMIN_PERMISSIONS } from './adminContractRuntime.js';

import type { AdminServerEnv } from './env.js';
import {
  claimAdminPinAttempt,
  clearAdminPinAttempts,
  createAdminPinRateLimitRpc,
  deriveAdminRateKey,
  type AdminClientFingerprint,
} from './loginRateLimit.js';
import { pinLookupHash, verifyPin } from './pin.js';
import {
  createSessionMaterial,
  csrfMatches,
  deriveAdminCsrfToken,
  sha256Hex,
  type AdminSessionMaterial,
} from './session.js';
import type { AdminSupabaseClient } from './supabaseAdmin.js';

export type AdminEmployeeRow = {
  id: string;
  business_id: string;
  display_name: string;
  role: string;
  pin_hash: string | null;
  active: boolean;
  credential_version: number | string;
};

export type AdminSessionRow = {
  id: string;
  business_id: string;
  employee_id: string;
  csrf_token_hash: string;
  expires_at: string;
  revoked_at: string | null;
  reauthenticated_at: string | null;
  credential_version: number | string;
};

export type AdminSessionContext = {
  session: AdminSessionRow;
  employee: AdminEmployeeRow;
  principal: AdminSessionPrincipal;
};

export class AdminAuthError extends Error {
  constructor(
    readonly code:
      | 'invalid_pin'
      | 'session_required'
      | 'session_expired'
      | 'csrf_invalid'
      | 'employee_inactive'
      | 'authorization_state_invalid',
    readonly status: number,
  ) {
    super(code);
    this.name = 'AdminAuthError';
  }
}

function query(entries: Readonly<Record<string, string>>): URLSearchParams {
  return new URLSearchParams(entries);
}

export function credentialVersion(value: number | string): number {
  const version = Number(value);
  if (!Number.isSafeInteger(version) || version < 1)
    throw new AdminAuthError('authorization_state_invalid', 500);
  return version;
}

async function resolvePrincipal(
  employee: AdminEmployeeRow,
  client: AdminSupabaseClient,
  includeShopSummaries = false,
): Promise<AdminSessionPrincipal> {
  if (employee.role !== 'OWNER') throw new AdminAuthError('session_required', 401);
  const rows = await client.select<Array<{ shop_id: string }>>(
    'business_shops',
    query({
      select: 'shop_id,shops!inner(active)',
      business_id: `eq.${employee.business_id}`,
      'shops.active': 'eq.true',
      'shops.lifecycle_state': 'eq.ACTIVE',
    }),
  );
  const shopIds = new Set(rows.map((row) => row.shop_id));

  // These labels are strictly display metadata, not a new authorization scope.
  // Filter the service-role read to IDs that the principal is already entitled
  // to select, and never return an unassigned shop even if the store drifts.
  const authorizedIds = shopIds.size === 1 ? [...shopIds] : [];
  let shopSummaries: NonNullable<AdminSessionPrincipal['shopSummaries']> = [];
  if (includeShopSummaries && authorizedIds.length > 0) {
    try {
      const rows = await client.select<
        Array<{ id: string; name: string; active: boolean; temporary_closed: boolean }>
      >(
        'shops',
        query({
          select: 'id,name,active,temporary_closed',
          id: `in.(${authorizedIds.join(',')})`,
        }),
      );
      const allowed = new Set(authorizedIds);
      const validRows = new Map(
        rows
          .filter(
            (row) =>
              allowed.has(row.id) &&
              typeof row.name === 'string' &&
              row.name.trim().length > 0 &&
              typeof row.active === 'boolean' &&
              typeof row.temporary_closed === 'boolean',
          )
          .map((row) => [row.id, row]),
      );
      shopSummaries = authorizedIds.flatMap((id) => {
        const row = validRows.get(id);
        return row
          ? [
              {
                id,
                name: row.name,
                active: row.active,
                temporaryClosed: row.temporary_closed,
              },
            ]
          : [];
      });
    } catch {
      // A transient identity read must not invalidate an otherwise valid
      // authenticated session. The sole authoritative restaurant ID remains available.
      shopSummaries = [];
    }
  }

  return {
    employeeId: employee.id,
    displayName: employee.display_name,
    businessId: employee.business_id,
    role: 'OWNER',
    permissions: [...ADMIN_PERMISSIONS],
    shopIds: authorizedIds,
    shopSummaries,
  };
}

export async function loginAdmin(
  pin: string,
  fingerprint: AdminClientFingerprint,
  client: AdminSupabaseClient,
  env: AdminServerEnv,
  now = new Date(),
): Promise<{
  material: AdminSessionMaterial;
  principal: AdminSessionPrincipal;
}> {
  const rateKey = await deriveAdminRateKey(fingerprint, env.rateLimitSecret);
  const limiter = createAdminPinRateLimitRpc(client);
  await claimAdminPinAttempt(rateKey, limiter);

  const lookupHash = await pinLookupHash(pin, env.pinLookupSecret);
  const employees = await client.select<AdminEmployeeRow[]>(
    'business_employees',
    query({
      select: 'id,business_id,display_name,role,pin_hash,active,credential_version',
      pin_lookup_hash: `eq.${lookupHash}`,
      active: 'eq.true',
      role: 'eq.OWNER',
      limit: '2',
    }),
  );
  const employee = employees.length === 1 ? employees[0] : undefined;
  if (
    !employee?.active ||
    employee.role !== 'OWNER' ||
    !employee.pin_hash ||
    !(await verifyPin(pin, employee.pin_hash))
  ) {
    throw new AdminAuthError('invalid_pin', 401);
  }

  const principal = await resolvePrincipal(employee, client, true);
  const material = createSessionMaterial(now, env.sessionTtlSeconds);
  await client.insert<unknown>('admin_sessions', {
    business_id: employee.business_id,
    employee_id: employee.id,
    token_hash: material.tokenHash,
    csrf_token_hash: material.csrfTokenHash,
    credential_version: credentialVersion(employee.credential_version),
    expires_at: material.expiresAt.toISOString(),
  });
  await clearAdminPinAttempts(rateKey, limiter);
  return { material, principal };
}

export async function loadAdminSession(
  token: string,
  client: AdminSupabaseClient,
  now = new Date(),
  includeShopSummaries = false,
): Promise<AdminSessionContext> {
  const tokenHash = sha256Hex(token);
  const row = await client.rpc<{
    session: AdminSessionRow;
    employee: AdminEmployeeRow | null;
    scope: ReadonlyArray<{
      shop_id: string;
      name: string | null;
      active: boolean;
      lifecycle_state: string;
      temporary_closed: boolean;
    }>;
  } | null>('load_tux_admin_session_context_v1', { p_token_hash: tokenHash });
  const session = row?.session;
  if (!session || session.revoked_at !== null) throw new AdminAuthError('session_required', 401);
  if (
    !Number.isFinite(Date.parse(session.expires_at)) ||
    new Date(session.expires_at).getTime() <= now.getTime()
  ) {
    throw new AdminAuthError('session_expired', 401);
  }
  const employee = row?.employee;
  if (!employee?.active || employee.role !== 'OWNER')
    throw new AdminAuthError('session_required', 401);
  if (
    employee.id !== session.employee_id ||
    employee.business_id !== session.business_id ||
    !employee.pin_hash ||
    credentialVersion(employee.credential_version) !== credentialVersion(session.credential_version)
  )
    throw new AdminAuthError('session_required', 401);
  if (!Array.isArray(row?.scope)) throw new AdminAuthError('authorization_state_invalid', 500);
  const scopes = row.scope.filter(
    (shop) =>
      typeof shop.shop_id === 'string' &&
      shop.shop_id.length > 0 &&
      shop.active === true &&
      shop.lifecycle_state === 'ACTIVE',
  );
  const byId = new Map(scopes.map((shop) => [shop.shop_id, shop]));
  const shopIds = byId.size === 1 ? [...byId.keys()] : [];
  const shop = shopIds.length === 1 ? byId.get(shopIds[0]!) : undefined;
  const shopSummaries =
    includeShopSummaries &&
    shop &&
    typeof shop.name === 'string' &&
    shop.name.trim() &&
    typeof shop.temporary_closed === 'boolean'
      ? [
          {
            id: shop.shop_id,
            name: shop.name,
            active: true,
            temporaryClosed: shop.temporary_closed,
          },
        ]
      : [];
  const principal: AdminSessionPrincipal = {
    employeeId: employee.id,
    displayName: employee.display_name,
    businessId: employee.business_id,
    role: 'OWNER',
    permissions: [...ADMIN_PERMISSIONS],
    shopIds,
    shopSummaries,
  };
  return { session, employee, principal };
}

export function requireSessionCsrf(context: AdminSessionContext, csrfToken: string): void {
  if (!csrfMatches(csrfToken, context.session.csrf_token_hash)) {
    throw new AdminAuthError('csrf_invalid', 403);
  }
}

export async function restoreSessionCsrf(
  context: AdminSessionContext,
  sessionToken: string,
  client: AdminSupabaseClient,
  now = new Date(),
): Promise<string> {
  const csrfToken = deriveAdminCsrfToken(sessionToken);
  if (!csrfMatches(csrfToken, context.session.csrf_token_hash)) {
    throw new AdminAuthError('csrf_invalid', 403);
  }
  await client.update<unknown>(
    'admin_sessions',
    query({ id: `eq.${context.session.id}`, revoked_at: 'is.null' }),
    { last_seen_at: now.toISOString() },
  );
  return csrfToken;
}
