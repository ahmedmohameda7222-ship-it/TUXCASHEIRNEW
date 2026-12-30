import { expect, test } from '@playwright/test';
import { expectPendingFixtureEndDay } from './end-day-fixture-ack';
import {
  DRAFT_DATABASE,
  seedBrowserFallback,
  waitForActiveShell,
} from './worker-system-color-test-helpers';

test('End Day cannot close over a concurrent draft in another browser tab', async ({
  page,
  context,
}) => {
  await context.route('**/*', (route) =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
  );
  await seedBrowserFallback(page);
  await page.goto('/');
  await page.getByLabel('Enter PIN to Start Day').fill('1234');
  await page.getByRole('button', { name: 'Start Day' }).click();
  await page.waitForFunction(
    () => document.querySelector('.welcome-action,[aria-label="Operations"]') !== null,
  );
  if (await page.locator('.welcome-action').isVisible())
    await page.locator('.welcome-action').click();
  await waitForActiveShell(page);

  const other = await context.newPage();
  await other.goto('/');
  await other.waitForFunction(() =>
    Boolean(
      document.querySelector('.welcome-action,[aria-label="Operations"]') ||
      document.body.textContent?.includes('Continue existing day') ||
      document.querySelector('input[type=password]'),
    ),
  );
  const pin = other.getByLabel(/Enter PIN to (Sign In|Start Day)/);
  if (await pin.isVisible()) {
    await pin.fill('1234');
    await other.getByRole('button', { name: /Sign In|Start Day/ }).click();
  }
  const continueDay = other.getByRole('button', { name: /Continue existing day/i });
  if (await continueDay.isVisible()) await continueDay.click();
  if (await other.locator('.welcome-action').isVisible())
    await other.locator('.welcome-action').click();
  await waitForActiveShell(other);
  expect(await other.evaluate(() => Boolean(navigator.locks))).toBe(true);
  await page.getByRole('button', { name: /Demo Worker One/ }).click();
  await page.getByRole('menuitem', { name: 'End Day' }).click();
  const dialog = page.getByRole('dialog', { name: 'End Day' });
  await dialog.getByLabel('Actual Cash').fill('0');
  await dialog.getByRole('button', { name: 'Reveal Reconciliation' }).click();
  await expect(dialog.getByText('Final Closing Summary')).toBeVisible();

  // Hold the real cross-tab command lock. The other tab's cart save must queue
  // before the reconciliation close command, rather than bypassing it.
  await other.evaluate(async () => {
    await new Promise<void>((ready) => {
      void navigator.locks.request('tux-operations-local-command', async () => {
        await new Promise<void>((release) => {
          (window as unknown as { releaseTuxFixture?: () => void }).releaseTuxFixture = release;
          ready();
        });
      });
    });
  });
  await other.getByRole('button', { name: 'Add one Single Smashed Patty' }).click();
  await expect
    .poll(() =>
      other.evaluate(
        async () =>
          (await navigator.locks.query()).pending?.some(
            (lock) => lock.name === 'tux-operations-local-command',
          ) ?? false,
      ),
    )
    .toBe(true);
  await dialog.getByRole('button', { name: 'Close Business Day' }).click();
  await expect
    .poll(() =>
      other.evaluate(
        async () =>
          (await navigator.locks.query()).pending?.filter(
            (lock) => lock.name === 'tux-operations-local-command',
          ).length ?? 0,
      ),
    )
    .toBeGreaterThanOrEqual(2);
  await other.evaluate(() =>
    (window as unknown as { releaseTuxFixture?: () => void }).releaseTuxFixture?.(),
  );
  await expect(dialog.getByRole('alert')).toContainText(
    'unfinished orders in another local workspace',
  );
  const drafts = await other.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(name);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const rows = await new Promise<{ lines: unknown[] }[]>((resolve, reject) => {
      const r = db.transaction('drafts').objectStore('drafts').getAll();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    db.close();
    return rows;
  }, DRAFT_DATABASE);
  expect(drafts.some((draft) => draft.lines.length === 1)).toBe(true);
  await other.close();

  // The original tab has gone away, so the operator can explicitly review
  // and discard the abandoned scope instead of being permanently locked out.
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: /Demo Worker One/ }).click();
  await page.getByRole('menuitem', { name: 'End Day' }).click();
  await expect(
    dialog.getByRole('heading', { name: 'Unfinished orders in another workspace' }),
  ).toBeVisible();
  await expect(dialog.getByText('1× Single Smashed Patty')).toBeVisible();
  await dialog.getByRole('button', { name: 'Review discard' }).click();
  await expect(
    dialog.getByText('Permanently discard this unfinished draft?', { exact: false }),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Keep draft' }).click();
  await expect(dialog.getByText('1× Single Smashed Patty')).toBeVisible();
  await dialog.getByRole('button', { name: 'Review discard' }).click();
  await dialog.getByRole('button', { name: 'Confirm discard' }).click();
  await expect(dialog.getByLabel('Actual Cash')).toBeVisible();
  await dialog.getByLabel('Actual Cash').fill('0');
  await dialog.getByRole('button', { name: 'Reveal Reconciliation' }).click();
  await expect(dialog.getByText('Final Closing Summary')).toBeVisible();
  await page.route('**/api/operations-sync', (route) =>
    route.fulfill({ status: 503, json: { error: 'fixture_offline' } }),
  );
  await dialog.getByRole('button', { name: 'Close Business Day' }).click();
  await expect(dialog.getByRole('heading', { name: 'End Day saved on this device' })).toBeVisible();
  await expectPendingFixtureEndDay(page);
});
