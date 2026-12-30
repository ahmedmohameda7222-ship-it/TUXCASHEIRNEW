import { expect, test } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

for (const width of [320, 390, 768, 1440]) {
  test(`bag is content-sized and long bag remains scrollable at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await page.route(/^https:\/\//, (route) => route.abort());
    await page.route('https://catalog.test/functions/v1/catalog-public**', (route) =>
      route.fulfill({ json: catalog, headers: { 'access-control-allow-origin': '*' } }),
    );
    await page.goto('/menu');
    const search = page.getByRole('searchbox', { name: 'Search menu' });
    const add = async (name: string) => {
      await search.fill(name);
      const item = catalog.products.find((product) => product.name === name);
      expect(item).toBeDefined();
      await page.locator(`[data-product="${item!.id}"]`).click({ timeout: 5000 });
      const product = page.getByRole('dialog');
      await expect(product).toBeVisible();
      await product.getByRole('button', { name: /^Add ·/ }).click();
      await expect(product).toHaveCount(0); // durable add completed; underlying search is no longer inert
    };
    const open = async () => {
      if (width <= 900) await page.getByRole('button', { name: 'View bag' }).click();
      else await page.getByRole('button', { name: 'Cart', exact: true }).click();
      return page.getByRole('dialog', { name: 'Your bag' });
    };
    await add('TUXIFY Double');
    let bag = await open();
    await expect(bag.locator('.v14-cart-line')).toHaveCount(1);
    await expect(bag.getByRole('button', { name: 'Clear bag', exact: true })).toBeVisible();
    await expect(bag.getByRole('button', { name: 'Clear previous attempt' })).toHaveCount(0);
    const image = bag.locator('.bag-line-photo img');
    await expect(image).toBeVisible();
    await expect
      .poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
      .toBe(true);
    await expect(
      bag.getByRole('button', { name: 'Edit product', exact: true }).locator('svg'),
    ).toHaveCount(1);
    await expect(
      bag.getByRole('button', { name: 'Remove TUXIFY Double' }).locator('svg'),
    ).toHaveCount(1);
    const actions = bag.locator('.v14-cart-line-actions button');
    await expect(actions).toHaveCount(4);
    for (const action of await actions.all()) {
      await expect(action).toBeInViewport();
      const box = (await action.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
    }
    if (width === 320) {
      const rows = await actions.evaluateAll((elements) =>
        elements.map((element) => Math.round(element.getBoundingClientRect().top)),
      );
      expect(new Set(rows).size).toBe(1);
    }
    await expect(bag.getByRole('button', { name: /^Checkout ·/ })).toBeInViewport();
    const small = (await bag.boundingBox())!;
    console.log('ONE_ITEM_BAG_HEIGHT', width, small.height);
    await page.screenshot({ path: info.outputPath(`bag-one-${width}.png`) });
    expect(small.height).toBeLessThan(450);
    await bag.getByRole('button', { name: 'Close cart' }).click();
    for (const name of [
      'Classic Hawawshi',
      'Triple Smashed Patty',
      'Tux Quatro Smashed Patty',
      'Cheese Fries',
      'Chili Fries',
      'TUX Fries',
      'Doppy Fries',
      'Single Smashed Patty',
      'Double Smashed Patty',
    ])
      await add(name);
    bag = await open();
    await expect(bag.locator('.v14-cart-line')).toHaveCount(10);
    const body = bag.locator('.v14-cart-body');
    expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await expect(bag.getByRole('button', { name: /^Checkout ·/ })).toBeInViewport();
    await body.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(bag.getByRole('button', { name: 'Remove Double Smashed Patty' })).toBeInViewport();
    await expect(bag.getByRole('button', { name: /^Checkout ·/ })).toBeInViewport();
    await page.screenshot({ path: info.outputPath(`bag-long-${width}.png`) });
    await bag.getByRole('button', { name: /^Checkout ·/ }).click();
    await expect(page.getByRole('dialog', { name: 'Checkout' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Place order ·/ })).toBeInViewport();
    const checkout = page.getByRole('dialog', { name: 'Checkout' });
    await checkout.getByRole('button', { name: 'Split payment', exact: true }).click();
    const scrollingBody = checkout.locator('.v14-cart-body');
    await scrollingBody.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const total = checkout.locator('.v14-cart-total').last();
    const [totalBox, footerBox] = await Promise.all([
      total.boundingBox(),
      checkout.locator('.v14-cart-footer').boundingBox(),
    ]);
    expect(totalBox).not.toBeNull();
    expect(footerBox).not.toBeNull();
    expect(totalBox!.y + totalBox!.height).toBeLessThanOrEqual(footerBox!.y);
    await expect(page.getByRole('button', { name: /^Place order ·/ })).toBeInViewport();
    await page.screenshot({ path: info.outputPath(`checkout-total-${width}.png`) });
  });
}
