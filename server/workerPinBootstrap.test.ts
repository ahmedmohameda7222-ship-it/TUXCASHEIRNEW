import type { IncomingHttpHeaders } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatewayRequest, GatewayResponse } from './supabaseGateway';
import { bootstrapDeviceWithWorkerPin } from './workerPinBootstrap';

const deviceA = '22222222-2222-4222-8222-222222222221';
const deviceB = '22222222-2222-4222-8222-222222222222';
const trustedClientAddress = '203.0.113.44';

function responseCapture(): GatewayResponse {
  return {
    statusCode: 200,
    setHeader() {
      return this;
    },
    end() {
      return this;
    },
  } as unknown as GatewayResponse;
}

function request(input: {
  readonly deviceId: string;
  readonly userAgent?: string;
  readonly deviceLabel?: string;
  readonly forwardedFor?: string;
  readonly realIp?: string;
  readonly trustedIp?: string;
}): GatewayRequest {
  const headers: IncomingHttpHeaders = {
    host: 'tux.test',
    origin: 'https://tux.test',
    'x-vercel-forwarded-for': input.trustedIp ?? trustedClientAddress,
    'x-forwarded-for': input.forwardedFor ?? trustedClientAddress,
    'x-real-ip': input.realIp ?? trustedClientAddress,
    'user-agent': input.userAgent ?? 'TUX browser',
  };
  return {
    method: 'POST',
    url: '/api/device-bootstrap',
    headers,
    body: {
      pin: '1234',
      deviceId: input.deviceId,
      deviceLabel: input.deviceLabel ?? 'TUX Operations Browser',
    },
  } as GatewayRequest;
}

function upstreamRateLimitKeys(fetchMock: ReturnType<typeof vi.fn>): string[] {
  return fetchMock.mock.calls.map((call) => {
    const init = call[1] as RequestInit;
    const body = JSON.parse(String(init.body)) as { rateLimitKey: string };
    return body.rateLimitKey;
  });
}

beforeEach(() => {
  process.env['TUX_SUPABASE_URL'] = 'https://project.supabase.co';
  process.env['TUX_SUPABASE_PUBLISHABLE_KEY'] = 'publishable-key';
  process.env['TUX_BOOTSTRAP_HMAC_SECRET'] = 'test-bootstrap-hmac-secret-with-more-than-32-bytes';
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env['TUX_SUPABASE_URL'];
  delete process.env['TUX_SUPABASE_PUBLISHABLE_KEY'];
  delete process.env['TUX_BOOTSTRAP_HMAC_SECRET'];
});

describe('worker PIN bootstrap rate-limit identity', () => {
  it('keeps one abuse bucket when a caller rotates its deviceId', async () => {
    const upstream = vi.fn().mockResolvedValue(new Response('', { status: 401 }));
    vi.stubGlobal('fetch', upstream);

    await bootstrapDeviceWithWorkerPin(request({ deviceId: deviceA }), responseCapture());
    await bootstrapDeviceWithWorkerPin(request({ deviceId: deviceB }), responseCapture());

    const keys = upstreamRateLimitKeys(upstream);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it('does not create fresh buckets from other caller-controlled identifiers', async () => {
    const upstream = vi.fn().mockResolvedValue(new Response('', { status: 401 }));
    vi.stubGlobal('fetch', upstream);

    await bootstrapDeviceWithWorkerPin(
      request({
        deviceId: deviceA,
        userAgent: 'Attacker-UA-A',
        deviceLabel: 'rotated-label-a',
        forwardedFor: '198.51.100.1',
        realIp: '198.51.100.2',
      }),
      responseCapture(),
    );
    await bootstrapDeviceWithWorkerPin(
      request({
        deviceId: deviceB,
        userAgent: 'Attacker-UA-B',
        deviceLabel: 'rotated-label-b',
        forwardedFor: '198.51.100.200',
        realIp: '198.51.100.201',
      }),
      responseCapture(),
    );

    const keys = upstreamRateLimitKeys(upstream);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it('shares one /64 worker bootstrap budget across IPv6 interface addresses', async () => {
    const upstream = vi.fn().mockResolvedValue(new Response('', { status: 401 }));
    vi.stubGlobal('fetch', upstream);
    for (const trustedIp of [
      '2001:db8:abcd:9876::1',
      '2001:0DB8:ABCD:9876:fff::2',
      '2001:db8:abcd:9877::1',
    ]) {
      await bootstrapDeviceWithWorkerPin(
        request({ deviceId: deviceA, trustedIp }),
        responseCapture(),
      );
    }
    const [first, second, other] = upstreamRateLimitKeys(upstream);
    expect(first).toBe(second);
    expect(first).not.toBe(other);
  });

  it('unifies mapped IPv4 and malformed trusted-address aliases', async () => {
    const upstream = vi.fn().mockResolvedValue(new Response('', { status: 401 }));
    vi.stubGlobal('fetch', upstream);
    for (const trustedIp of [
      '203.0.113.44',
      '::ffff:cb00:712c',
      '::ffff:203.0.113.44',
      'bad-ingress-1',
      'bad-ingress-2',
    ]) {
      await bootstrapDeviceWithWorkerPin(
        request({ deviceId: deviceA, trustedIp }),
        responseCapture(),
      );
    }
    const [v4, mapped, mappedText, malformed, malformedOther] = upstreamRateLimitKeys(upstream);
    expect(v4).toBe(mapped);
    expect(v4).toBe(mappedText);
    expect(malformed).toBe(malformedOther);
  });

  it('signs the normalized abuse identity and bootstrap payload for the Edge boundary', async () => {
    const upstream = vi.fn().mockResolvedValue(new Response('', { status: 401 }));
    vi.stubGlobal('fetch', upstream);

    await bootstrapDeviceWithWorkerPin(request({ deviceId: deviceA }), responseCapture());

    const init = upstream.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get('x-tux-bootstrap-timestamp')).toMatch(/^\d+$/);
    expect(headers.get('x-tux-bootstrap-nonce')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(headers.get('x-tux-bootstrap-signature')).toMatch(/^[0-9a-f]{64}$/);
  });
});
