import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(resolve(repoRoot, 'apps/menu/vercel.json'), 'utf8'));

describe('Menu Vercel Git deployment policy', () => {
  it('allows Git deployments from main and disables every other branch, including slash-named branches', () => {
    expect(config.git?.deploymentEnabled).toEqual({
      '**': false,
      main: true,
    });
  });
  it('protects only exact account token callback routes and preserves SPA routing', () => {
    expect(config.headers.filter((rule) => rule.source !== '/(.*)')).toEqual(
      ['/account/email-action', '/account/google'].map((source) => ({
        source,
        headers: [
          { key: 'Cache-Control', value: 'no-store' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      })),
    );
    expect(config.rewrites).toEqual([{ source: '/(.*)', destination: '/index.html' }]);
  });
});
