import {
  AdminAuthError,
  credentialVersion,
  loadAdminSession,
  loginAdmin,
  requireSessionCsrf,
  restoreSessionCsrf,
} from './adminAuthService.js';
import { getAdminServerEnv } from './env.js';
import { parseRealtimeLease, publicRealtimeKey } from './adminRealtimeLease.js';
import {
  clientFingerprint,
  firstHeader,
  readJsonObject,
  requireSameOrigin,
  sendJson,
  shouldUseSecureCookie,
  type AdminRequest,
  type AdminResponse,
} from './http.js';
import {
  AdminRateLimitError,
  claimAdminPinAttempt,
  clearAdminPinAttempts,
  createAdminPinRateLimitRpc,
  deriveAdminRateKey,
} from './loginRateLimit.js';
import { AdminReauthError, reauthenticateAdminSession } from './reauth.js';
import { hashPin, pinLookupHash } from './pin.js';
import {
  ADMIN_SESSION_TTL_SECONDS,
  adminSessionCookie,
  clearAdminSessionCookie,
  readAdminSessionToken,
  sha256Hex,
} from './session.js';
import { AdminSupabaseClient, AdminSupabaseError } from './supabaseAdmin.js';

export type { AdminRequest, AdminResponse } from './http.js';

const PIN_PATTERN = /^\d{4,12}$/;

function serverContext(): {
  env: ReturnType<typeof getAdminServerEnv>;
  client: AdminSupabaseClient;
} {
  const env = getAdminServerEnv();
  return { env, client: new AdminSupabaseClient(env) };
}

function handleFailure(response: AdminResponse, error: unknown): void {
  if (error instanceof AdminRateLimitError) {
    response.setHeader('retry-after', String(error.retryAfterSeconds));
    sendJson(response, 429, { error: error.code });
    return;
  }
  if (error instanceof AdminAuthError || error instanceof AdminReauthError) {
    sendJson(response, error.status, { error: error.code });
    return;
  }
  if (error instanceof AdminSupabaseError) {
    console.error('Admin backend database request failed', { status: error.status });
    sendJson(response, 502, { error: 'admin_backend_unavailable' });
    return;
  }
  const message = error instanceof Error ? error.message : 'unknown_error';
  if (message.includes('missing') || message.includes('too_short') || message.includes('invalid')) {
    console.error('Admin server configuration or request validation failed', { code: message });
  } else {
    console.error('Admin request failed');
  }
  sendJson(response, 500, { error: 'admin_request_failed' });
}

function requireMethod(
  request: AdminRequest,
  response: AdminResponse,
  expected: 'GET' | 'POST',
): boolean {
  if (request.method === expected) return true;
  response.setHeader('allow', expected);
  sendJson(response, 405, { error: 'method_not_allowed' });
  return false;
}

async function loadRequestSession(
  request: AdminRequest,
  client: AdminSupabaseClient,
  includeShopSummaries = false,
) {
  const token = readAdminSessionToken(firstHeader(request.headers.cookie));
  if (!token) throw new AdminAuthError('session_required', 401);
  return {
    token,
    context: await loadAdminSession(token, client, undefined, includeShopSummaries),
  };
}

export async function handleAdminLogin(
  request: AdminRequest,
  response: AdminResponse,
): Promise<void> {
  if (!requireMethod(request, response, 'POST') || !requireSameOrigin(request, response)) return;
  try {
    const body = await readJsonObject(request);
    const pin = typeof body['pin'] === 'string' ? body['pin'].trim() : '';
    if (!PIN_PATTERN.test(pin)) {
      sendJson(response, 400, { error: 'invalid_login_request' });
      return;
    }
    const { env, client } = serverContext();
    const result = await loginAdmin(pin, clientFingerprint(request), client, env);
    response.setHeader(
      'set-cookie',
      adminSessionCookie(result.material.token, {
        secure: shouldUseSecureCookie(request),
        maxAgeSeconds: env.sessionTtlSeconds,
      }),
    );
    sendJson(response, 200, {
      principal: result.principal,
      csrfToken: result.material.csrfToken,
    });
  } catch (error) {
    handleFailure(response, error);
  }
}

