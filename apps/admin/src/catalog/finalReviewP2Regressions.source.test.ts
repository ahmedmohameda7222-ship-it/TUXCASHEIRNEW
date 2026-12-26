import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

describe('Plan 2 final P2 review regressions', () => {
  it('lets the publish page select every open draft instead of hard-binding draftPreviews[0]', () => {
    const publishReview = source('./PublishReviewPage.tsx');

    expect(publishReview).not.toContain('const preview = data?.draftPreviews[0]');
    expect(publishReview).toContain('Changes to review');
    expect(publishReview).toMatch(/draftPreviews\.map\(/);
  });

  it('includes advanced catalog relations in publish-preview change reporting', () => {
    const contracts = source('../../../../packages/admin-contracts/src/catalog.ts');
    const catalogService = source('../../server/catalog/catalogService.ts');

    expect(contracts).toContain('changedRelationCounts');
    expect(catalogService).toContain("'productModifierLinks'");
    expect(catalogService).toContain("'comboBeverageOptions'");
    expect(catalogService).toContain("'recipeLines'");
    expect(catalogService).toContain('changedRelationCounts');
  });

  it('keeps canonical snapshot and version isolated for independently edited tabs', () => {
    const page = source('./CatalogPage.tsx');
    expect(page).toContain('value: product');
    expect(page).toContain('bundle: catalog.advancedBundle!');
    expect(page).toContain('version: workspace.currentPublishVersion');
    expect(page).toContain('expectedVersion: tab.version');
  });

  it('retains the trusted reason-code CAS contract after retiring Settings editor', () => {
    const contracts = source('../../../../packages/admin-contracts/src/settings.ts');
    expect(contracts).toContain('expectedVersion: number | null');
  });
});
