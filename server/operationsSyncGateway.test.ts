import type { IncomingHttpHeaders } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  proxyAuthenticatedFunction,
  type GatewayRequest,
  type GatewayResponse,
} from './supabaseGateway';

const SHOP_ID = '10000000-0000-4000-8000-000000000001';
const DEVICE_ID = '30000000-0000-4000-8000-000000000001';

function jwt(exp: number): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ exp })}.signature`;
}

function request(body: Readonly<Record<string, unknown>>): GatewayRequest {
  const accessToken = jwt(Math.floor(Date.now() / 1_000) + 3_600);
  const headers: IncomingHttpHeaders = {
    host: 'tux.test',
    origin: 'https://tux.test',
    cookie: [
      `tux_ops_access=${encodeURIComponent(accessToken)}`,
      'tux_ops_refresh=refresh-token',
      `tux_ops_shop=${SHOP_ID}`,
      `tux_ops_device=${DEVICE_ID}`,
    ].join('; '),
  };
  return { method: 'POST', url: '/api/operations-sync', headers, body } as GatewayRequest;
}

function responseCapture() {
  let body = '';
  const response = {
    statusCode: 200,
    setHeader() {
      return this;
    },
    end(value?: unknown) {
      body = value === undefined ? '' : String(value);
      return this;
    },
  } as unknown as GatewayResponse;
  return {
    response,
    status: () => response.statusCode,
    json: () => JSON.parse(body) as Record<string, unknown>,
  };
}

beforeEach(() => {
  process.env['TUX_SUPABASE_URL'] = 'https://project.supabase.co';
  process.env['TUX_SUPABASE_PUBLISHABLE_KEY'] = 'publishable-key';
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env['TUX_SUPABASE_URL'];
  delete process.env['TUX_SUPABASE_PUBLISHABLE_KEY'];
});

describe('operations sync gateway', () => {
  it('proxies the atomic worker-session exit command as authenticated same-origin POST', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ decision: 'SIGNED_OUT', remainingOpenSessionCount: 1 }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetcher);
    const payload = {
      action: 'PREPARE_EXIT',
      businessDayId: '70000000-0000-4000-8000-000000000001',
      workerSessionId: '80000000-0000-4000-8000-000000000001',
    };
    const captured = responseCapture();

    await proxyAuthenticatedFunction(
      { ...request(payload), url: '/api/operations-session-exit' } as GatewayRequest,
      captured.response,
      'operations-session-exit',
    );

    expect(captured.status()).toBe(200);
    expect(captured.json()).toEqual({ decision: 'SIGNED_OUT', remainingOpenSessionCount: 1 });
    const [url, init] = fetcher.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe('https://project.supabase.co/functions/v1/operations-session-exit');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual(payload);
  });

  it('proxies authenticated read-only canonical day lookup without posting an event', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ shopId: SHOP_ID, openDayId: null }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetcher);
    const req = { ...request({}), method: 'GET' } as GatewayRequest;
    const output = responseCapture();
    await proxyAuthenticatedFunction(req, output.response, 'operations-sync');
    expect(output.status()).toBe(200);
    expect(output.json()).toEqual({ shopId: SHOP_ID, openDayId: null });
    const [url, init] = fetcher.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe('https://project.supabase.co/functions/v1/operations-sync');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(init.headers).toMatchObject({ 'x-tux-device-id': DEVICE_ID });
  });

  it('forwards the read-only revision probe via existing enrolled device gateway', async () => {
    const data = { shopId: SHOP_ID, scopes: { orders: '9007199254740993', staff: '0' } };
    const fetcher = vi.fn().mockResolvedValue(Response.json(data));
    vi.stubGlobal('fetch', fetcher);
    const captured = responseCapture();
    const req = {
      ...request({}),
      method: 'GET',
      url: '/api/operations-sync?revisions=1',
    } as GatewayRequest;
    await proxyAuthenticatedFunction(req, captured.response, 'operations-sync');
    expect(captured.status()).toBe(200);
    expect(captured.json()).toEqual(data);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe(
      'https://project.supabase.co/functions/v1/operations-sync?revisions=1',
    );
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(init.headers).toMatchObject({
      apikey: 'publishable-key',
      authorization: expect.stringMatching(/^Bearer /),
      'x-tux-device-id': DEVICE_ID,
    });
    const unauth = responseCapture();
    await proxyAuthenticatedFunction(
      { ...req, headers: {} } as GatewayRequest,
      unauth.response,
      'operations-sync',
    );
    expect(unauth.status()).toBe(401);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('forwards a local Business Day ID to the authenticated GET authority only', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ shopId: SHOP_ID, openDayId: null, localDayStatus: 'CLOSED' }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetcher);
    const localId = '70000000-0000-4000-8000-000000000010';
    const req = {
      ...request({}),
      method: 'GET',
      url: '/api/operations-sync?localDayId=' + localId,
    } as GatewayRequest;
    const captured = responseCapture();
    await proxyAuthenticatedFunction(req, captured.response, 'operations-sync');

    expect(captured.status()).toBe(200);
    expect(captured.json()['localDayStatus']).toBe('CLOSED');
    const [url, init] = fetcher.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe(
      'https://project.supabase.co/functions/v1/operations-sync?localDayId=' + localId,
    );
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
  });

  it('forwards the durable envelope with device authentication and preserves a verified receipt', async () => {
    const envelope = {
      eventId: '20000000-0000-4000-8000-000000000001',
      shopId: SHOP_ID,
      idempotencyKey: 'ORDER_PLACED:test-order',
      eventType: 'ORDER_PLACED',
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'APPLIED' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const captured = responseCapture();
    await proxyAuthenticatedFunction(request(envelope), captured.response, 'operations-sync');

    expect(captured.status()).toBe(200);
    expect(captured.json()).toEqual({ status: 'APPLIED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe('https://project.supabase.co/functions/v1/operations-sync');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      apikey: 'publishable-key',
      authorization: expect.stringMatching(/^Bearer /),
      'x-tux-device-id': DEVICE_ID,
    });
    expect(JSON.parse(String(init.body))).toEqual(envelope);
  });
  it('routes purchase workspace GET using the authenticated existing inventory function slot', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ purchases: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetcher);
    const captured = responseCapture();
    const handler = (await import('../api/operations-inventory')).default;
    const url =
      '/api/operations-inventory?route=purchases&shopId=' +
      SHOP_ID +
      '&sessionId=session&workerId=worker';
    await handler({ ...request({}), method: 'GET', url } as GatewayRequest, captured.response);
    expect(captured.status()).toBe(200);
    const [target, init] = fetcher.mock.calls[0] as [URL, RequestInit];
    expect(target.pathname).toBe('/functions/v1/operations-purchases');
    expect(target.searchParams.get('shopId')).toBe(SHOP_ID);
    expect(target.searchParams.get('sessionId')).toBe('session');
    expect(init.method).toBe('GET');
    expect(init.headers).toMatchObject({ 'x-tux-device-id': DEVICE_ID });
  });

  it('posts the purchase command through the same authenticated proxy and keeps the response', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ ok: true, purchaseId: 'purchase' }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetcher);
    const captured = responseCapture();
    const handler = (await import('../api/operations-inventory')).default;
    const payload = { type: 'purchase.create', shopId: SHOP_ID, commandId: 'purchase-command' };
    await handler(
      { ...request(payload), url: '/api/operations-inventory?route=purchases' } as GatewayRequest,
      captured.response,
    );
    expect(captured.json()).toEqual({ ok: true, purchaseId: 'purchase' });
    const [target, init] = fetcher.mock.calls[0] as [URL, RequestInit];
    expect(target.pathname).toBe('/functions/v1/operations-purchases');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual(payload);
  });

  it('refuses cross-origin purchase submission before any upstream call', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const captured = responseCapture();
    const handler = (await import('../api/operations-inventory')).default;
    const req = request({ type: 'purchase.create' });
    await handler(
      {
        ...req,
        url: '/api/operations-inventory?route=purchases',
        headers: { ...req.headers, origin: 'https://other.invalid' },
      } as GatewayRequest,
      captured.response,
    );
    expect(captured.status()).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
