import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const catalogRoot = import.meta.dirname;

function source(file: string): string {
  return readFileSync(resolve(catalogRoot, file), 'utf8');
}

describe('Catalog Round 2 presentation contract', () => {
  it('keeps engineering vocabulary and raw identifiers out of primary catalog UI', () => {
    const catalog = source('CatalogPage.tsx');
    const publish = source('PublishReviewPage.tsx');

    expect(catalog).not.toMatch(/Live version|Base v|draft\.id\.slice/);
    expect(publish).not.toMatch(
      /Canonical state|Draft r|Draft base version|Current catalog version|trusted draft|canonical Operations|Durable jobs|Target base version|lastError/,
    );
  });

  it('uses guarded client-side recovery navigation and no duplicate product history controls', () => {
    expect(source('ProductEditor.tsx')).not.toContain('/catalog/products/publishing');
    expect(source('CatalogPage.tsx')).toContain('document.addEventListener');
    expect(source('PublishReviewPage.tsx')).toContain('<Link');
    expect(source('PublishReviewPage.tsx')).not.toContain('<VersionHistory');
    expect(source('PublishReviewPage.tsx')).not.toContain('<CatalogCopyPanel');
  });
});
