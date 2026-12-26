import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
const dir = 'apps/admin/src/staff';
const read = (name: string) => readFileSync(resolve(dir, name), 'utf8');
describe('TUX staff-only presentation', () => {
  it('uses the owner-approved employee and owner workflows without duplicating owners or enterprise tabs', () => {
    const page = read('StaffPage.tsx'),
      detail = read('EmployeeDetailPage.tsx');
    expect(page).toContain("row.role !== 'OWNER'");
    expect(page).toContain("label: 'Owners'");
    expect(page).toContain("label: 'Employees'");
    for (const tab of ['Overview', 'Attendance', 'Payroll'])
      expect(detail).toContain(`label: '${tab}'`);
    for (const tab of ['Schedule', 'Leave', 'Access & Permissions'])
      expect(detail).not.toContain(`label: '${tab}'`);
    for (const file of ['SchedulePage.tsx', 'LeavePage.tsx', 'PermissionsEditor.tsx'])
      expect(existsSync(resolve(dir, file))).toBe(false);
  });
  it('separates self-owner PIN from employee reset and keeps sensitive input in a dialog', () => {
    const detail = read('EmployeeDetailPage.tsx'),
      owners = read('OwnerProfiles.tsx');
    expect(detail).toContain('Reset employee PIN');
    expect(detail).toContain("employee.role !== 'OWNER'");
    expect(owners).toContain('owner.employeeId === principal.employeeId');
    expect(owners).not.toContain('Change PIN');
    const profile = readFileSync('apps/admin/src/auth/MyProfileDialog.tsx', 'utf8');
    expect(profile).toContain('Change PIN');
    expect(profile).toContain('JSON.stringify({ newPin })');
    expect(owners).not.toContain('Reset owner PIN');
  });
});
