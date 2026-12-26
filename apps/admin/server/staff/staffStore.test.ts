import { describe, expect, it, vi } from 'vitest';

import type { AdminSupabaseClient } from '../supabaseAdmin';
import { createSupabaseStaffStore } from './staffStore';

const BUSINESS_ID = '11111111-1111-4111-8111-111111111111';
const SHOP_ID = '22222222-2222-4222-8222-222222222222';
const EMPLOYEE_ID = '33333333-3333-4333-8333-333333333333';
const WORKER_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_SHOP_ID = '99999999-9999-4999-8999-999999999999';

function employeeRow() {
  return {
    id: EMPLOYEE_ID,
    business_id: BUSINESS_ID,
    display_name: 'Mona Ali',
    phone: null,
    hire_date: null,
    notes: null,
    role: 'STAFF',
    active: true,
    profile_version: 1,
    credential_version: 1,
  };
}

describe('staffStore', () => {
  it('returns a complete directory beyond a one-thousand-row PostgREST page', async () => {
    const ids = Array.from({ length: 1001 }, (_, index) => `employee-${index}`);
    const select = vi.fn(async (table: string, params: URLSearchParams) => {
      if (table === 'employee_shop_assignments') {
        if (params.has('employee_id')) {
          const group = (params.get('employee_id') ?? '')
            .replace(/^in\.\(/, '')
            .replace(/\)$/, '')
            .split(',');
          return group.map((id) => ({ employee_id: id, shop_id: SHOP_ID }));
        }
        const offset = Number(params.get('offset') ?? 0);
        const limit = Number(params.get('limit') ?? 1000);
        return ids
          .slice(offset, offset + limit)
          .map((id) => ({ employee_id: id, shop_id: SHOP_ID }));
      }
      if (table === 'business_employees') {
        const group = (params.get('id') ?? '')
          .replace(/^in\.\(/, '')
          .replace(/\)$/, '')
          .split(',');
        return group.map((id) => ({ ...employeeRow(), id }));
      }
      if (table === 'employee_worker_links' || table === 'workers') return [];
      if (table === 'finance_accounts' || table === 'leave_requests') return [];
      if (table === 'shops') return [{ id: SHOP_ID, name: 'Downtown' }];
      throw new Error(`unexpected_table:${table}`);
    });
    const workspace = await createSupabaseStaffStore({
      select,
    } as unknown as AdminSupabaseClient).loadWorkspace(SHOP_ID, BUSINESS_ID, [SHOP_ID]);
    expect(workspace.employees.rows).toHaveLength(1001);
    expect(workspace.employees.nextCursor).toBeNull();
    expect(workspace.employees.rows.some((employee) => employee.id === 'employee-1000')).toBe(true);
  });

  it('counts every pending leave request for the selected shop and business-wide leave', async () => {
    const select = vi.fn(async (table: string, params: URLSearchParams) => {
      if (table === 'business_employees') return [employeeRow()];
      if (table === 'employee_shop_assignments')
        return [{ employee_id: EMPLOYEE_ID, shop_id: SHOP_ID }];
      if (table === 'employee_worker_links' || table === 'workers') return [];
      if (table === 'finance_accounts') return [];
      if (table === 'shops') return [{ id: SHOP_ID, name: 'Downtown' }];
      if (table === 'leave_requests') {
        expect(params.get('business_id')).toBe(`eq.${BUSINESS_ID}`);
        expect(params.get('status')).toBe('eq.PENDING');
        expect(params.get('or')).toBe(`(shop_id.eq.${SHOP_ID},shop_id.is.null)`);
        return [{ id: 'pending-shop' }, { id: 'pending-business' }];
      }
      throw new Error(`unexpected_table:${table}`);
    });
    const workspace = await createSupabaseStaffStore({
      select,
    } as unknown as AdminSupabaseClient).loadWorkspace(SHOP_ID, BUSINESS_ID, [SHOP_ID]);
    expect(workspace.pendingLeaveCount).toBe(2);
  });

  it('creates the worker and link only through the trusted provisioning RPC', async () => {
    const rpc = vi.fn(async () => ({ ok: true, workerId: WORKER_ID, replayed: false }));
    const store = createSupabaseStaffStore({ rpc } as unknown as AdminSupabaseClient);
    const result = await store.provisionEmployeeWorker({
      actorEmployeeId: EMPLOYEE_ID,
      employeeId: EMPLOYEE_ID,
      shopId: SHOP_ID,
      commandId: 'worker-provision-command',
    });
    expect(result).toMatchObject({ ok: true, workerId: WORKER_ID });
    expect(rpc).toHaveBeenCalledWith('provision_employee_operations_worker_v1', {
      p_actor_employee_id: EMPLOYEE_ID,
      p_employee_id: EMPLOYEE_ID,
      p_shop_id: SHOP_ID,
      p_command_id: 'worker-provision-command',
    });
  });

  it('writes rate and payday together through the versioned compensation RPC', async () => {
    const rpc = vi.fn(async () => ({ ok: true, version: 2 }));
    const store = createSupabaseStaffStore({ rpc } as unknown as AdminSupabaseClient);
    const result = await store.setCompensation({
      actorEmployeeId: EMPLOYEE_ID,
      employeeId: EMPLOYEE_ID,
      shopId: SHOP_ID,
      commandId: 'monthly-pay-config',
      compensationType: 'PER_SHIFT',
      rateMinor: 22000,
      effectiveFrom: '2026-02-01',
      paydayOfMonth: 25,
    });
    expect(result).toMatchObject({ ok: true, version: 2 });
    expect(rpc).toHaveBeenCalledWith('set_employee_compensation_v2', {
      p_actor_employee_id: EMPLOYEE_ID,
      p_employee_id: EMPLOYEE_ID,
      p_shop_id: SHOP_ID,
      p_command_id: 'monthly-pay-config',
      p_compensation_type: 'PER_SHIFT',
      p_rate_minor: 22000,
      p_effective_from: '2026-02-01',
      p_payday_of_month: 25,
    });
  });

  it('reads canonical business-day identity, actual timestamps and payday without schedule deductions', async () => {
    const select = vi.fn(async (table: string) => {
      if (table === 'business_employees') return [employeeRow()];
      if (table === 'employee_shop_assignments')
        return [{ employee_id: EMPLOYEE_ID, shop_id: SHOP_ID }];
      if (table === 'employee_compensation')
        return [
          {
            id: 'comp',
            employee_id: EMPLOYEE_ID,
            compensation_type: 'PER_SHIFT',
            rate_minor: '12000',
            payday_of_month: 31,
            effective_from: '2026-02-01',
            version: 2,
            created_at: '2026-02-01',
          },
        ];
      if (table === 'attendance_events')
        return ['SESSION_START', 'SESSION_END'].map((event_type, i) => ({
          id: `event-${i}`,
          employee_id: EMPLOYEE_ID,
          shop_id: SHOP_ID,
          worker_id: WORKER_ID,
          worker_session_id: 'session',
          event_type,
          occurred_at: i ? '2026-02-28T23:00:00Z' : '2026-02-28T21:00:00Z',
          created_at: '2026-02-28',
          session: { business_day_id: 'day', day: { started_at: '2026-02-28T18:00:00Z' } },
        }));
      return [];
    });
    const store = createSupabaseStaffStore({ select } as unknown as AdminSupabaseClient);
    const detail = await store.loadEmployeeDetail({
      employeeId: EMPLOYEE_ID,
      shopId: SHOP_ID,
      businessId: BUSINESS_ID,
      visibleShopIds: [SHOP_ID],
    });
    expect(detail?.compensation[0]).toMatchObject({
      compensationType: 'PER_SHIFT',
      paydayOfMonth: 31,
    });
    expect(detail?.attendanceSummaries[0]).toMatchObject({
      businessDayId: 'day',
      businessDayStartedAt: '2026-02-28T18:00:00Z',
      workerSessionId: 'session',
      actualWorkedMinutes: 120,
    });
  });

  it('does not count the same immutable payment twice if a concurrent page shifts', async () => {
    const payment = (id: string) => ({
      id,
      employee_id: EMPLOYEE_ID,
      shop_id: SHOP_ID,
      pay_period_start: '2026-02-01',
      pay_period_end: '2026-02-28',
      expected_amount_minor: 20000,
      paid_amount_minor: 5000,
      finance_account_id: 'account',
      finance_movement_id: `movement-${id}`,
      payment_date: '2026-02-28',
      note: null,
      reference: null,
      actor_employee_id: EMPLOYEE_ID,
      created_at: '2026-02-28T15:00:00Z',
    });
    const page = Array.from({ length: 1000 }, (_, i) => payment(`payment-${i}`));
    const select = vi.fn(async (table: string, q: URLSearchParams) => {
      if (table === 'business_employees') return [employeeRow()];
      if (table === 'employee_shop_assignments')
        return [{ employee_id: EMPLOYEE_ID, shop_id: SHOP_ID }];
      if (table === 'staff_payment_records')
        return q.get('offset') === '0' ? page : [page[999], payment('payment-new')];
      return [];
    });
    const result = await createSupabaseStaffStore({
      select,
    } as unknown as AdminSupabaseClient).loadEmployeeDetail({
      employeeId: EMPLOYEE_ID,
      shopId: SHOP_ID,
      businessId: BUSINESS_ID,
      visibleShopIds: [SHOP_ID],
    });
    expect(result?.payments).toHaveLength(1001);
    expect(new Set(result?.payments.map((payment) => payment.id)).size).toBe(1001);
  });

  it('exposes only active finance accounts compatible with the current business/shop scope', async () => {
    const select = vi.fn(async (table: string, params: URLSearchParams) => {
      if (table === 'business_employees') return [employeeRow()];
      if (table === 'employee_shop_assignments')
        return [{ employee_id: EMPLOYEE_ID, shop_id: SHOP_ID }];
      if (table === 'employee_worker_links') return [];
      if (table === 'workers') return [];
      if (table === 'leave_requests') return [];
      if (table === 'shops') {
        expect(params.has('business_id')).toBe(false);
        expect(params.get('id')).toBe(`in.(${SHOP_ID})`);
        return [{ id: SHOP_ID, name: 'Downtown' }];
      }
      if (table === 'finance_accounts') {
        expect(params.get('business_id')).toBe(`eq.${BUSINESS_ID}`);
        expect(params.get('active')).toBe('eq.true');
        return [{ id: WORKER_ID, shop_id: SHOP_ID, account_type: 'CASH', name: 'Payroll Cash' }];
      }
      throw new Error(`unexpected_table:${table}`);
    });
    const store = createSupabaseStaffStore({ select } as unknown as AdminSupabaseClient);
    const workspace = await store.loadWorkspace(SHOP_ID, BUSINESS_ID, [SHOP_ID]);
    expect(workspace.employees.rows[0]?.operationsSetupRequiredShopIds).toEqual([SHOP_ID]);
    expect(workspace.shops).toEqual([{ id: SHOP_ID, name: 'Downtown' }]);
  });

  it('marks a preserved inactive linked worker as Operations action required', async () => {
    const select = vi.fn(async (table: string) => {
      if (table === 'business_employees') return [employeeRow()];
      if (table === 'employee_shop_assignments')
        return [{ employee_id: EMPLOYEE_ID, shop_id: SHOP_ID }];
      if (table === 'employee_worker_links')
        return [{ employee_id: EMPLOYEE_ID, shop_id: SHOP_ID, worker_id: WORKER_ID }];
      if (table === 'workers')
        return [
          {
            id: WORKER_ID,
            shop_id: SHOP_ID,
            display_name: 'Mona Ops',
            active: false,
            credential_version: 5,
          },
        ];
      if (table === 'finance_accounts') return [];
      if (table === 'leave_requests') return [];
      if (table === 'shops') return [{ id: SHOP_ID, name: 'Downtown' }];
      throw new Error(`unexpected_table:${table}`);
    });
    const store = createSupabaseStaffStore({ select } as unknown as AdminSupabaseClient);
    const workspace = await store.loadWorkspace(SHOP_ID, BUSINESS_ID, [SHOP_ID]);
    expect(workspace.employees.rows[0]?.operationsSetupRequiredShopIds).toEqual([SHOP_ID]);
  });

  it('does not read employee facts from shops outside the actor visible scope', async () => {
    const scopedTables = new Set([
      'employee_shifts',
      'attendance_events',
      'attendance_corrections',
      'staff_payment_records',
    ]);
    const select = vi.fn(async (table: string, params: URLSearchParams) => {
      if (table === 'business_employees') return [employeeRow()];
      if (table === 'employee_shop_assignments')
        return [{ employee_id: EMPLOYEE_ID, shop_id: SHOP_ID }];
      if (table === 'employee_worker_links') return [];
      if (scopedTables.has(table)) {
        expect(params.get('shop_id')).toBe(`in.(${SHOP_ID})`);
        return [];
      }
      if (table === 'leave_requests') return [];
      if (table === 'admin_employee_permissions' || table === 'employee_compensation') return [];
      throw new Error(`unexpected_table:${table}`);
    });
    const store = createSupabaseStaffStore({ select } as unknown as AdminSupabaseClient);
    const detail = await store.loadEmployeeDetail({
      employeeId: EMPLOYEE_ID,
      shopId: SHOP_ID,
      businessId: BUSINESS_ID,
      visibleShopIds: [SHOP_ID],
    });
    expect(detail?.assignments).toEqual([{ shopId: SHOP_ID, assigned: true }]);
    expect(JSON.stringify(detail)).not.toContain(OTHER_SHOP_ID);
  });

  it('preserves explicit ALLOW and DENY permission overrides in the employee read model', async () => {
    const select = vi.fn(async (table: string) => {
      if (table === 'business_employees') return [employeeRow()];
      if (table === 'employee_shop_assignments')
        return [{ employee_id: EMPLOYEE_ID, shop_id: SHOP_ID }];
      if (table === 'admin_employee_permissions')
        return [
          { permission_key: 'staff.manage', effect: 'ALLOW' },
          { permission_key: 'reports.view', effect: 'DENY' },
        ];
      if (
        [
          'employee_worker_links',
          'employee_compensation',
          'employee_shifts',
          'attendance_events',
          'attendance_corrections',
          'leave_requests',
          'staff_payment_records',
        ].includes(table)
      )
        return [];
      throw new Error(`unexpected_table:${table}`);
    });
    const store = createSupabaseStaffStore({ select } as unknown as AdminSupabaseClient);
    const detail = await store.loadEmployeeDetail({
      employeeId: EMPLOYEE_ID,
      shopId: SHOP_ID,
      businessId: BUSINESS_ID,
      visibleShopIds: [SHOP_ID],
    });
    expect(detail?.customPermissions).toEqual(['staff.manage']);
    expect(detail?.customDeniedPermissions).toEqual(['reports.view']);
  });
});
