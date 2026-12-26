import type { EmployeeDetail } from '@tux/admin-contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { EmployeeDetailPage, type StaffDetailSection } from './EmployeeDetailPage';
const shopId = '11111111-1111-4111-8111-111111111111';
const employee: EmployeeDetail = {
  id: '22222222-2222-4222-8222-222222222222',
  businessId: '55555555-5555-4555-8555-555555555555',
  displayName: 'Mona Ali',
  phone: null,
  hireDate: null,
  notes: null,
  role: 'STAFF',
  active: true,
  profileVersion: 2,
  credentialVersion: 3,
  customPermissions: [],
  assignments: [{ shopId, assigned: true }],
  operationsIdentities: [{ kind: 'SETUP_REQUIRED', shopId }],
  compensation: [],
  shifts: [],
  attendanceEvents: [],
  attendanceCorrections: [],
  attendanceSummaries: [],
  leaveRequests: [],
  payments: [],
};
function render(
  overrides: Partial<EmployeeDetail> = {},
  section: StaffDetailSection = 'profile',
  canManage = true,
) {
  return renderToStaticMarkup(
    <EmployeeDetailPage
      employee={{ ...employee, ...overrides }}
      section={section}
      onSectionChange={vi.fn()}
      shopId={shopId}
      canManage={canManage}
      canPay
      financeAccounts={[]}
      onVerifiedCommand={async () => undefined}
      onSensitiveCommand={async () => undefined}
    />,
  );
}
describe('Staff profile', () => {
  it('has only Overview, Attendance and Payroll, and employee PIN setup', () => {
    const html = render();
    for (const label of [
      'Mona Ali',
      'Overview',
      'Attendance',
      'Payroll',
      'Reset employee PIN',
      'Deactivate employee',
    ])
      expect(html).toContain(label);
    for (const label of [
      'Schedule',
      'Leave',
      'Access &amp; Permissions',
      'Assigned shops',
      'Change role',
      'Permission overrides',
    ])
      expect(html).not.toContain(label);
  });
  it('does not expose owner or unauthorized PIN reset actions', () => {
    expect(render({ role: 'OWNER' })).not.toContain('Reset employee PIN');
    expect(render({}, 'profile', false)).not.toContain('Reset employee PIN');
  });
  it('exposes an explicit restore action for inactive linked Operations access only', () => {
    const html = render({
      pinConfigured: true,
      operationsIdentities: [
        {
          kind: 'LINKED',
          shopId,
          workerId: '33333333-3333-4333-8333-333333333333',
          workerName: 'Mona',
          workerActive: false,
          credentialVersion: 1,
        },
      ],
    });
    expect(html).toContain('Restore access');
    expect(html).not.toContain('Assigned shops');
  });
  it('payroll has real account guard and no fabricated amounts', () => {
    const html = render({}, 'pay');
    expect(html).toContain('No active payment account');
    expect(html).toContain('Estimated pay');
    expect(html).not.toContain('second-person');
  });
});

describe('Pending worker activation', () => {
  it('does not show Ready for a saved PIN with no Operations worker', () => {
    const html = render({ pinConfigured: true });
    expect(html).toContain('Operations access not enabled.');
    expect(html).toContain('Enable Operations access');
    expect(html).not.toContain('>Ready<');
    expect(render({ pinConfigured: true }, 'profile', false)).not.toContain(
      'Enable Operations access',
    );
  });
});
