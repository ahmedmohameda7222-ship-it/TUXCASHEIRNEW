import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  handleAdminReauth,
  handleAdminSession,
  type AdminRequest,
  type AdminResponse,
} from './adminAuthGateway';
import { hashPin, verifyPin } from './pin';
import { handleStaffRequest } from './staff/staffApi';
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
  shopId?: string;
  targetRole?: string;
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

      if (
        url.pathname.endsWith('/rest/v1/rpc/load_tux_admin_session_context_v1') &&
        method === 'POST'
      ) {
        return Response.json({
          session: {
            id: 'session-1',
            business_id: 'business-1',
            employee_id: 'employee-1',
            csrf_token_hash: sha256Hex(csrfToken),
            expires_at: '2099-01-01T00:00:00.000Z',
            revoked_at: null,
            reauthenticated_at: null,
            credential_version: 1,
          },
          employee: {
            id: 'employee-1',
            business_id: 'business-1',
            display_name: 'Owner',
            role: state.role ?? 'OWNER',
            pin_hash: pinHash,
            credential_version: 1,
            active: true,
          },
          scope: [
            {
              shop_id: state.shopId ?? 'shop-1',
              name: 'Fixture',
              active: true,
              lifecycle_state: 'ACTIVE',
              temporary_closed: false,
            },
          ],
        });
      }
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
        if (url.searchParams.has('pin_lookup_hash')) return Response.json([]);
        if (url.searchParams.get('select') === 'id,business_id,active,role,credential_version') {
          return Response.json([
            {
              id: url.searchParams.get('id')?.slice(3),
              business_id: 'business-1',
              active: true,
              role: state.targetRole ?? 'STAFF',
              credential_version: 1,
            },
          ]);
        }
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
        return Response.json([{ shop_id: state.shopId ?? 'shop-1' }]);
      }
      if (url.pathname.endsWith('/rest/v1/employee_shop_assignments'))
        return Response.json([{ shop_id: state.shopId }]);
      if (url.pathname.endsWith('/rest/v1/workers')) return Response.json([]);
      if (url.pathname.endsWith('/rest/v1/rpc/get_employee_worker_state_fingerprint_v1'))
        return Response.json({ ok: true, fingerprint: 'a'.repeat(64) });
      if (url.pathname.endsWith('/rest/v1/rpc/stage_employee_pin_change_v1'))
        return Response.json({ ok: true, commandRef: 'test-ref', expectedCredentialVersion: 1 });
      if (url.pathname.endsWith('/rest/v1/rpc/apply_employee_pin_change_v1'))
        return Response.json({ ok: true, credentialVersion: 2 });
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
      if (url.pathname.endsWith('/rest/v1/rpc/create_owner_profile_v1')) {
        return Response.json({ ok: true, employeeId: 'owner-created' });
      }
      if (
        url.pathname.endsWith('/rest/v1/rpc/remove_owner_profile_v1') ||
        url.pathname.endsWith('/rest/v1/rpc/record_staff_payment_v1')
      ) {
        return Response.json({ ok: true });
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
  it('uses the trusted owner session without repeating the login PIN, sends only derived secrets and clears the session', async () => {
    const state: FetchState = { rateAllowed: true, calls: [] };
    installSupabaseFake(state);
    const capture = responseCapture();
    await handleAdminSession(changePinRequest({ newPin }), capture.response);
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
    ['unexpected current PIN', { currentPin: '482732', newPin }, csrfToken, 'OWNER', 400],
    ['bad CSRF', { newPin }, 'bad', 'OWNER', 403],
    ['non-owner', { newPin }, csrfToken, 'STAFF', 401],
    ['foreign owner identifier', { newPin, employeeId: 'foreign' }, csrfToken, 'OWNER', 400],
    ['invalid new PIN', { newPin: 'a123' }, csrfToken, 'OWNER', 400],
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
    await handleAdminSession(changePinRequest({ newPin }), capture.response);
    expect(capture.status()).toBe(429);
    expect(capture.header('retry-after')).toBe('90');
    expect(state.pinChangePayload).toBeUndefined();
  });
  for (const [code, status] of [
    ['pin_already_in_use', 409],
    ['pin_unchanged', 400],
  ] as const) {
    it(`returns ${code} without clearing the current session`, async () => {
      const state: FetchState = { rateAllowed: true, calls: [], pinChangeFailure: code };
      installSupabaseFake(state);
      const capture = responseCapture();
      await handleAdminSession(changePinRequest({ newPin }), capture.response);
      expect(capture.status()).toBe(status);
      expect(capture.body()).toEqual({ error: code });
      expect(capture.header('set-cookie')).toBeUndefined();
    });
  }
  it('propagates stale generation without reporting success or clearing the session', async () => {
    const state: FetchState = {
      rateAllowed: true,
      calls: [],
      pinChangeFailure: 'stale_credential',
    };
    installSupabaseFake(state);
    const capture = responseCapture();
    await handleAdminSession(changePinRequest({ newPin }), capture.response);
    expect(capture.status()).toBe(409);
    expect(capture.body()).toEqual({ error: 'stale_credential' });
    expect(capture.header('set-cookie')).toBeUndefined();
  });
});

