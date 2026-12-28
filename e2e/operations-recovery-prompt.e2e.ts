import { expect, test } from '@playwright/test';

test('recovered same-day history only offers explicit closing before 06:00 Cairo', async ({
  page,
}, info) => {
  test.skip(info.project.name === 'touch-mobile-browser-fallback');
  await page.clock.setFixedTime(new Date('2026-12-28T03:59:59Z'));
  await page.addInitScript(() => {
    Object.defineProperty(window, 'tuxDesktop', {
      value: {
        session: {
          getState: async () => ({
            ok: true,
            value: {
              status: 'ACTIVE',
              shopId: '10000000-0000-4000-8000-000000000001',
              businessDayId: '20000000-0000-4000-8000-000000000001',
              businessDayStartedAt: '2026-12-28T00:46:03Z',
              recoveryOnly: true,
              operator: {
                id: '30000000-0000-4000-8000-000000000001',
                displayName: 'Fixture Worker',
              },
            },
          }),
        },
      },
    });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Day needs closing' })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'End existing day & start new day' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue existing day' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Create new day' })).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('recovery-only-before-cutoff.png') });
  await page.clock.setFixedTime(new Date('2026-12-28T04:00:00Z'));
  await expect(page.getByRole('heading', { name: 'Previous day is still open' })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'End previous day & start new day' }),
  ).toBeVisible();
  await expect(page.getByRole('status')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('recovery-only-after-cutoff.png') });
});
