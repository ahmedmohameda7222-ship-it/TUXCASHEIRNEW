import { randomUUID, pbkdf2Sync, createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  createManagedStageHandlers,
  managedOperationsStageEnabled,
} from './managedOperationsGateway';
it('requires explicit stage flag and hard disables production', () => {
  expect(managedOperationsStageEnabled({})).toBe(false);
  expect(
    managedOperationsStageEnabled({ TUX_MANAGED_OPERATIONS_STAGE: '1', VERCEL_ENV: 'production' }),
  ).toBe(false);
  expect(
    managedOperationsStageEnabled({ TUX_MANAGED_OPERATIONS_STAGE: '1', NODE_ENV: 'production' }),
  ).toBe(false);
  expect(
    managedOperationsStageEnabled({
      TUX_MANAGED_OPERATIONS_STAGE: '1',
      VERCEL_ENV: 'preview',
      NODE_ENV: 'production',
    }),
  ).toBe(true);
});
it('verified Auth user and device scope reach only allowlisted service RPCs; no raw PIN hash leaks', async () => {
  const authUserId = randomUUID(),
    deviceId = randomUUID(),
    dayId = randomUUID(),
    presenceId = randomUUID(),
    workerId = randomUUID(),
    workerSessionId = randomUUID(),
    orderId = randomUUID(),
    sealId = randomUUID(),
    proof = 'a'.repeat(64),
    salt = 'bc'.repeat(16);
  const pinHash =
    'pbkdf2-sha256$100000$' +
    salt +
    '$' +
    pbkdf2Sync('1234', Buffer.from(salt, 'hex'), 100000, 32, 'sha256').toString('hex');
  const serviceKey = 'fixture-only-service',
    pub = 'fixture-only-publishable';
  const calls: Record<string, unknown>[] = [];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const path = String(url),
      headers = new Headers(init?.headers);
    if (path.endsWith('/auth/v1/user')) {
      expect(headers.get('apikey')).toBe(pub);
      return headers.get('authorization') === 'Bearer valid'
        ? Response.json({ id: authUserId })
        : Response.json({}, { status: 401 });
    }
    expect(headers.get('apikey')).toBe(serviceKey);
    expect(headers.get('authorization')).toBe('Bearer ' + serviceKey);
    expect(path).toMatch(/\/rest\/v1\/rpc\/tux_ops_managed_(secondary|primary)_gateway_v1$/);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push(body);
    expect(body['p_auth']).toBe(authUserId);
    expect(body['p_device']).toBe(deviceId);
    switch (body['p_action']) {
      case 'PIN_CANDIDATES':
        return Response.json([{ workerId, pinHash }]);
      case 'LOGIN':
        expect(body['p_input']).toMatchObject({
          workerId,
          credentialDigest: createHash('sha256').update(pinHash).digest('hex'),
          proofDigest: createHash('sha256').update(proof).digest('hex'),
        });
        return Response.json({ presenceId, workerSessionId, expiresAt: '2026-12-28T15:00:00Z' });
      case 'CLOSE_STATUS':
        return Response.json({ state: 'CLOSE_PREPARING' });
      case 'DISCOVER':
        return Response.json({ businessDayId: dayId, writerRole: 'SECONDARY' });
      case 'SUBMIT_READY':
        return Response.json({ state: 'QUEUED' });
      default:
        return Response.json(null);
    }
  });
  const handlers = createManagedStageHandlers(
    { projectUrl: 'https://fixture.supabase.co', publishableKey: pub },
    serviceKey,
    fetcher,
  );
  const request = (body: unknown, token = 'valid') =>
    new Request('https://fixture', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'x-tux-device-id': deviceId },
      body: JSON.stringify(body),
    });
  const base = { dayId, presenceId, proof };
  expect(
    (
      await handlers.secondaryHandler(
        request({ ...base, action: 'LOGIN_READY', pin: '1234' }, 'invalid'),
      )
    ).status,
  ).toBe(401);
  expect(calls).toHaveLength(0);
  const login = await handlers.secondaryHandler(
    request({ ...base, action: 'LOGIN_READY', pin: '1234' }),
  );
  expect(login.status).toBe(200);
  expect(await login.json()).toEqual({
    presenceId,
    workerSessionId,
    expiresAt: '2026-12-28T15:00:00Z',
  });
  expect(
    (
      await handlers.secondaryHandler(
        request({
          ...base,
          action: 'SUBMIT_READY',
          commandId: randomUUID(),
          orderId,
          revision: 0,
          workerId,
        }),
      )
    ).status,
  ).toBe(400);
  expect(calls).toHaveLength(2);
  expect(
    (await handlers.primaryHandler(request({ action: 'PRIMARY_CLOSE_STATUS', dayId, epoch: 1 })))
      .status,
  ).toBe(200);
  expect(calls.at(-1)).toMatchObject({ p_action: 'CLOSE_STATUS', p_input: { dayId, epoch: 1 } });
  expect(await handlers.discover('valid', deviceId)).toMatchObject({ businessDayId: dayId });
  expect(
    (await handlers.secondaryHandler(request({ ...base, action: 'CLOSE_STATUS', sealId }))).status,
  ).toBe(200);
  expect(calls.at(-1)).toMatchObject({
    p_action: 'CLOSE_STATUS',
    p_input: {
      dayId,
      presenceId,
      sealId,
      proofDigest: createHash('sha256').update(proof).digest('hex'),
    },
  });
});

