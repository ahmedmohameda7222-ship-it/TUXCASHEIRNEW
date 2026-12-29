import { expect, test } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

for (const width of [320, 390, 1440]) {
  test(`public legal pages and homepage work at ${width}px`, async ({ page }, info) => {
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
    await expect(footer.getByRole('link', { name: 'Privacy policy', exact: true })).toBeVisible();
    await expect(footer.getByRole('link', { name: 'Terms of service', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await footer.getByRole('link', { name: 'Terms of service', exact: true }).click();
    await expect(page).toHaveURL(/\/terms$/);
    await expect(
      page.getByRole('heading', { name: 'Terms of service', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Orders and availability' })).toBeVisible();
    await expect(
      page.getByText('This online menu is operated by TUX Burger.', { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByText('reviews cancellation and refund requests individually', { exact: false }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'tuxegypt@outlook.com' })).toHaveAttribute(
      'href',
      'mailto:tuxegypt@outlook.com',
    );
    const notice = page.locator('main');
    const copy = await notice.innerText();
    expect(copy.trim().split(/\s+/).length).toBeLessThan(300);
    expect(copy).not.toMatch(/[\u0600-\u06ff]/u);
    expect(copy).toContain('preparation has begun');
    expect(copy).toContain('does not collect payment online');
    expect(copy).toContain('consumer rights');
    expect(copy).toContain('wrong or defective');
    await expect(notice.getByRole('link', { name: 'Consumer Protection Agency' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({ path: info.outputPath(`terms-${width}.png`), fullPage: true });
    await page.reload();
    await expect(
      page.getByRole('heading', { name: 'Terms of service', exact: true }),
    ).toBeVisible();
    await page.locator('main').getByRole('link', { name: 'Privacy policy', exact: true }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.getByRole('heading', { name: 'Privacy policy', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'TUX home' }).click();
    await expect(page).toHaveURL(/\/$/);
    expect(unexpected).toEqual([]);
  });
}

test('direct terms route stays readable during catalog outage', async ({ page }) => {
  await page.route(/^https:\/\//, async (route) => route.abort());
  await page.goto('/terms');
  await expect(page.getByRole('heading', { name: 'Terms of service', exact: true })).toBeVisible();
  await expect(page.locator('.catalog-banner')).toHaveCount(0);
});
