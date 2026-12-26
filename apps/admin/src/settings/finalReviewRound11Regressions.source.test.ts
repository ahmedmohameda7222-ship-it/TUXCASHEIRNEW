import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

function sourceOrEmpty(path: string): string {
  try {
    return source(path);
  } catch {
    return '';
  }
}

const migration = sourceOrEmpty(
  '../../../../supabase/migrations/20260910122500_admin_plan2_final_review_round11_hardening.sql',
).toLowerCase();

describe('Plan 2 final review round 11 regressions', () => {
  it('preserves trusted checkout receipt range after retiring the old editor', () => {
    const api = source('../../api/admin/settings.ts');
    expect(api).toContain('POSTGRES_INTEGER_MAX = 2_147_483_647');
  });

  it('adds durable remote storage for reconciliation reason-code snapshots', () => {
    expect(migration).toContain('alter table public.reconciliation_lines');
    expect(migration).toContain('variance_reason_code_snapshot jsonb');
  });
});
