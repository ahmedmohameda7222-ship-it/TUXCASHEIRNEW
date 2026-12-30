import { expect, test } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';
const catalogUrl = 'https://catalog.test/functions/v1/catalog-public';
const ordersUrl = 'https://orders.test/functions/v1/order-intake';
const product = '352b11c1-16be-5ef3-99fc-f7f4e597d75d';
const direct = '82000000-0000-4000-8000-000000000001';
const directName = 'Fresh direct extra';
const published = {
  ...catalog,
  revision: 'e'.repeat(64),
  modifiers: [
    ...catalog.modifiers,
    {
      id: direct,
      name: directName,
      priceMinor: 1500,
      standaloneProductId: null,
      active: true,
      sortOrder: 99,
    },
  ],
  productModifierLinks: [
    ...catalog.productModifierLinks,
    { productId: product, modifierId: direct, maxQuantity: null, sortOrder: 99 },
  ],
};
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type,authorization',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
test('new published direct extra renders and checkout sends exact modifier identity alongside legacy addon', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const payloads: unknown[] = [];
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.route(`${catalogUrl}**`, (route) => route.fulfill({ json: published, headers: cors }));
  await page.route(`${ordersUrl}**`, async (route) => {
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: cors });
    const body = route.request().postDataJSON();
    if (body.action === 'TRACK_ORDER')
      return route.fulfill({
        json: {
          schemaVersion: 1,
          orderNumber: 'ON-42',
          status: 'SUBMITTED',
          updatedAt: new Date().toISOString(),
        },
        headers: cors,
      });
    payloads.push(body);
    return route.fulfill({
      status: 202,
      json: {
        schemaVersion: 1,
        requestId: '90000000-0000-4000-8000-000000000001',
        status: 'PENDING',
        orderNumber: 'ON-42',
        trackingToken: 'a'.repeat(64),
      },
      headers: cors,
    });
  });
  await page.goto('/menu');
  await page.getByRole('searchbox', { name: 'Search menu' }).fill('TUXIFY Double');
  await page.locator(`[data-product="${product}"]`).click();
  const detail = page.getByRole('dialog', { name: 'TUXIFY Double' });
  await expect(detail).toBeVisible();
  await page.screenshot({ path: info.outputPath('direct-extras-detail.png') });
  await expect(detail.getByRole('button', { name: `Increase ${directName} quantity` })).toBeVisible(
    {
      timeout: 3000,
    },
  );
  await detail.getByRole('button', { name: `Increase ${directName} quantity` }).click();
  await detail.getByRole('button', { name: 'Increase Extra Smashed Patty quantity' }).click();
  await detail.getByRole('button', { name: /^Add ·/ }).click();
  await page.getByRole('button', { name: 'View bag' }).click();
  const bag = page.getByRole('dialog', { name: 'Your bag' });
  await expect(bag.getByText(new RegExp(directName))).toBeVisible();
  await bag.getByRole('button', { name: /^Checkout ·/ }).click();
  const checkout = page.getByRole('dialog', { name: 'Checkout' });
  await checkout.getByLabel('Your name').fill('Fixture customer');
  await checkout.getByLabel('Contact number').fill('01000000000');
  await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
  await checkout.getByRole('button', { name: /^Place order ·/ }).click();
  await expect(page.getByRole('heading', { name: 'Order received' })).toBeVisible();
  expect(payloads).toHaveLength(1);
  expect(payloads[0]).toMatchObject({
    items: [
      {
        productId: product,
        quantity: 1,
        addonProductIds: ['71712668-776b-5abc-a067-23581a97b46a'],
        modifierSelections: [{ modifierId: direct, quantity: 1 }],
      },
    ],
    quotedTotalMinor: 25500,
    paymentAllocations: [{ method: 'CASH', amountMinor: 25500 }],
  });
});

test('direct extra is not global, offline retains visible choice, removal on reconnect blocks stale checkout', async ({
  page,
  context,
}) => {
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 844 });
  let snapshot = published,
    reads = 0,
    posts = 0;
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.route(`${catalogUrl}**`, (route) => {
    reads++;
    return route.fulfill({ json: snapshot, headers: cors });
  });
  await page.route(`${ordersUrl}**`, (route) => {
    if (route.request().method() === 'POST') posts++;
    return route.abort();
  });
  await page.goto('/menu');
  const search = page.getByRole('searchbox', { name: 'Search menu' });
  await search.fill('TUXIFY Single');
  await page
    .locator('.product:not(:disabled)')
    .filter({ hasText: 'TUXIFY Single' })
    .first()
    .click();
  await expect(
    page
      .getByRole('dialog', { name: 'TUXIFY Single' })
      .getByRole('button', { name: `Increase ${directName} quantity` }),
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await search.fill('TUXIFY Double');
  await page.locator(`[data-product="${product}"]`).click();
  const detail = page.getByRole('dialog', { name: 'TUXIFY Double' });
  await detail.getByRole('button', { name: `Increase ${directName} quantity` }).click();
  await detail.getByRole('button', { name: /^Add ·/ }).click();
  await page.getByRole('button', { name: 'View bag' }).click();
  await page
    .getByRole('dialog', { name: 'Your bag' })
    .getByRole('button', { name: /^Checkout ·/ })
    .click();
  const checkout = page.getByRole('dialog', { name: 'Checkout' });
  await checkout.getByLabel('Your name').fill('Fixture customer');
  await checkout.getByLabel('Contact number').fill('01000000000');
  await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
  const place = checkout.getByRole('button', { name: /^Place order ·/ });
  await expect(place).toBeEnabled();
  await context.setOffline(true);
  await expect(place).toBeDisabled();
  const before = reads;
  await page.clock.fastForward(30_000);
  expect(reads).toBe(before);
  snapshot = {
    ...published,
    revision: 'f'.repeat(64),
    productModifierLinks: published.productModifierLinks.filter((l) => l.modifierId !== direct),
  };
  await context.setOffline(false);
  await expect.poll(() => reads).toBeGreaterThan(before);
  await expect(
    checkout.getByText(/A product or extra in your bag is no longer available/),
  ).toBeVisible();
  await expect(place).toBeDisabled();
  expect(posts).toBe(0);
});
