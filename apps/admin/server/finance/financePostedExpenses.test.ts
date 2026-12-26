import { describe, expect, it, vi } from 'vitest';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import { readPostedExpenses } from './financeOperationsApi.js';

// The full SQL assertion suite exercises actual payment facts and deduplication.
// This boundary test proves that the server applies actor scope and the requested dates.
describe('Finance posted expenses source', () => {
  it('passes the authenticated actor and date range to one authoritative RPC', async () => {
    const result = {
      ok: true,
      paidMinor: 26000,
      expenses: [
        { id: 'salary', source: 'EMPLOYEE_SALARY', amount_minor: 25000 },
        { id: 'manual', source: 'MANUAL', amount_minor: 1100 },
        { id: 'refund', source: 'PURCHASE_PAYMENT', amount_minor: -100 },
      ],
    };
    const rpc = vi.fn(async () => result);
    expect(
      await readPostedExpenses(
        { rpc } as unknown as AdminSupabaseClient,
        'owner',
        'shop',
        '2026-02-01',
        '2026-02-28',
      ),
    ).toEqual(result);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('finance_expense_history_v1', {
      p_actor: 'owner',
      p_shop: 'shop',
      p_from: '2026-02-01',
      p_to: '2026-02-28',
    });
  });
  it('passes backend denial without returning fabricated empty history', async () => {
    const rpc = vi.fn(async () => ({ ok: false, code: 'permission_forbidden' }));
    expect(
      await readPostedExpenses(
        { rpc } as unknown as AdminSupabaseClient,
        'owner',
        'other-shop',
        null,
        null,
      ),
    ).toEqual({ ok: false, code: 'permission_forbidden' });
  });
});
