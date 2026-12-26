import { afterEach, describe, expect, it, vi } from 'vitest';
import { VercelBrowserRemoteGateway } from './browserRemote';
import { readFileSync } from 'node:fs';
const gate = readFileSync(new URL('./BrowserBootstrapGate.tsx', import.meta.url), 'utf8');
afterEach(() => vi.unstubAllGlobals());
describe('PIN-only Operations login', () => {
  it('renders worker PIN without public branch directory or selected branch', () => {
    expect(gate).toContain('id="bootstrap-worker-pin"');
    expect(gate).not.toContain('bootstrap-branch');
    expect(gate).not.toContain('/api/operations-shops');
    expect(gate).toContain('client.submitPin(pin)');
  });
  it('migrates the Maadi device identity instead of an unrelated pre-existing browser identity', async () => {
    const maadi = '10000000-0000-4000-8000-000000000001';
    const old = '20000000-0000-4000-8000-000000000001';
    const stored = new Map([
      ['tux.operations.device-id', old],
      ['tux.operations.device-id.c5579c9a-b2f2-5aa2-b1ed-a3a9b2492b46', maadi],
    ]);
    vi.stubGlobal('window', {
      location: { hostname: 'ops.example', origin: 'https://ops.example' },
      localStorage: {
        getItem: (k: string) => stored.get(k) ?? null,
        setItem: (k: string, v: string) => stored.set(k, v),
      },
    });
    const fetch = vi.fn(async (_: string, init: RequestInit) => {
      expect(JSON.parse(String(init.body)).deviceId).toBe(maadi);
      return new Response(JSON.stringify({ error: 'invalid_pin' }), { status: 401 });
    });
    vi.stubGlobal('fetch', fetch);
    await expect(new VercelBrowserRemoteGateway().bootstrap('1234')).rejects.toThrow('Invalid PIN');
    expect(fetch).toHaveBeenCalledOnce();
    expect(stored.get('tux.operations.device-id')).toBe(maadi);
  });

  it('uses stable browser identity without selected shop in first-PIN request', async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('window', {
      location: { hostname: 'ops.example', origin: 'https://ops.example' },
      localStorage: {
        getItem: (k: string) => stored.get(k) ?? null,
        setItem: (k: string, v: string) => stored.set(k, v),
      },
    });
    const requests: Array<Record<string, string>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_: string, init: RequestInit) => {
        requests.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ error: 'invalid_pin' }), { status: 401 });
      }),
    );
    const gateway = new VercelBrowserRemoteGateway();
    await expect(gateway.bootstrap('1234')).rejects.toThrow('Invalid PIN');
    await expect(gateway.bootstrap('1234')).rejects.toThrow('Invalid PIN');
    expect(requests[0]?.deviceId).toBe(requests[1]?.deviceId);
    expect(requests.every((r) => !('shopId' in r))).toBe(true);
    expect(stored.size).toBe(1);
  });
});
