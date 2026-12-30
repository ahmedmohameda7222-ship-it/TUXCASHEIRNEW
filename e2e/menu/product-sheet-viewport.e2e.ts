import { expect, test } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

// A mobile product sheet must have an explicit usable viewport-height even if
// WebKit resolves the intrinsic height of a fixed dialog from its flex basis.
for (const viewport of [
  { width: 390, height: 664 },
  { width: 320, height: 480 },
]) {
  test(`product sheet remains usable on ${viewport.width}x${viewport.height}`, async ({
    page,
  }, info) => {
    await page.setViewportSize(viewport);
    await page.route('https://catalog.test/functions/v1/catalog-public**', (route) =>
      route.fulfill({
        json: catalog,
        headers: { 'access-control-allow-origin': '*' },
      }),
    );
    await page.goto('/menu');
    // The short and long products exercise both intrinsic sizing and inner overflow.
    for (const product of ['Water', 'TUXIFY Double']) {
      await page.getByRole('searchbox', { name: 'Search menu' }).fill(product);
      await page.getByRole('button', { name: new RegExp(`^${product},`) }).click();
      const dialog = page.getByRole('dialog', { name: product });
      await expect(dialog).toBeVisible();
      const geometry = await dialog.evaluate((el) => {
        const body = el.querySelector('.menu-modal-body')!;
        const head = el.querySelector('.menu-modal-head')!;
        const foot = el.querySelector('.menu-modal-foot')!;
        return {
          height: el.getBoundingClientRect().height,
          top: el.getBoundingClientRect().top,
          bottom: foot.getBoundingClientRect().bottom,
          headBottom: head.getBoundingClientRect().bottom,
          bodyHeight: body.clientHeight,
          scrollHeight: body.scrollHeight,
        };
      });
      expect(geometry.height).toBeGreaterThanOrEqual(viewport.height * 0.9);
      expect(geometry.top).toBeGreaterThanOrEqual(0);
      expect(geometry.bottom).toBeLessThanOrEqual(viewport.height + 1);
      expect(geometry.bodyHeight).toBeGreaterThan(200);
      await expect(dialog.getByRole('button', { name: /^Add ·/ })).toBeVisible();
      if (product === 'TUXIFY Double') {
        expect(geometry.scrollHeight).toBeGreaterThan(geometry.bodyHeight);
        await dialog
          .getByRole('button', { name: /^Increase .* quantity$/ })
          .last()
          .click();
        await expect(dialog.getByRole('button', { name: /^Add ·/ })).toBeInViewport();
      }
      await page.screenshot({ path: info.outputPath(`${viewport.width}-${product}.png`) });
      await dialog.getByRole('button', { name: 'Close dialog' }).click();
    }
  });
}