it('actual rewritten browser route uses only HttpOnly session cookie, rejects missing origin, and stays disabled on production', async () => {
  const { default: syncHandler } = await import('../api/operations-sync.js');
  const shopId = randomUUID(),
    deviceId = randomUUID(),
    authUserId = randomUUID(),
    dayId = randomUUID();
  const jwt =
    'eyJhbGciOiJub25lIn0.' +
    Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString(
      'base64url',
    ) +
    '.fixture';
  const headers = {
    host: 'staging.tux.test',
    origin: 'https://staging.tux.test',
    cookie: [
      'tux_ops_access=' + encodeURIComponent(jwt),
      'tux_ops_refresh=fixture',
      'tux_ops_shop=' + shopId,
      'tux_ops_device=' + deviceId,
    ].join('; '),
  };
  const responseCapture = () => {
    let raw = '';
    const response = {
      statusCode: 200,
      setHeader() {
        return this;
      },
      end(v: unknown) {
        raw = String(v);
        return this;
      },
    } as unknown as import('./supabaseGateway').GatewayResponse;
    return { response, body: () => JSON.parse(raw) };
  };
  const req = (h: Record<string, string>) =>
    ({
      method: 'POST',
      url: '/api/operations-sync?route=managed-secondary',
      headers: h,
      body: { action: 'DISCOVER_MANAGED_DAY' },
    }) as unknown as import('./supabaseGateway').GatewayRequest;
  vi.stubEnv('TUX_MANAGED_OPERATIONS_STAGE', '1');
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('TUX_SUPABASE_URL', 'https://fixture.supabase.co');
  vi.stubEnv('TUX_SUPABASE_PUBLISHABLE_KEY', 'publishable');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture-service');
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const path = String(url),
      h = new Headers(init?.headers);
    if (path.endsWith('/auth/v1/user')) {
      expect(h.get('authorization')).toBe('Bearer ' + jwt);
      return Response.json({ id: authUserId });
    }
    expect(h.get('authorization')).toBe('Bearer fixture-service');
    expect(JSON.parse(String(init?.body))).toEqual({
      p_auth: authUserId,
      p_device: deviceId,
      p_action: 'DISCOVER',
      p_input: {},
    });
    return Response.json({ businessDayId: dayId, writerRole: 'SECONDARY' });
  });
  vi.stubGlobal('fetch', fetcher);
  try {
    let res = responseCapture();
    await syncHandler(req(headers), res.response);
    expect(res.response.statusCode).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
    vi.stubEnv('VERCEL_ENV', 'preview');
    res = responseCapture();
    await syncHandler(req({ host: headers.host, cookie: headers.cookie }), res.response);
    expect(res.response.statusCode).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
    res = responseCapture();
    await syncHandler(req(headers), res.response);
    expect(res.response.statusCode).toBe(200);
    expect(res.body()).toMatchObject({ businessDayId: dayId });
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

it('reads closed day only through separate authenticated primary service RPC', async () => {
  const authUserId = randomUUID(),
    deviceId = randomUUID(),
    dayId = randomUUID(),
    calls: unknown[] = [];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith('/auth/v1/user'))
      return new Headers(init?.headers).get('authorization') === 'Bearer valid'
        ? Response.json({ id: authUserId })
        : Response.json({}, { status: 401 });
    expect(String(url)).toMatch(/tux_ops_managed_primary_close_readback_v1$/);
    calls.push(JSON.parse(String(init?.body)));
    return Response.json(null);
  });
  const h = createManagedStageHandlers(
    { projectUrl: 'https://fixture.supabase.co', publishableKey: 'fixture' },
    'service',
    fetcher,
  );
  expect(await h.readFinalClose('invalid', deviceId, dayId, 1)).toEqual({ authorized: false });
  expect(calls).toHaveLength(0);
  expect(await h.readFinalClose('valid', deviceId, dayId, 1)).toEqual({
    authorized: true,
    outcome: null,
  });
  expect(calls).toEqual([{ p_auth: authUserId, p_device: deviceId, p_day: dayId, p_epoch: 1 }]);
});
