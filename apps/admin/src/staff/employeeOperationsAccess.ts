import type { EmployeeDetail } from '@tux/admin-contracts';
import type { StaffApiCommandDraft } from './useStaff';

/** A saved Admin profile is not ready until an active Operations identity is persisted. */
export async function ensureEmployeeOperationsAccess(
  employeeId: string,
  shopId: string,
  load: () => Promise<EmployeeDetail>,
  provision: (command: StaffApiCommandDraft) => Promise<unknown>,
): Promise<EmployeeDetail> {
  const valid = (employee: EmployeeDetail) =>
    employee.id === employeeId &&
    employee.active &&
    employee.role !== 'OWNER' &&
    employee.pinConfigured;
  const linked = (employee: EmployeeDetail) =>
    employee.operationsIdentities.find((identity) => identity.shopId === shopId);
  const ready = (employee: EmployeeDetail) => {
    const identity = linked(employee);
    return valid(employee) && identity?.kind === 'LINKED' && identity.workerActive;
  };
  const current = await load();
  if (!valid(current)) throw new Error('Employee PIN and active profile are required.');
  if (ready(current)) return current;
  if (linked(current)?.kind !== 'SETUP_REQUIRED')
    throw new Error('Operations access needs review.');
  await provision({ type: 'employee.provision-worker', employeeId, shopId });
  const confirmed = await load();
  if (!ready(confirmed)) throw new Error('Operations access not confirmed. Retry safely.');
  return confirmed;
}
