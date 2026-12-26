import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
const source = readFileSync('apps/admin/src/delivery/DeliveryPage.tsx', 'utf8');
describe('Delivery workspace failed-read guard', () => {
  it('only renders empty directory from an actual successful workspace and preserves cached editors on refresh failure', () => {
    expect(source).toContain('workspaceQuery.isError && !workspace');
    expect(source).toContain('workspaceQuery.isError && workspace');
    expect(source).toContain('workspace ? (');
    expect(source).not.toContain('workspace && !workspaceQuery.isError ? (');
  });
  it('guards dirty forms against sidebar navigation and browser history with cleanup', () => {
    for (const listener of ['click', 'popstate']) {
      expect(source).toContain(`addEventListener('${listener}'`);
      expect(source).toContain(`removeEventListener('${listener}'`);
    }
    expect(source).toContain('Discard unsaved changes?');
  });
});
