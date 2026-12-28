import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

import { shouldApplyRemoteMutation, type RemoteTableMutation } from './remoteMaterializer';

describe('operations-sync deployment dependency provenance', () => {
  it.each(['operations-order-lifecycle', 'operations-order-rewards', 'operations-session-exit'])(
    'keeps %s independently deployable with an explicit Supabase import map',
    (functionName) => {
      const mapUrl = new URL(
        `../../../supabase/functions/${functionName}/deno.json`,
        import.meta.url,
      );
      const imports = (
        JSON.parse(readFileSync(mapUrl, 'utf8')) as {
          imports: Record<string, string>;
        }
      ).imports;

      expect(imports['@supabase/supabase-js']).toMatch(/^jsr:@supabase\/supabase-js@2/);
    },
  );

  it('uses the exact checked-out materializer and domain, never a remote repository snapshot', () => {
    const mapUrl = new URL(
      '../../../supabase/functions/operations-sync/deno.json',
      import.meta.url,
    );
    const rawJson = readFileSync(mapUrl, 'utf8');
    const imports = (JSON.parse(rawJson) as { imports: Record<string, string> }).imports;
    const prefix = '../../../packages/domain/src/';
    expect(imports['@tux/remote-materializer']).toBe(
      '../../../packages/sync/src/remoteMaterializer.ts',
    );
    expect(imports['@tux/domain']).toBe(prefix + 'index.ts');
    expect(rawJson).not.toContain('raw.githubusercontent.com');
    const domainFiles = readdirSync(new URL(prefix, mapUrl)).filter(
      (name) => name.endsWith('.ts') && !name.includes('.test.'),
    );
    for (const name of domainFiles) {
      const module = name.slice(0, -3);
      expect(imports[prefix + module]).toBe(prefix + name);
      expect(imports[prefix + module + '.js']).toBe(prefix + name);
      expect(existsSync(new URL(imports[prefix + module + '.js']!, mapUrl))).toBe(true);
    }
    expect(existsSync(new URL(imports['@tux/remote-materializer']!, mapUrl))).toBe(true);
  });

  it.each(['catalog-public', 'order-intake', 'online-order-operations'])(
    'keeps %s local dependency graph resolvable by Deno without import rewriting',
    (functionName) => {
      const entry = new URL(
        `../../../supabase/functions/${functionName}/index.ts`,
        import.meta.url,
      );
      const visited = new Set<string>();
      const visit = (source: URL) => {
        if (visited.has(source.href)) return;
        visited.add(source.href);
        const imports = ts.preProcessFile(readFileSync(source, 'utf8'), true, true).importedFiles;
        for (const { fileName } of imports) {
          if (!fileName.startsWith('.')) continue;
          const dependency = new URL(fileName, source);
          expect(existsSync(dependency), `${source.pathname}: ${fileName}`).toBe(true);
          if (dependency.pathname.endsWith('.ts')) visit(dependency);
        }
      };
      visit(entry);
      expect(visited.size).toBeGreaterThan(1);
    },
  );

  it('requires the previous status and revision for order lifecycle changes', () => {
    const mutation: RemoteTableMutation = {
      table: 'orders',
      mode: 'UPDATE',
      conflictColumns: ['id'],
      row: { id: 'test-order', operational_revision: 1, status: 'DONE' },
      guard: {
        kind: 'COMPARE_AND_SWAP_REVISION',
        column: 'operational_revision',
        incomingRevision: 1,
        expectedRevision: 0,
        statusColumn: 'status',
        expectedStatus: 'ACTIVE',
      },
    };

    const valid = { operational_revision: 0, status: 'ACTIVE' };
    const replayed = { operational_revision: 1, status: 'DONE' };
    const wrongStatus = { operational_revision: 0, status: 'CANCELLED' };

    expect(shouldApplyRemoteMutation(valid, mutation)).toBe(true);
    expect(shouldApplyRemoteMutation(replayed, mutation)).toBe(false);
    expect(shouldApplyRemoteMutation(wrongStatus, mutation)).toBe(false);
  });
});
