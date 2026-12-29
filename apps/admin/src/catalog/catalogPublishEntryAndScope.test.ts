import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
const catalog = readFileSync(resolve(import.meta.dirname, 'CatalogPage.tsx'), 'utf8');
const hook = readFileSync(resolve(import.meta.dirname, 'useCatalog.ts'), 'utf8');
describe('Direct catalog publishing and shop isolation', () => {
  it('exposes recovery only for saved work, without offering new drafts', () => {
    expect(catalog).toContain("workspace.drafts.some((d) => d.status === 'DRAFT')");
    expect(catalog).toContain("BASE + '/publishing'");
    expect(catalog).not.toContain('Save Draft');
    expect(hook).toContain("type: 'publish.direct'");
    expect(hook).not.toContain("type: 'draft.create'");
  });
  it('resets open tabs and filters returned records on a shop or authority transition', () => {
    expect(catalog.replace(/\s+/g, '')).toContain(
      '<CatalogWorkspacekey={JSON.stringify([scope.shopId,principal.businessId,principal.employeeId,principal.role,[...principal.permissions].sort(),])}shopId={scope.shopId}',
    );
    const compactHook = hook.replace(/\s+/g, '');
    expect(hook).toContain(
      '${session.state.session.principal.businessId}:${session.state.session.principal.employeeId}',
    );
    expect(compactHook).toContain(
      'JSON.stringify([namespace,session.state.session.principal.role,[...session.state.session.principal.permissions].sort(),])',
    );
    expect(compactHook).toContain("[...catalogQueryKey(shopId),'workspace',authority]");
    expect(compactHook).toContain(
      "queryKey:['admin','catalog',shopId,'advanced',version,authority]",
    );
    expect(hook).toContain('result.products.filter((x) => x.shopId === shopId)');
    expect(hook).toContain('result.categories.filter((x) => x.shopId === shopId)');
    expect(hook).toContain('result.drafts.filter((x) => x.shopId === shopId)');
  });
  it('uses the editor snapshot version rather than the newest cached version for writes', () => {
    expect(catalog).toContain('expectedVersion: tab.version');
    expect(hook).toContain('expectedVersion,');
  });
  it('guards dirty open tabs, external navigation and pending publication', () => {
    expect(catalog).toContain('dirtyIds.current.has(id)');
    expect(catalog).toContain('dirtyIds.current.size');
    expect(catalog).toContain('hasUnsavedDrafts()');
    expect(catalog).toContain("document.addEventListener('click', intercept, true)");
    expect(catalog).toContain("window.addEventListener('popstate', onPopstate, true)");
    expect(catalog).toContain("window.addEventListener('beforeunload', beforeUnload)");
    expect(catalog).toContain('if (pendingRef.current) return;');
  });
});
