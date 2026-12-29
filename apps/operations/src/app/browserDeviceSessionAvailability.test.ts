import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VercelBrowserRemoteGateway } from './browserRemote';

beforeEach(() => {
  vi.stubGlobal('window', {
    location: { hostname: 'operations.example', origin: 'https://operations.example' },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('browser device-session recovery', () => {
  it.each([401, 404])('treats HTTP %s as definitively missing', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })));
    await expect(new VercelBrowserRemoteGateway().currentSession()).resolves.toBeNull();
  });
  it('does not confuse HTTP 503 with a revoked session', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
    await expect(new VercelBrowserRemoteGateway().currentSession()).rejects.toThrow(
      'temporarily unavailable',
    );
  });
  it('does not confuse a network outage with a revoked session', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await expect(new VercelBrowserRemoteGateway().currentSession()).rejects.toThrow(
      'while offline',
    );
  });
});

describe('device-session concurrent verification', () => {
  const DEVICE_A = '10000000-0000-4000-8000-000000000001';
  const DEVICE_B = '10000000-0000-4000-8000-000000000002';
  const SHOP_A = '20000000-0000-4000-8000-000000000001';
  const SHOP_B = '20000000-0000-4000-8000-000000000002';
  const KEY = 'tux.operations.device-id.v2';
  const scope = 'shop-a/day-a/worker-a/session-a';
  const sessionResponse = (shopId: string, deviceId: string) =>
    new Response(JSON.stringify({ shopId, deviceId }), { status: 200 });

  function setup() {
    const stored = new Map([[KEY, DEVICE_A]]);
    vi.stubGlobal('window', {
      location: { hostname: 'operations.example', origin: 'https://operations.example' },
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
      },
    });
    const responses: Array<(value: Response) => void> = [];
    const fetch = vi.fn(() => new Promise<Response>((resolve) => responses.push(resolve)));
    vi.stubGlobal('fetch', fetch);
    return { stored, responses, fetch, gateway: new VercelBrowserRemoteGateway() };
  }

  it('coalesces only overlapping reads for the same verified local scope, never completed results', async () => {
    const { gateway, fetch, responses } = setup();
    const a = gateway.currentSession(scope);
    const b = gateway.currentSession(scope);
    expect(fetch).toHaveBeenCalledTimes(1);
    responses[0]!(sessionResponse(SHOP_A, DEVICE_A));
    await expect(Promise.all([a, b])).resolves.toEqual([
      { shopId: SHOP_A, deviceId: DEVICE_A },
      { shopId: SHOP_A, deviceId: DEVICE_A },
    ]);
    const after = gateway.currentSession(scope);
    expect(fetch).toHaveBeenCalledTimes(2);
    responses[1]!(new Response(null, { status: 404 }));
    await expect(after).resolves.toBeNull();
  });

  it('never shares across worker/session or device scopes', async () => {
    const { gateway, fetch, responses, stored } = setup();
    const a = gateway.currentSession(scope);
    const b = gateway.currentSession('shop-b/day-b/worker-b/session-b');
    stored.set(KEY, DEVICE_B);
    const c = gateway.currentSession(scope);
    expect(fetch).toHaveBeenCalledTimes(3);
    responses[0]!(sessionResponse(SHOP_A, DEVICE_A));
    responses[1]!(sessionResponse(SHOP_A, DEVICE_A));
    responses[2]!(sessionResponse(SHOP_B, DEVICE_B));
    await Promise.allSettled([a, b]);
    await expect(c).resolves.toEqual({ shopId: SHOP_B, deviceId: DEVICE_B });
    expect(stored.get(KEY)).toBe(DEVICE_B);
  });

  it('counts an intervening authentication transition separately from an old self-fence', () => {
    const { gateway } = setup();
    const oldGeneration = gateway.deviceVerificationGeneration;
    const finishSelfFence = gateway.beginDeviceSessionTransition();
    const finishNewWorker = gateway.beginDeviceSessionTransition();
    finishNewWorker();
    finishSelfFence();
    expect(gateway.deviceVerificationGeneration).toBe(oldGeneration + 4);
    expect(gateway.deviceVerificationGeneration).not.toBe(oldGeneration + 2);
  });

  it('never shares reads while login/logout/close is changing authority; stale offline transport cannot pass the generation fence', async () => {
    const { gateway, fetch, responses } = setup();
    const finish = gateway.beginDeviceSessionTransition();
    const a = gateway.currentSession(scope);
    const b = gateway.currentSession(scope);
    expect(fetch).toHaveBeenCalledTimes(2);
    finish();
    const c = gateway.currentSession(scope);
    expect(fetch).toHaveBeenCalledTimes(3);
    responses[0]!(new Response(null, { status: 503 }));
    responses[1]!(new Response(null, { status: 404 }));
    await expect(a).rejects.toThrow('Device session scope changed');
    await expect(b).rejects.toThrow('Device session scope changed');
    responses[2]!(sessionResponse(SHOP_A, DEVICE_A));
    await expect(c).resolves.toEqual({ shopId: SHOP_A, deviceId: DEVICE_A });
  });

  it('does not share when the device is unknown or a call has no confirmed local scope', async () => {
    const { gateway, fetch, responses, stored } = setup();
    stored.delete(KEY);
    const a = gateway.currentSession(scope);
    const b = gateway.currentSession(scope);
    const c = gateway.currentSession();
    const d = gateway.currentSession();
    expect(fetch).toHaveBeenCalledTimes(4);
    for (const resolve of responses) resolve(new Response(null, { status: 404 }));
    await expect(Promise.all([a, b, c, d])).resolves.toEqual([null, null, null, null]);
  });

  it('shares transient offline failure but removes it immediately so reconnect checks fresh authority', async () => {
    const { gateway, fetch, responses } = setup();
    const a = gateway.currentSession(scope);
    const b = gateway.currentSession(scope);
    expect(fetch).toHaveBeenCalledTimes(1);
    responses[0]!(new Response(null, { status: 503 }));
    await expect(a).rejects.toThrow('temporarily unavailable');
    await expect(b).rejects.toThrow('temporarily unavailable');
    const c = gateway.currentSession(scope);
    expect(fetch).toHaveBeenCalledTimes(2);
    responses[1]!(sessionResponse(SHOP_A, DEVICE_A));
    await expect(c).resolves.toEqual({ shopId: SHOP_A, deviceId: DEVICE_A });
  });

  it('invalidates an in-flight scope on auth transition; old verification cannot seed a new one', async () => {
    const { gateway, fetch, responses, stored } = setup();
    const old = gateway.currentSession(scope);
    gateway.invalidateDeviceSessionVerification();
    const fresh = gateway.currentSession(scope);
    expect(fetch).toHaveBeenCalledTimes(2);
    responses[1]!(sessionResponse(SHOP_B, DEVICE_B));
    await expect(fresh).resolves.toEqual({ shopId: SHOP_B, deviceId: DEVICE_B });
    responses[0]!(sessionResponse(SHOP_A, DEVICE_A));
    await expect(old).rejects.toThrow('Device session scope changed');
    expect(stored.get(KEY)).toBe(DEVICE_B);
  });
});
