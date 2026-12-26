import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  handleAdminReauth,
  handleAdminSession,
  type AdminRequest,
  type AdminResponse,
} from './adminAuthGateway';
import { hashPin, verifyPin } from './pin';
import { deriveAdminCsrfToken, sha256Hex } from './session';

const sessionToken = 'ab'.repeat(32);
const csrfToken = deriveAdminCsrfToken(sessionToken);
let pinHash = '';
let previousEnv: Record<string, string | undefined> = {};

type FetchState = {
  rateAllowed: boolean;
  retryAfterSeconds?: number;
  calls: Array<{ path: string; method: string }>;
  pinChangePayload?: Record<string, unknown>;
  pinChangeFailure?: string;
  role?: string;
};

function request(pin: string): AdminRequest {
  return {
    method: 'POST',
    headers: {
      origin: 'https://admin.tux.example',
      host: 'admin.tux.example',
      'x-forwarded-proto': 'https',
      'x-forwarded-for': '203.0.113.10',
      'user-agent': 'admin-gateway-test',
      cookie: `tux_admin_session=${sessionToken}`,
      'x-tux-admin-csrf': csrfToken,
    },
    body: { pin },
  } as unknown as AdminRequest;
}

function responseCapture(): {
  response: AdminResponse;
  status: () => number;
  body: () => Record<string, unknown>;
  header: (name: string) => string | undefined;
} {
  let statusCode = 200;
  let rawBody = '';
  const headers = new Map<string, string>();
  const response = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(value: number) {
      statusCode = value;
    },
    setHeader(name: string, value: string | number | readonly string[]) {
      headers.set(name.toLowerCase(), Array.isArray(value) ? value.join(',') : String(value));
      return response;
    },
    end(value?: unknown) {
      rawBody = value === undefined ? '' : String(value);
      return response;
    },
  } as unknown as AdminResponse;
  return {
    response,
    status: () => statusCode,
    body: () => JSON.parse(rawBody) as Record<string, unknown>,
    header: (name) => headers.get(name.toLowerCase()),
  };
}

function installSupabaseFake(state: FetchState): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const rawUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(rawUrl);
      const method = init?.method ?? 'GET';
      state.calls.push({ path: `${url.pathname}${url.search}`, method });

      if (url.pathname.endsWith('/rest/v1/admin_sessions') && method === 'GET') {
        return Response.json([
          {
            id: 'session-1',
            business_id: 'business-1',
            employee_id: 'employee-1',
            csrf_token_hash: sha256Hex(csrfToken),
            expires_at: '2099-01-01T00:00:00.000Z',
            revoked_at: null,
            reauthenticated_at: null,
            credential_version: 1,
          },
        ]);
      }
      if (url.pathname.endsWith('/rest/v1/business_employees') && method === 'GET') {
        return Response.json([
          {
            id: 'employee-1',
            business_id: 'business-1',
            display_name: 'Owner',
            role: state.role ?? 'OWNER',
            pin_hash: pinHash,
            credential_version: 1,
            active: true,
          },
        ]);
      }
      if (url.pathname.endsWith('/rest/v1/business_shops') && method === 'GET') {
        return Response.json([{ shop_id: 'shop-1' }]);
      }
      if (url.pathname.endsWith('/rest/v1/rpc/claim_tux_admin_pin_attempt')) {
        return Response.json([
          {
            allowed: state.rateAllowed,
            retry_after_seconds: state.retryAfterSeconds ?? 0,
          },
        ]);
      }
      if (url.pathname.endsWith('/rest/v1/rpc/clear_tux_admin_pin_attempts')) {
        return Response.json(null);
      }
      if (url.pathname.endsWith('/rest/v1/rpc/change_own_owner_pin_v1')) {
        state.pinChangePayload = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json(
          state.pinChangeFailure ? { ok: false, code: state.pinChangeFailure } : { ok: true },
        );
      }
      if (url.pathname.endsWith('/rest/v1/admin_sessions') && method === 'PATCH') {
        return Response.json([]);
      }
      return Response.json({ error: 'unexpected_fake_request' }, { status: 500 });
    }),
  );
}