export async function handleAdminSession(
  request: AdminRequest,
  response: AdminResponse,
): Promise<void> {
  const query = new URL(request.url ?? '/', 'https://tux.invalid').searchParams;
  if (query.get('realtime') === '1') {
    if (!requireMethod(request, response, 'POST') || !requireSameOrigin(request, response)) return;
    try {
      const token = readAdminSessionToken(firstHeader(request.headers.cookie));
      if (!token) throw new AdminAuthError('session_required', 401);
      const csrf = firstHeader(request.headers['x-tux-admin-csrf']).trim();
      if (!/^[a-f0-9]{64}$/.test(csrf)) throw new AdminAuthError('csrf_invalid', 403);
      const { env, client } = serverContext();
      const publishableKey = publicRealtimeKey();
      if (!publishableKey || publishableKey === env.serviceRoleKey) {
        sendJson(response, 503, { error: 'realtime_unavailable' });
        return;
      }
      const raw = await client.rpc<unknown>('issue_tux_admin_realtime_capability_v1', {
        p_token_hash: sha256Hex(token),
        p_csrf_hash: sha256Hex(csrf),
      });
      if (raw === null) throw new AdminAuthError('session_required', 401);
      const lease = parseRealtimeLease(raw);
      if (!lease) {
        sendJson(response, 503, { error: 'realtime_unavailable' });
        return;
      }
      sendJson(response, 200, { ...lease, projectUrl: env.supabaseUrl, publishableKey });
    } catch (error) {
      handleFailure(response, error);
    }
    return;
  }
  if (query.get('revisions') === '1') {
    if (!requireMethod(request, response, 'GET')) return;
    if (firstHeader(request.headers.origin) && !requireSameOrigin(request, response)) return;
    try {
      const token = readAdminSessionToken(firstHeader(request.headers.cookie));
      if (!token) throw new AdminAuthError('session_required', 401);
      const { client } = serverContext();
      const raw = await client.rpc<{ shopId?: unknown; scopes?: unknown } | null>(
        'read_tux_admin_revision_probe_v1',
        { p_token_hash: sha256Hex(token) },
      );
      if (!raw) throw new AdminAuthError('session_required', 401);
      const keys = [
        'configuration',
        'orders',
        'inventory',
        'purchasing',
        'finance',
        'staff',
        'customers',
        'whatsapp',
      ] as const;
      const source = raw.scopes as Record<string, unknown> | undefined;
      if (
        typeof raw.shopId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(raw.shopId) ||
        !source ||
        keys.some((key) => typeof source[key] !== 'string' || !/^\d+$/.test(source[key] as string))
      ) {
        sendJson(response, 503, { error: 'revision_probe_unavailable' });
        return;
      }
      sendJson(response, 200, {
        shopId: raw.shopId,
        scopes: Object.fromEntries(keys.map((key) => [key, source[key]])),
      });
    } catch (error) {
      handleFailure(response, error);
    }
    return;
  }
  if (request.method === 'POST') {
    await handleOwnPinChange(request, response);
    return;
  }
  if (request.method !== 'GET') {
    response.setHeader('allow', 'GET, POST');
    sendJson(response, 405, { error: 'method_not_allowed' });
    return;
  }
  try {
    const { client } = serverContext();
    const { token, context } = await loadRequestSession(request, client, true);
    const csrfToken = await restoreSessionCsrf(context, token, client);
    sendJson(response, 200, { principal: context.principal, csrfToken });
  } catch (error) {
    handleFailure(response, error);
  }
}

