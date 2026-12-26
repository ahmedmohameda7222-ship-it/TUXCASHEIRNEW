import { describe, expect, it, vi } from 'vitest';
import { bootstrapDesktopDevice } from './desktopBootstrap';
const shopId = 'a1000000-0000-4000-8000-000000000001';
const deviceId = 'a1000000-0000-4000-8000-000000000002';
const workerId = 'a1000000-0000-4000-8000-000000000003';
const now = Math.floor(Date.now() / 1000);
const access = `header.${Buffer.from(JSON.stringify({ exp: now + 3600 })).toString('base64url')}.signature`;
function response(status = 200, override: Record<string, unknown> = {}, duplicate = false) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  for (const [name, value] of Object.entries({
    access,
    refresh: 'refresh',
    shop: shopId,
    device: deviceId,
  }))
    headers.append(
      'set-cookie',
      `tux_ops_${name}=${value}; Path=/api; Max-Age=3600; HttpOnly; Secure; SameSite=Strict`,
    );
  if (duplicate) headers.append('set-cookie', `tux_ops_access=${access}; HttpOnly; Secure`);
  return new Response(
    JSON.stringify({
      status: 'READY',
      shopId,
      deviceId,
      shop: { id: shopId, name: 'Example restaurant', active: true },
      worker: { id: workerId, shopId, displayName: 'Worker', pinHash: 'hash', active: true },
      ...override,
    }),
    { status, headers },
  );
}
const opts = {
  origin: 'https://operations.example.com',
  deviceId,
  pin: '1234',
  nowEpochSeconds: () => now,
};
describe('desktop first PIN enrollment boundary', () => {
  it('uses the signed browser gateway and stores only validated secure session', async () => {
    const fetcher = vi.fn(async () => response());
    const result = await bootstrapDesktopDevice({ ...opts, fetcher });
    expect(result.session).toEqual({
      shopId,
      deviceId,
      accessToken: access,
      refreshToken: 'refresh',
      expiresAt: now + 3600,
    });
    expect(fetcher).toHaveBeenCalledWith(
      'https://operations.example.com/api/device-bootstrap',
      expect.objectContaining({
        redirect: 'error',
        body: JSON.stringify({ pin: '1234', deviceId, deviceLabel: 'TUX Operations Desktop' }),
      }),
    );
  });
  it.each([401, 429, 409, 503])('rejects HTTP %s without successful enrollment', async (status) => {
    await expect(
      bootstrapDesktopDevice({ ...opts, fetcher: async () => response(status) }),
    ).rejects.toThrow();
  });
  it('rejects mismatched shop scope and duplicate cookies', async () => {
    await expect(
      bootstrapDesktopDevice({ ...opts, fetcher: async () => response(200, { shopId: workerId }) }),
    ).rejects.toThrow();
    await expect(
      bootstrapDesktopDevice({ ...opts, fetcher: async () => response(200, {}, true) }),
    ).rejects.toThrow();
  });
});
