import { expect, test } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';
const catalogUrl = 'https://catalog.test/functions/v1/catalog-public';
const ordersUrl = 'https://orders.test/functions/v1/order-intake';
const trackingToken = 'a'.repeat(64);
const requestId = '90000000-0000-4000-8000-000000000001';
for (const width of [1440, 768, 390, 360, 320]) {
  test(`approved V14 actual React customer flow ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const payloads: unknown[] = [];
    let status = 'PREPARING';
    const errors: string[] = [];
    let external = 0;
    page.on('pageerror', (error) => errors.push(String(error)));
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type,authorization',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
    };
    await page.route(/^https:\/\//, async (route) => {
      external++;
      await route.abort();
    });
    await page.route(`${catalogUrl}**`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: cors,
        body: JSON.stringify(catalog),
      });
    });
    await page.route(`${ordersUrl}**`, async (route) => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: cors });
        return;
      }
      const body = route.request().postDataJSON();
      if (body.action === 'TRACK_ORDER') {
        expect(body).toEqual({ action: 'TRACK_ORDER', trackingToken });
        expect(route.request().url()).toBe(ordersUrl);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({
            schemaVersion: 1,
            orderNumber: 'ON-1',
            status,
            updatedAt: new Date().toISOString(),
          }),
        });
      } else {
        payloads.push(body);
        expect(route.request().headers().authorization).toBeUndefined();
        await route.fulfill({
          status: 202,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({
            schemaVersion: 1,
            requestId,
            status: 'PENDING',
            orderNumber: 'ON-1',
            trackingToken,
          }),
        });
      }
    });
    const started = Date.now();
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Menu highlights' })).toBeVisible();
    const rail = page.locator('.feature-grid');
    const x = await rail.evaluate((el) => el.scrollLeft);
    await expect.poll(() => rail.evaluate((el) => el.scrollLeft)).toBeGreaterThan(x);
    await expect(page.getByText('Best seller', { exact: true })).toHaveCount(0);
    await expect(page.locator('.brand-hero')).toHaveCSS('background-image', /double-tuxify/);
    await expect(page.getByRole('img', { name: 'TUX food caravan' })).toBeVisible();
    const buttons = await page
      .locator('.store-actions a')
      .evaluateAll((elements) =>
        elements.map((el) => Math.round(el.getBoundingClientRect().height)),
      );
    expect(buttons).toEqual([46, 46]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({ path: info.outputPath(`v14-${width}-01-home.png`), fullPage: true });
    const navigationStart = Date.now();
    await page.getByRole('link', { name: 'Explore our menu' }).click();
    await expect(page).toHaveURL(/\/menu$/);
    expect(Date.now() - navigationStart).toBeLessThan(1000);
    await expect(page.getByRole('heading', { name: 'Our menu' })).toBeVisible();
    await expect(page.locator('.menu-heading')).toHaveText('Our menu');
    await expect(page.locator('.menu-heading a')).toHaveCount(0);
    expect(Date.now() - started).toBeLessThan(15000);
    await expect(page.getByText('Delivery currently unavailable', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'View bag' })).toHaveCount(0);
    await expect(page.locator('.product:not(:disabled)').first()).toBeVisible();
    await page.screenshot({ path: info.outputPath(`v14-${width}-02-menu.png`) });
    await page.getByRole('searchbox', { name: 'Search menu' }).fill('TUXIFY Double');
    const card = page.locator('[data-product="352b11c1-16be-5ef3-99fc-f7f4e597d75d"]');
    await expect(card).toBeVisible();
    await card.click();
    const detail = page.getByRole('dialog', { name: 'TUXIFY Double' });
    await expect(detail).toBeVisible();
    if (width <= 620) expect(Math.round((await detail.boundingBox())!.width)).toBe(width);
    await expect(detail.locator('.product-picture img')).toHaveCSS('object-fit', 'contain');
    await expect(detail.locator('.extras-group')).toHaveCount(3);
    await expect(detail.getByRole('button', { name: /^Increase .* quantity$/ })).toHaveCount(13);
    await page.screenshot({ path: info.outputPath(`v14-${width}-03-detail.png`) });
    await detail.getByRole('button', { name: 'Increase Extra Smashed Patty quantity' }).click();
    await detail.getByRole('button', { name: 'Increase quantity' }).click();
    await detail.getByRole('button', { name: 'Add · EGP 480' }).click();
    if (width <= 900) await page.getByRole('button', { name: 'View bag' }).click();
    else await page.getByRole('button', { name: 'Cart', exact: true }).click();
    const bag = page.getByRole('dialog', { name: 'Your bag' });
    await expect(bag).toBeVisible();
    await expect(bag.getByText('TUXIFY Double', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`v14-${width}-04-bag.png`) });
    await bag.getByRole('button', { name: /^Checkout ·/ }).click();
    const checkout = page.getByRole('dialog', { name: 'Checkout' });
    await expect(checkout).toBeVisible();
    await checkout.getByLabel('Your name').fill('Fixture customer');
    await checkout.getByLabel('Contact number').fill('01000000000');
    await checkout.getByRole('button', { name: 'Split payment' }).click();
    await checkout.getByLabel('Cash amount (EGP)').fill('200');
    await checkout.getByLabel('InstaPay amount (EGP)').fill('280');
    await page.screenshot({ path: info.outputPath(`v14-${width}-05-checkout.png`) });
    await checkout.getByRole('button', { name: /^Place order ·/ }).click();
    await expect(page.getByRole('heading', { name: 'Order received' })).toBeVisible();
    await expect(page.getByText('ON-1', { exact: true })).toBeVisible();
    expect(payloads).toHaveLength(1);
    const payload = payloads[0] as {
      paymentPreference: string;
      items: { productId: string; quantity: number; addonProductIds: string[] }[];
    };
    expect(payload.paymentPreference).toBe('MIXED');
    expect(payload.items[0]).toMatchObject({
      productId: '352b11c1-16be-5ef3-99fc-f7f4e597d75d',
      quantity: 2,
      addonProductIds: ['71712668-776b-5abc-a067-23581a97b46a'],
    });
    await page.getByRole('button', { name: 'Track your order' }).click();
    await expect(page.getByText('Approved · Preparing', { exact: true }).first()).toBeVisible();
    status = 'READY_FOR_PICKUP';
    await page.getByRole('button', { name: 'Refresh status' }).click();
    await expect(page.getByText('Ready for pickup', { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: info.outputPath(`v14-${width}-06-tracking.png`) });
    expect(errors).toEqual([]);
    expect(external).toBe(0);
  });
}
