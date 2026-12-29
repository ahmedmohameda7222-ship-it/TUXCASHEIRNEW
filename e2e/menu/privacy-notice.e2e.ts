import { expect, test } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

for (const width of [320, 390, 1440]) {
  test(`public privacy notice is reachable from home and direct URL at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const unexpected: string[] = [];
    await page.route(/^https:\/\//, async (route) => {
      unexpected.push(route.request().url());
      await route.abort();
    });
    await page.route('https://catalog.test/functions/v1/catalog-public**', async (route) => {
      await route.fulfill({ json: catalog, headers: { 'access-control-allow-origin': '*' } });
    });
    await page.goto('/');
    const footer = page.locator('footer');
    await footer.getByRole('link', { name: 'Privacy policy', exact: true }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.getByRole('heading', { name: 'Privacy policy', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sign in with Google' })).toBeVisible();
    await expect(
      page.getByText('TUX Burger operates this website.', { exact: false }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'tuxegypt@outlook.com' })).toHaveAttribute(
      'href',
      'mailto:tuxegypt@outlook.com',
    );
    await expect(page.getByRole('heading', { name: 'Your privacy choices' })).toBeVisible();
    const notice = page.locator('main');
    const copy = await notice.innerText();
    expect(copy.trim().split(/\s+/).length).toBeLessThan(480);
    expect(copy).not.toMatch(/[\u0600-\u06ff]/u);
    for (const disclosure of [
      'Google account identifier',
      'Supabase',
      'Vercel',
      'Brevo',
      'Geoapify',
      'Gmail',
      'revoke',
      'deletion',
      'outside Egypt',
      'withdraw consent',
    ])
      expect(copy).toContain(disclosure);
    await expect(
      notice.getByRole('link', { name: 'Personal Data Protection Center' }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({ path: info.outputPath(`privacy-${width}.png`), fullPage: true });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Privacy policy', exact: true })).toBeVisible();
    await expect(footer.getByRole('link', { name: 'Privacy policy', exact: true })).toBeVisible();
    expect(unexpected).toEqual([]);
  });
}

// The notice is public information, not dependent on a functioning order catalog.
test('direct privacy URL remains readable if the catalog is unavailable', async ({ page }) => {
  await page.route(/^https:\/\//, async (route) => route.abort());
  await page.goto('/privacy');
  await expect(page.getByRole('heading', { name: 'Privacy policy', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'tuxegypt@outlook.com' })).toBeVisible();
  await expect(page.locator('.catalog-banner')).toHaveCount(0);
});
