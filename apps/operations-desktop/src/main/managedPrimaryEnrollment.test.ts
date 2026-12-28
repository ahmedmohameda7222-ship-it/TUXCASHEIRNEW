import { expect, it, vi } from 'vitest';
import { claimPreapprovedPrimaryEnrollment } from './managedPrimaryEnrollment';
const shopId = '11111111-1111-4111-8111-111111111111',
  deviceId = '22222222-2222-4222-8222-222222222222',
  authUserId = '33333333-3333-4333-8333-333333333333',
  grantId = '44444444-4444-4444-8444-444444444444',
  bindingId = '55555555-5555-4555-8555-555555555555';
const capsule = { shopId, deviceId, authUserId, grantId, token: 'a'.repeat(43) };
function fixture() {
  return {
    identity: { shopId, deviceId, authUserId },
    store: { read: vi.fn(async () => capsule), clear: vi.fn(async () => {}) },
    gateway: {
      claim: vi.fn(async () => ({
        state: 'BOUND',
        shopId,
        deviceId,
        authUserId,
        grantId,
        bindingId,
      })),
    },
  };
}
it('disabled by default never reads secret or contacts enrollment gateway', async () => {
  const f = fixture();
  expect(await claimPreapprovedPrimaryEnrollment(f)).toEqual({ state: 'DISABLED' });
  expect(f.store.read).not.toHaveBeenCalled();
  expect(f.gateway.claim).not.toHaveBeenCalled();
});
it('only claims exact encrypted preapproved capsule and clears after exact authoritative reply; retry preserves grant on failure', async () => {
  const f = fixture();
  f.gateway.claim.mockRejectedValueOnce(Error('lost response'));
  await expect(claimPreapprovedPrimaryEnrollment({ ...f, enabled: true })).rejects.toThrow(
    'Enrollment not confirmed',
  );
  expect(f.store.clear).not.toHaveBeenCalled();
  const result = await claimPreapprovedPrimaryEnrollment({ ...f, enabled: true });
  expect(result).toEqual({ state: 'BOUND', bindingId });
  expect(f.gateway.claim.mock.calls[0]).toEqual(f.gateway.claim.mock.calls[1]);
  expect(f.store.clear).toHaveBeenCalledWith(grantId);
});
it('wrong identity, malformed capsule or changed authoritative response fails closed and never clears secret', async () => {
  const f = fixture();
  f.store.read.mockResolvedValueOnce({ ...capsule, deviceId: authUserId });
  await expect(claimPreapprovedPrimaryEnrollment({ ...f, enabled: true })).rejects.toThrow();
  expect(f.gateway.claim).not.toHaveBeenCalled();
  f.gateway.claim.mockResolvedValueOnce({
    state: 'BOUND',
    shopId,
    deviceId,
    authUserId,
    grantId,
    bindingId: 'bad',
  });
  await expect(claimPreapprovedPrimaryEnrollment({ ...f, enabled: true })).rejects.toThrow(
    'Enrollment not confirmed',
  );
  expect(f.store.clear).not.toHaveBeenCalled();
});
