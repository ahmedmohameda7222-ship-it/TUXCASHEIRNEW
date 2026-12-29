import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Operations sync privacy-safe diagnostics', () => {
  it('routes all failure logging through the code-only diagnostic boundary', () => {
    const source = readFileSync('supabase/functions/operations-sync/index.ts', 'utf8');
    expect(source).not.toContain('console.error(');
    const calls = [...source.matchAll(/logSyncFailure\(/g)];
    expect(calls).toHaveLength(8);
  });
});
