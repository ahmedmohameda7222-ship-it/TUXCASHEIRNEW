import { expect, test } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

const product = '352b11c1-16be-5ef3-99fc-f7f4e597d75d';
const catalogUrl = 'https://catalog.test/functions/v1/catalog-public';
const ordersUrl = 'https://orders.test/functions/v1/order-intake';
const cups = [
  { name: 'Cup BBQ', id: '751bd9ab-b47c-58c3-b032-a80105a5a278' },
  { name: 'Cup Ketchup', id: 'c4771f9c-b6bb-5daa-8b8b-d99295a59063' },
  { name: 'Cup Hot Sauce', id: '6974abcc-4d5c-59a1-92cd-b43702d7b8a0' },
  { name: 'Cup Sweet Chili', id: '9c46c637-d2ec-50ac-991a-8410ff6eb8c6' },
];
const extraCategory = 'c55b48e4-4dec-5cfc-a179-ab93a911542b';
const template = catalog.products.find((item) => item.categoryId === extraCategory)!;
const fixtureExtras = cups.map((cup, index) => ({
  ...template,
  ...cup,
  slug: cup.name.toLowerCase().replaceAll(' ', '-'),
  priceMinor: 2000,
  imageUrl: null,
  active: true,
  soldOut: false,
  sortOrder: 100 + index,
}));
const modifiers = cups.map((cup, index) => ({
  id: `82000000-0000-4000-8000-00000000000${index + 1}`,
  name: cup.name,
  standaloneProductId: cup.id,
  priceMinor: 2000,
  active: true,
  sortOrder: 100 + index,
}));
const unrelated = {
  id: '82000000-0000-4000-8000-000000000009',
  name: 'Fresh direct extra',
  standaloneProductId: null,
  priceMinor: 1500,
  active: true,
  sortOrder: 109,
};
const addedModifiers = [...modifiers, unrelated];
const published = {
  ...catalog,
  revision: 'e'.repeat(64),
  products: [...catalog.products, ...fixtureExtras],
  modifiers: [...catalog.modifiers, ...addedModifiers],
  productModifierLinks: [
    ...catalog.productModifierLinks,
    ...addedModifiers.map((modifier) => ({
      productId: product,
      modifierId: modifier.id,
      maxQuantity: null,
      sortOrder: modifier.sortOrder,
    })),
  ],
};
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type,authorization',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};

for (const width of [390, 1440]) {
  test(`all cup sauces appear only in Sauces, keep existing prices and identities at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const payloads: unknown[] = [];
    await page.route(/^https:\/\//, (route) => route.abort());
    await page.route(`${catalogUrl}**`, (route) =>
      route.fulfill({ json: published, headers: cors }),
    );
    await page.route(`${ordersUrl}**`, async (route) => {
      if (route.request().method() === 'OPTIONS')
        return route.fulfill({ status: 204, headers: cors });
      payloads.push(route.request().postDataJSON());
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
    await page.locator(`[data-product="${product}"]`).click();
    const detail = page.getByRole('dialog', { name: 'TUXIFY Double' });
    const sauces = detail
      .locator('.extras-group')
      .filter({ has: page.getByRole('heading', { name: 'Sauces', exact: true }) });
    const others = detail
      .locator('.extras-group')
      .filter({ has: page.getByRole('heading', { name: 'Other extras', exact: true }) });
    for (const cup of cups) {
      const row = sauces
        .locator('.mod-option')
        .filter({ has: page.getByText(cup.name, { exact: true }) });
      await expect(row).toHaveCount(1);
      await expect(row).toContainText('EGP 20');
      await expect(
        others.locator('.mod-option').filter({ has: page.getByText(cup.name, { exact: true }) }),
      ).toHaveCount(0);
    }
    await expect(
      others.getByRole('button', { name: 'Increase Fresh direct extra quantity' }),
    ).toHaveCount(1);
    await sauces
      .locator('.mod-option')
      .filter({ has: page.getByText('Cup BBQ', { exact: true }) })
      .getByRole('button', { name: /^Increase .* quantity$/ })
      .click();
    await sauces
      .locator('.mod-option')
      .filter({ has: page.getByText('Cup Sweet Chili', { exact: true }) })
      .getByRole('button', { name: /^Increase .* quantity$/ })
      .click();
    await sauces.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`cup-sauces-${width}.png`) });
    await detail.getByRole('button', { name: /^Add ·/ }).click();
    if (width <= 900) await page.getByRole('button', { name: 'View bag' }).click();
    else await page.getByRole('button', { name: 'Cart', exact: true }).click();
    const bag = page.getByRole('dialog', { name: 'Your bag' });
    await expect(bag.getByText('Cup BBQ', { exact: false })).toBeVisible();
    await expect(bag.getByText('Cup Sweet Chili', { exact: false })).toBeVisible();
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
        { productId: product, quantity: 1, addonProductIds: [cups[0]!.id, cups[3]!.id].sort() },
      ],
      quotedTotalMinor: 22000,
      paymentAllocations: [{ method: 'CASH', amountMinor: 22000 }],
    });
  });
}
