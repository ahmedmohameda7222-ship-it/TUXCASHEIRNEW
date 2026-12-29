import { expect, test } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import catalog from '../menu/fixtures/approved-v14-catalog.json';

// Find the actual lazily imported SDK chunk in the built Vite application rather
// than stubbing account state or assuming a particular content hash.
function authChunk() {
  const dir = resolve('apps/menu/dist/assets');
  const chunks = readdirSync(dir).filter(
    (name) =>
      name.endsWith('.js') && readFileSync(resolve(dir, name), 'utf8').includes('AuthApiError'),
  );
  expect(chunks).toHaveLength(1);
  return `**/assets/${chunks[0]}`;
}
for (const failure of [false, true]) {
  test(`configured account shows loading instead of unavailable while SDK ${failure ? 'fails' : 'loads'}`, async ({
    page,
  }) => {
    await page.route(/^https:\/\//, (route) => route.abort());
    await page.route('https://catalog.test/functions/v1/catalog-public**', (route) =>
      route.fulfill({ json: catalog, headers: { 'access-control-allow-origin': '*' } }),
    );
    let release!: () => void;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    let requested = false;
    await page.route(authChunk(), async (route) => {
      requested = true;
      await gate;
      if (failure) return route.abort();
      return route.continue();
    });
    await page.goto('/account', { waitUntil: 'domcontentloaded' });
    try {
      await expect.poll(() => requested).toBe(true);
      await expect(
        page.getByRole('status').filter({ hasText: 'Checking your account…' }),
      ).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Accounts are currently unavailable' }),
      ).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toHaveCount(0);
    } finally {
      release();
    }
    if (failure) {
      await expect(page.getByRole('alert')).toContainText(
        'Could not initialize customer accounts.',
      );
      await expect(
        page.getByRole('status').filter({ hasText: 'Checking your account…' }),
      ).toHaveCount(0);
      await page.getByRole('link', { name: 'Continue as guest' }).click();
      await expect(page.getByRole('heading', { name: 'Our menu', exact: false })).toBeVisible();
    } else await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  });
}