/** Only the authenticated owner may rotate their own Admin PIN. Never accepts a target ID. */
async function handleOwnPinChange(request: AdminRequest, response: AdminResponse): Promise<void> {
  if (!requireSameOrigin(request, response)) return;
  try {
    const body = await readJsonObject(request);
    const newPin = typeof body['newPin'] === 'string' ? body['newPin'] : '';
    if (Object.keys(body).some((key) => key !== 'newPin') || !PIN_PATTERN.test(newPin)) {
      sendJson(response, 400, { error: 'invalid_pin_change_request' });
      return;
    }
    const { env, client } = serverContext();
    const { context } = await loadRequestSession(request, client);
    requireSessionCsrf(context, firstHeader(request.headers['x-tux-admin-csrf']).trim());
    const currentHash = context.employee.pin_hash;
    if (!currentHash) throw new AdminAuthError('session_required', 401);
    const rateKey = await deriveAdminRateKey(clientFingerprint(request), env.rateLimitSecret);
    const limiter = createAdminPinRateLimitRpc(client);
    await claimAdminPinAttempt(rateKey, limiter);
    const [lookupHash, verifier] = await Promise.all([
      pinLookupHash(newPin, env.pinLookupSecret),
      hashPin(newPin),
    ]);
    // The live Owner session is the authentication proof. The RPC rechecks
    // the session, OWNER role, credential generation and exact loaded verifier
    // under lock, then updates credential and revokes
    // sessions together. No raw PIN is stored or sent to the database.
    const result = await client.rpc<{ ok: boolean; code?: string }>('change_own_owner_pin_v1', {
      p_actor_employee_id: context.employee.id,
      p_session_id: context.session.id,
      p_expected_credential_version: credentialVersion(context.employee.credential_version),
      p_expected_pin_hash: currentHash,
      p_pin_lookup_hash: lookupHash,
      p_pin_hash: verifier,
    });
    if (!result.ok) {
      if (result.code === 'session_required') throw new AdminAuthError('session_required', 401);
      if (result.code === 'pin_unchanged') {
        sendJson(response, 400, { error: 'pin_unchanged' });
        return;
      }
      if (result.code === 'stale_credential' || result.code === 'pin_already_in_use') {
        sendJson(response, 409, { error: result.code });
        return;
      }
      throw new Error('admin_pin_change_failed');
    }
    // Credential rotation is already committed. A rate-counter cleanup failure
    // must not report the successful change as a failure.
    await clearAdminPinAttempts(rateKey, limiter).catch(() => undefined);
    response.setHeader('set-cookie', clearAdminSessionCookie(shouldUseSecureCookie(request)));
    sendJson(response, 200, { ok: true, reauthenticationRequired: true });
  } catch (error) {
    handleFailure(response, error);
  }
}

export async function handleAdminLogout(
  request: AdminRequest,
  response: AdminResponse,
): Promise<void> {
  if (!requireMethod(request, response, 'POST') || !requireSameOrigin(request, response)) return;
  try {
    const { client } = serverContext();
    const { context } = await loadRequestSession(request, client);
    requireSessionCsrf(context, firstHeader(request.headers['x-tux-admin-csrf']).trim());
    await client.update<unknown>(
      'admin_sessions',
      new URLSearchParams({ id: `eq.${context.session.id}`, revoked_at: 'is.null' }),
      { revoked_at: new Date().toISOString() },
    );
    response.setHeader('set-cookie', clearAdminSessionCookie(shouldUseSecureCookie(request)));
    sendJson(response, 200, { ok: true });
  } catch (error) {
    handleFailure(response, error);
  }
}

export async function handleAdminReauth(
  request: AdminRequest,
  response: AdminResponse,
): Promise<void> {
  if (!requireMethod(request, response, 'POST') || !requireSameOrigin(request, response)) return;
  try {
    const body = await readJsonObject(request);
    const pin = typeof body['pin'] === 'string' ? body['pin'].trim() : '';
    if (!PIN_PATTERN.test(pin)) {
      sendJson(response, 400, { error: 'invalid_reauth_request' });
      return;
    }
    const { env, client } = serverContext();
    const { context } = await loadRequestSession(request, client);
    requireSessionCsrf(context, firstHeader(request.headers['x-tux-admin-csrf']).trim());
    if (!context.employee.pin_hash) throw new AdminAuthError('employee_inactive', 403);

    const rateKey = await deriveAdminRateKey(clientFingerprint(request), env.rateLimitSecret);
    const limiter = createAdminPinRateLimitRpc(client);
    await claimAdminPinAttempt(rateKey, limiter);

    const at = await reauthenticateAdminSession(
      {
        sessionId: context.session.id,
        employeeId: context.employee.id,
        pinHash: context.employee.pin_hash,
      },
      pin,
      {
        now: () => new Date(),
        async markReauthenticated(sessionId, timestamp) {
          await client.update<unknown>(
            'admin_sessions',
            new URLSearchParams({ id: `eq.${sessionId}`, revoked_at: 'is.null' }),
            { reauthenticated_at: timestamp.toISOString(), last_seen_at: timestamp.toISOString() },
          );
        },
      },
    );
    await clearAdminPinAttempts(rateKey, limiter);
    sendJson(response, 200, { ok: true, reauthenticatedAt: at.toISOString() });
  } catch (error) {
    handleFailure(response, error);
  }
}

export const ADMIN_DEFAULT_SESSION_TTL_SECONDS = ADMIN_SESSION_TTL_SECONDS;
