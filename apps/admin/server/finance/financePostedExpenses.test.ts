import { describe, expect, it, vi } from 'vitest';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import { readPostedExpenses } from './financeOperationsApi.js';
const manual = {
  id: 'manual',
  shop_id: 'shop',
  business_day_id: 'day',
  description: 'Oil',
  kind: 'MANUAL',
  amount_minor: 1100,
  created_at: '2026-02-27T12:00:00Z',
};
const pay = {
  id: 'pay',
  shop_id: 'shop',
  employee_id: 'employee',
  paid_amount_minor: '25000',
  payment_date: '2026-02-28',
  created_at: '2026-02-28T15:00:00Z',
  employee: { display_name: 'Mona' },
};
describe('Finance posted expenses include the existing salary fact', () => {
  it('merges a salary as a read-only expense row, no extra finance write and no duplication', async () => {
    const select = vi.fn(async (table: string, params: URLSearchParams) => {
      expect(params.get('shop_id')).toBe('eq.shop');
      if (table === 'expenses') return [manual];
      expect(table).toBe('staff_payment_records');
      expect(params.get('business_id')).toBe('eq.business');
      return [pay];
    });
    const result = await readPostedExpenses(
      { select } as unknown as AdminSupabaseClient,
      'business',
      'shop',
      true,
    );
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      id: 'pay',
      description: 'Employee salary — Mona',
      amount_minor: 25000,
      business_day_id: null,
      source: 'EMPLOYEE_SALARY',
      payment_date: '2026-02-28',
    });
    expect(result[1]).toMatchObject({ id: 'manual', description: 'Oil', source: 'MANUAL' });
    expect(select).toHaveBeenCalledTimes(2);
  });
  it('does not request salary employee identities for a finance.viewer without staff.payments', async () => {
    const select = vi.fn(async (table: string, params: URLSearchParams) => {
      if (table === 'expenses') return [];
      expect(params.get('select')).not.toContain('display_name');
      expect(params.get('select')).not.toContain('employee_id');
      return [{ ...pay, employee: undefined }];
    });
    const result = await readPostedExpenses(
      { select } as unknown as AdminSupabaseClient,
      'business',
      'shop',
      false,
    );
    expect(result).toMatchObject([{ description: 'Employee salary' }]);
    expect(JSON.stringify(result)).not.toContain('Mona');
    expect(JSON.stringify(result)).not.toContain('employee_id');
  });
});
