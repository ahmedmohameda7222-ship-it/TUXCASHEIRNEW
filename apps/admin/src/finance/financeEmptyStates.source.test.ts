import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Finance successful-empty state guards', () => {
  it('does not report an empty expenses list while the request failed', () => {
    const source = readFileSync('apps/admin/src/finance/ExpensesPage.tsx', 'utf8');
    expect(source).toContain('operations.expensesQuery.isSuccess &&');
    expect(source).toContain('list.length === 0');
  });

  it('does not report an empty Daily Close history while the request failed', () => {
    const source = readFileSync('apps/admin/src/finance/FinanceReconciliationPage.tsx', 'utf8');
    expect(source).toContain('query.isSuccess &&');
    expect(source).toContain('query.data.days.length === 0');
  });
});