beforeEach(async () => {
  pinHash = await hashPin('482731');
  previousEnv = {
    TUX_SUPABASE_URL: process.env['TUX_SUPABASE_URL'],
    TUX_SUPABASE_SERVICE_ROLE_KEY: process.env['TUX_SUPABASE_SERVICE_ROLE_KEY'],
    TUX_ADMIN_PIN_LOOKUP_SECRET: process.env['TUX_ADMIN_PIN_LOOKUP_SECRET'],
    TUX_ADMIN_RATE_LIMIT_SECRET: process.env['TUX_ADMIN_RATE_LIMIT_SECRET'],
  };
  process.env['TUX_SUPABASE_URL'] = 'https://example.supabase.co';
  process.env['TUX_SUPABASE_SERVICE_ROLE_KEY'] = 'test-service-role-key-0123456789';
  process.env['TUX_ADMIN_PIN_LOOKUP_SECRET'] = 'test-pin-lookup-secret-0123456789';
  process.env['TUX_ADMIN_RATE_LIMIT_SECRET'] = 'test-rate-limit-secret-0123456789';
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('Admin reauthentication HTTP boundary', () => {
  it('returns 401 for a wrong PIN and does not mark or clear reauthentication state', async () => {
    const state: FetchState = { rateAllowed: true, calls: [] };
    installSupabaseFake(state);
    const capture = responseCapture();

    await handleAdminReauth(request('482732'), capture.response);

    expect(capture.status()).toBe(401);
    expect(capture.body()).toEqual({ error: 'invalid_pin' });
    expect(state.calls.some((call) => call.path.includes('claim_tux_admin_pin_attempt'))).toBe(
      true,
    );
    expect(state.calls.some((call) => call.method === 'PATCH')).toBe(false);
    expect(state.calls.some((call) => call.path.includes('clear_tux_admin_pin_attempts'))).toBe(
      false,
    );
  });

  it('returns 429 with Retry-After before PIN verification when the shared throttle denies', async () => {
    const state: FetchState = { rateAllowed: false, retryAfterSeconds: 321, calls: [] };
    installSupabaseFake(state);
    const capture = responseCapture();

    await handleAdminReauth(request('482731'), capture.response);

    expect(capture.status()).toBe(429);
    expect(capture.body()).toEqual({ error: 'too_many_pin_attempts' });
    expect(capture.header('retry-after')).toBe('321');
    expect(state.calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('marks reauthentication and clears the throttle only after a correct PIN', async () => {
    const state: FetchState = { rateAllowed: true, calls: [] };
    installSupabaseFake(state);
    const capture = responseCapture();

    await handleAdminReauth(request('482731'), capture.response);

    expect(capture.status()).toBe(200);
    expect(capture.body()['ok']).toBe(true);
    expect(state.calls.some((call) => call.method === 'PATCH')).toBe(true);
    expect(state.calls.some((call) => call.path.includes('clear_tux_admin_pin_attempts'))).toBe(
      true,
    );
  });
});

function changePinRequest(body: Record<string, unknown>, csrf = csrfToken): AdminRequest {
  const base = request('');
  return {
    ...base,
    body,
    headers: { ...base.headers, 'x-tux-admin-csrf': csrf },
  } as unknown as AdminRequest;
}
describe('owner PIN rotation HTTP boundary', () => {
  const newPin = '57390218'; // synthetic test-only credential
  it('uses the trusted owner identity and current PIN, sends only derived secrets and clears the session', async () => {
    const state: FetchState = { rateAllowed: true, calls: [] };
    installSupabaseFake(state);
    const capture = responseCapture();
    await handleAdminSession(changePinRequest({ currentPin: '482731', newPin }), capture.response);
    expect(capture.status()).toBe(200);
    expect(capture.body()).toEqual({ ok: true, reauthenticationRequired: true });
    expect(capture.header('set-cookie')).toContain('Max-Age=0');
    expect(state.pinChangePayload).toMatchObject({
      p_actor_employee_id: 'employee-1',
      p_session_id: 'session-1',
      p_expected_credential_version: 1,
      p_expected_pin_hash: pinHash,
      p_pin_lookup_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(await verifyPin(newPin, String(state.pinChangePayload?.['p_pin_hash']))).toBe(true);
    expect(JSON.stringify(state.pinChangePayload)).not.toContain(`"${newPin}"`);
    expect(JSON.stringify(state.pinChangePayload)).not.toContain('"482731"');
  });
  for (const [name, body, csrf, role, expectedStatus] of [
    ['wrong current PIN', { currentPin: '482732', newPin }, csrfToken, 'OWNER', 401],
    ['bad CSRF', { currentPin: '482731', newPin }, 'bad', 'OWNER', 403],
    ['non-owner', { currentPin: '482731', newPin }, csrfToken, 'STAFF', 401],
    [
      'foreign owner identifier',
      { currentPin: '482731', newPin, employeeId: 'foreign' },
      csrfToken,
      'OWNER',
      400,
    ],
    ['unchanged PIN', { currentPin: '482731', newPin: '482731' }, csrfToken, 'OWNER', 400],
  ] as const) {
    it(`rejects ${name} without entering the credential mutation`, async () => {
      const state: FetchState = { rateAllowed: true, calls: [], role };
      installSupabaseFake(state);
      const capture = responseCapture();
      await handleAdminSession(changePinRequest(body, csrf), capture.response);
      expect(capture.status()).toBe(expectedStatus);
      expect(state.pinChangePayload).toBeUndefined();
    });
  }
  it('rate limits before verification', async () => {
    const state: FetchState = { rateAllowed: false, retryAfterSeconds: 90, calls: [] };
    installSupabaseFake(state);
    const capture = responseCapture();
    await handleAdminSession(changePinRequest({ currentPin: '482731', newPin }), capture.response);
    expect(capture.status()).toBe(429);
    expect(capture.header('retry-after')).toBe('90');
    expect(state.pinChangePayload).toBeUndefined();
  });
  it('propagates stale generation without reporting success or clearing the session', async () => {
    const state: FetchState = {
      rateAllowed: true,
      calls: [],
      pinChangeFailure: 'stale_credential',
    };
    installSupabaseFake(state);
    const capture = responseCapture();
    await handleAdminSession(changePinRequest({ currentPin: '482731', newPin }), capture.response);
    expect(capture.status()).toBe(409);
    expect(capture.body()).toEqual({ error: 'stale_credential' });
    expect(capture.header('set-cookie')).toBeUndefined();
  });
});
