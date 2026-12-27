import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const repositoryRoot = resolve(import.meta.dirname, '../../../..');

function source(relativePath: string): string {
  return readFileSync(resolve(repositoryRoot, relativePath), 'utf8');
}

describe('Admin Round 2 shared visual contract', () => {
  it('uses canonical TUX tokens without legacy Admin aliases', () => {
    const tokens = source('packages/ui/src/tokens.css');
    const adminStyles = [
      source('apps/admin/src/styles/index.css'),
      source('apps/admin/src/styles/hardening.css'),
      source('apps/admin/src/dashboard/homeDashboard.css'),
      source('apps/admin/src/inventory/inventory.css'),
    ].join('\n');

    expect(tokens).not.toMatch(/--admin-(?:touch-min|radius-card|content-max|nav-blur)/);
    expect(adminStyles).not.toMatch(
      /var\(--admin-(?:touch-min|radius-card|content-max|nav-blur|border|surface)/,
    );
  });

  it('keeps mobile navigation labels readable and tablet navigation labeled', () => {
    const styles = source('apps/admin/src/styles/index.css');

    expect(styles).toMatch(
      /\.admin-mobile-tabs__item\s*\{[^}]*font-size:\s*var\(--tux-font-size-xs\)/s,
    );
    expect(styles).toMatch(
      /@media \(min-width: 768px\)[\s\S]*?grid-template-columns:\s*(?:clamp\([^;]+\)|(?:2\d\d)px) minmax\(0, 1fr\)/,
    );
    // Expanded is the default, with labels; explicit owner collapse is the only icon-only mode.
    expect(styles).toMatch(/\.admin-sidebar__link span\s*\{\s*display:\s*inline;/);
    expect(styles).toMatch(
      /data-sidebar-collapsed='true'\][\s\S]*?\.admin-sidebar__link span\s*\{\s*display:\s*none;/,
    );
  });

  it('keeps panel and dialog arrival motion short and conditional on reduced-motion preference', () => {
    const overlay = source('apps/admin/src/styles/hardening.css');
    const panel = source('apps/admin/src/components/layout/ResponsiveMasterDetail.css');
    expect(overlay).toMatch(
      /@media \(prefers-reduced-motion: no-preference\)[\s\S]*?\.admin-dialog\[open\] \.admin-dialog__surface\s*\{[^}]*animation:[^;]*200ms/,
    );
    expect(panel).toMatch(
      /@media \(prefers-reduced-motion: no-preference\)[\s\S]*?\.admin-detail-panel__content[^}]*animation:[^;]*180ms/,
    );
  });
  it('uses a shared bottom-anchored phone sheet and full-screen form', () => {
    const hardening = source('apps/admin/src/styles/hardening.css');

    expect(hardening).toMatch(
      /\.admin-dialog\s*\{[^}]*margin:\s*auto auto 0;[^}]*width:\s*100%;[^}]*border-radius:\s*16px 16px 0 0/s,
    );
    expect(hardening).toMatch(
      /\.admin-dialog--fullscreen\s*\{[^}]*height:\s*var\(--admin-dialog-viewport-height, 100dvh\)/s,
    );
  });
});