// The production Staff BFF must rely on the same live owner session, not a second PIN dialog.
describe('Staff owner session-only command boundary', () => {
  const shopId = '22222222-2222-4222-8222-222222222222';
  const command = {
    type: 'owner.create',
    shopId,
    displayName: 'Test Owner',
    newPin: '48273901',
    commandId: '33333333-3333-4333-8333-333333333333',
  };
  it('creates an owner using a valid session with no reauthentication timestamp', async () => {
    const state: FetchState = { rateAllowed: true, calls: [], shopId };
    installSupabaseFake(state);
    const capture = responseCapture();
    await handleStaffRequest(changePinRequest(command), capture.response);
    expect(capture.status()).toBe(200);
    expect(state.calls.some((c) => c.path.endsWith('/rest/v1/rpc/create_owner_profile_v1'))).toBe(
      true,
    );
  });
  const employeeId = '55555555-5555-4555-8555-555555555555';
  it('resets employee PIN without reentering owner login PIN', async () => {
    const state: FetchState = { rateAllowed: true, calls: [], shopId };
    installSupabaseFake(state);
    const capture = responseCapture();
    await handleStaffRequest(
      changePinRequest({
        type: 'employee.pin',
        employeeId,
        shopId,
        newPin: '48273901',
        commandId: command.commandId,
      }),
      capture.response,
    );
    expect(capture.status()).toBe(200);
    expect(capture.body()).toMatchObject({ ok: true, credentialVersion: 2 });
    expect(
      state.calls.some((c) => c.path.endsWith('/rest/v1/rpc/apply_employee_pin_change_v1')),
    ).toBe(true);
  });
  it('still rejects peer owner PIN reset before staging', async () => {
    const state: FetchState = { rateAllowed: true, calls: [], shopId, targetRole: 'OWNER' };
    installSupabaseFake(state);
    const capture = responseCapture();
    await handleStaffRequest(
      changePinRequest({
        type: 'employee.pin',
        employeeId,
        shopId,
        newPin: '48273901',
        commandId: command.commandId,
      }),
      capture.response,
    );
    expect(capture.status()).toBe(403);
    expect(capture.body()).toEqual({ ok: false, code: 'owner_pin_change_forbidden' });
    expect(
      state.calls.some((c) => c.path.endsWith('/rest/v1/rpc/stage_employee_pin_change_v1')),
    ).toBe(false);
  });
  for (const [body, rpc] of [
    [
      {
        type: 'owner.remove',
        shopId,
        employeeId,
        expectedVersion: 1,
        commandId: command.commandId,
      },
      'remove_owner_profile_v1',
    ],
    [
      {
        type: 'payment.record',
        shopId,
        employeeId,
        payPeriodStart: '2026-12-01',
        payPeriodEnd: '2026-12-31',
        expectedAmountMinor: 150000,
        paidAmountMinor: 150000,
        financeAccountId: '66666666-6666-4666-8666-666666666666',
        paymentDate: '2026-12-26',
        note: null,
        reference: null,
        commandId: command.commandId,
      },
      'record_staff_payment_v1',
    ],
  ] as const) {
    it(`allows ${body.type} without reentering login PIN`, async () => {
      const state: FetchState = { rateAllowed: true, calls: [], shopId };
      installSupabaseFake(state);
      const capture = responseCapture();
      await handleStaffRequest(changePinRequest({ ...body }), capture.response);
      expect(capture.status()).toBe(200);
      expect(state.calls.some((c) => c.path.endsWith('/rest/v1/rpc/' + rpc))).toBe(true);
    });
  }
  for (const [name, csrf, role, expectedStatus] of [
    ['CSRF', 'bad', 'OWNER', 403],
    ['non-owner', csrfToken, 'STAFF', 401],
  ] as const) {
    it(`rejects invalid ${name} without entering command`, async () => {
      const state: FetchState = { rateAllowed: true, calls: [], shopId, role };
      installSupabaseFake(state);
      const capture = responseCapture();
      await handleStaffRequest(changePinRequest(command, csrf), capture.response);
      expect(capture.status()).toBe(expectedStatus);
      expect(state.calls.some((c) => c.path.endsWith('/rest/v1/rpc/create_owner_profile_v1'))).toBe(
        false,
      );
    });
  }
});

