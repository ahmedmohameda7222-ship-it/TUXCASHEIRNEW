import { expect, test } from '@playwright/test';
import {
  enterActiveOrders,
  openSystemColorDialog,
  renderedSystemAccent,
  setWorkerAppearance,
} from './worker-system-color-test-helpers';

test('color settings show preview and presets with collapsed advanced controls, reachable actions and no clipping', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-browser-fallback');
  await enterActiveOrders(page);
  await page.setViewportSize({ width: 320, height: 640 });
  let dialog = await openSystemColorDialog(page, 'Demo Worker One');
  await page.screenshot({
    path: testInfo.outputPath('color-320-before-or-initial.png'),
    animations: 'disabled',
  });
  const advanced = dialog.getByRole('button', { name: 'Advanced settings' });
  await expect(advanced).toHaveAttribute('aria-expanded', 'false');
  await expect(dialog.getByLabel('HEX')).toHaveCount(0);
  await expect(dialog.getByLabel('Red')).toHaveCount(0);
  await expect(dialog.getByLabel('Visual picker')).toBeVisible();
  for (const theme of ['Light', 'Dark'] as const) {
    if (theme === 'Dark') {
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await setWorkerAppearance(page, 'Demo Worker One', theme);
      dialog = await openSystemColorDialog(page, 'Demo Worker One');
    }
    for (const width of [320, 360, 375, 390, 430, 768, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: width < 500 ? 640 : 800 });
      const box = await dialog.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      for (const name of [
        'Forest color',
        'Ocean color',
        'Advanced settings',
        'Reset to TUX default',
        'Cancel',
        'Save',
      ]) {
        const button = dialog.getByRole('button', { name, exact: true });
        await button.scrollIntoViewIfNeeded();
        await expect(button).toBeInViewport({ ratio: 0.95 });
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await dialog.locator('.system-color-dialog-body').evaluate((el) => {
        el.scrollTop = 0;
      });
      await page.screenshot({
        path: testInfo.outputPath(`color-${theme.toLowerCase()}-${width}.png`),
        animations: 'disabled',
      });
    }
  }
  await page.setViewportSize({ width: 320, height: 360 });
  const original = await renderedSystemAccent(page);
  await dialog.getByRole('button', { name: 'Ocean color', exact: true }).click();
  await expect.poll(() => renderedSystemAccent(page)).not.toBe(original);
  await advanced.click();
  await expect(advanced).toHaveAttribute('aria-expanded', 'true');
  await expect(dialog.getByLabel('HEX')).toHaveValue('#1E3A8A');
  await dialog.getByLabel('HEX').fill('#12');
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await expect(dialog.getByText('Enter a valid 3- or 6-digit HEX color.')).toBeVisible();
  await advanced.click();
  await expect(advanced).toHaveAttribute('aria-expanded', 'false');
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await advanced.click();
  await dialog.getByLabel('HEX').fill('#7E22CE');
  await expect(dialog.getByLabel('Red')).toHaveValue('126');
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await dialog.getByLabel('Blue').scrollIntoViewIfNeeded();
  await page.screenshot({
    path: testInfo.outputPath('color-advanced-short.png'),
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 640, height: 360 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await dialog.getByLabel('Blue').focus();
  await dialog.getByLabel('Blue').scrollIntoViewIfNeeded();
  await expect(dialog.getByLabel('Blue')).toBeInViewport({ ratio: 0.9 });
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeInViewport({
    ratio: 0.9,
  });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath('color-advanced-landscape-large-text.png'),
    animations: 'disabled',
  });
  await page.evaluate(() => {
    document.documentElement.style.removeProperty('font-size');
  });
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => renderedSystemAccent(page)).toBe(original);
});
