import { describe, expect, it, vi } from 'vitest';
import type { EmployeeDetail } from '@tux/admin-contracts';
import { ensureEmployeeOperationsAccess } from './employeeOperationsAccess';
const shopId = 'shop-a',
  id = 'employee-a';
const detail = (
  identities: EmployeeDetail['operationsIdentities'],
  extra: Partial<EmployeeDetail> = {},
) =>
  ({
    id,
    role: 'STAFF',
    active: true,
    pinConfigured: true,
    operationsIdentities: identities,
    ...extra,
  }) as EmployeeDetail;
const missing = detail([{ kind: 'SETUP_REQUIRED', shopId }]);
const ready = detail([
  {
    kind: 'LINKED',
    shopId,
    workerId: 'worker-a',
    workerName: 'Tarek',
    workerActive: true,
    credentialVersion: 1,
  },
]);
describe('Employee provisioning completion', () => {
  it('provisions a PIN-configured employee, verifies the persisted link, and returns it', async () => {
    const load = vi.fn().mockResolvedValueOnce(missing).mockResolvedValueOnce(ready);
    const provision = vi.fn().mockResolvedValue(undefined);
    await expect(ensureEmployeeOperationsAccess(id, shopId, load, provision)).resolves.toEqual(
      ready,
    );
    expect(provision).toHaveBeenCalledOnce();
    expect(provision).toHaveBeenCalledWith({
      type: 'employee.provision-worker',
      employeeId: id,
      shopId,
    });
  });
  it('resumes safely after a committed provisioning response was lost', async () => {
    const load = vi.fn().mockResolvedValue(ready);
    const provision = vi.fn();
    await expect(ensureEmployeeOperationsAccess(id, shopId, load, provision)).resolves.toEqual(
      ready,
    );
    expect(provision).not.toHaveBeenCalled();
  });
  it('does not silently mark an unlinked employee ready', async () => {
    const load = vi.fn().mockResolvedValue(missing);
    await expect(
      ensureEmployeeOperationsAccess(id, shopId, load, vi.fn().mockResolvedValue(undefined)),
    ).rejects.toThrow('Operations access');
  });
  it('never provisions an owner, inactive employee or employee lacking a PIN', async () => {
    for (const opts of [{ role: 'OWNER' as const }, { active: false }, { pinConfigured: false }]) {
      const provision = vi.fn();
      await expect(
        ensureEmployeeOperationsAccess(
          id,
          shopId,
          async () => ({ ...missing, ...opts }),
          provision,
        ),
      ).rejects.toThrow();
      expect(provision).not.toHaveBeenCalled();
    }
  });
});