describe('cheap authenticated revision probe', () => {
  const scopes = {
    configuration: '1',
    orders: '9007199254740993',
    inventory: '0',
    purchasing: '2',
    finance: '3',
    staff: '4',
    customers: '5',
    whatsapp: '0',
  };
  const makeRequest = (cookie = `tux_admin_session=${sessionToken}`): AdminRequest =>
    ({
      method: 'GET',
      url: '/api/admin/session?revisions=1&shopId=ignored',
      headers: { cookie },
    }) as unknown as AdminRequest;

  it('uses one scoped RPC, returns only explicit decimal-string scopes and no session fields', async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({ p_token_hash: sha256Hex(sessionToken) });
      return Response.json({
        shopId: '10000000-0000-4000-8000-000000000001',
        scopes: { ...scopes, extra: 'sensitive' },
        pin_hash: 'secret',
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const capture = responseCapture();
    await handleAdminSession(makeRequest(), capture.response);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('read_tux_admin_revision_probe_v1');
    expect(capture.status()).toBe(200);
    expect(capture.body()).toEqual({ shopId: '10000000-0000-4000-8000-000000000001', scopes });
    expect(capture.header('cache-control')).toBe('no-store');
  });
  it('rejects missing and revoked sessions, fails closed when payload malformed', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json(null))
      .mockResolvedValueOnce(
        Response.json({
          shopId: '10000000-0000-4000-8000-000000000001',
          scopes: { ...scopes, orders: 13 },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    let capture = responseCapture();
    await handleAdminSession(makeRequest(''), capture.response);
    expect(capture.status()).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
    capture = responseCapture();
    await handleAdminSession(makeRequest(), capture.response);
    expect(capture.status()).toBe(401);
    capture = responseCapture();
    await handleAdminSession(makeRequest(), capture.response);
    expect(capture.status()).toBe(503);
  });
  it('never sends a cross-origin GET or non-GET into the revision RPC', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const badOrigin = {
      ...makeRequest(),
      headers: { ...makeRequest().headers, origin: 'https://other.invalid', host: 'admin.invalid' },
    } as AdminRequest;
    let capture = responseCapture();
    await handleAdminSession(badOrigin, capture.response);
    expect(capture.status()).toBe(403);
    capture = responseCapture();
    await handleAdminSession(
      { ...makeRequest(), method: 'POST' } as AdminRequest,
      capture.response,
    );
    expect(capture.status()).toBe(405);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Admin Realtime lease', () => {
  afterEach(() => vi.unstubAllEnvs());
  const topic = 'tux:admin:hint:' + 'a'.repeat(64);
  const publicKey = 'sb_publishable_' + 'p'.repeat(36);
  const requestWithLease = () =>
    ({ ...request('1234'), url: '/api/admin/session?realtime=1', body: {} }) as AdminRequest;
  it('issues only a receive-only scoped capability through the current owner cookie/CSRF', async () => {
    vi.stubEnv('TUX_SUPABASE_PUBLISHABLE_KEY', publicKey);
    const upstream = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        p_token_hash: sha256Hex(sessionToken),
        p_csrf_hash: sha256Hex(csrfToken),
      });
      return Response.json({
        shopId: '10000000-0000-4000-8000-000000000001',
        topic,
        expiresIn: 120,
        privateField: 'no leak',
      });
    });
    vi.stubGlobal('fetch', upstream);
    const capture = responseCapture();
    await handleAdminSession(requestWithLease(), capture.response);
    expect(capture.status()).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(String(upstream.mock.calls[0]?.[0])).toContain('issue_tux_admin_realtime_capability_v1');
    expect(capture.body()).toMatchObject({ topic, expiresIn: 120, publishableKey: publicKey });
    expect(capture.body()).not.toHaveProperty('privateField');
    expect(capture.header('cache-control')).toBe('no-store');
    expect(JSON.stringify(capture.body())).not.toContain(sessionToken);
  });
  it('rejects cross-origin/GET/absent CSRF and does not expose a server role key', async () => {
    vi.stubEnv('TUX_SUPABASE_PUBLISHABLE_KEY', 'sb_secret_' + 'x'.repeat(36));
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    for (const [req, status] of [
      [{ ...requestWithLease(), method: 'GET' }, 405],
      [
        {
          ...requestWithLease(),
          headers: { ...requestWithLease().headers, origin: 'https://evil.invalid' },
        },
        403,
      ],
      [
        {
          ...requestWithLease(),
          headers: { ...requestWithLease().headers, 'x-tux-admin-csrf': '' },
        },
        403,
      ],
      [requestWithLease(), 503],
    ] as const) {
      const capture = responseCapture();
      await handleAdminSession(req as AdminRequest, capture.response);
      expect(capture.status()).toBe(status);
    }
    expect(upstream).not.toHaveBeenCalled();
  });
});
