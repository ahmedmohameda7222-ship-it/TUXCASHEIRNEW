import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockExternal, setupOperations } from './ui-redesign-visual-fixtures';
import { setWorkerAppearance, waitForActiveShell } from './worker-system-color-test-helpers';

const longName = /Double TUX Extra Cheese Family Burger/;

// Single suite runs all explicit viewport cases once, avoiding duplicated project work.
test('POS gives bilingual titles width without breaking price or controls', async ({
  browser,
  baseURL,
}, info) => {
  test.skip(info.project.name !== 'desktop-browser-fallback');
  if (!baseURL) throw new Error('Configured local fixture origin required');
  for (const { width, scale, dark } of [
    ...[320, 360, 375, 390, 430, 768, 1024, 1280, 1440].map((width) => ({
      width,
      scale: 1,
      dark: false,
    })),
    { width: 320, scale: 2, dark: true },
    { width: 375, scale: 2, dark: false },
  ]) {
    const context = await browser.newContext({
      viewport: { width, height: width <= 360 ? 640 : 812 },
      hasTouch: width < 900,
    });
    await blockExternal(context);
    const page = await context.newPage();
    try {
      await setupOperations(page, baseURL);
      if (dark) await setWorkerAppearance(page, 'Demo Worker One', 'Dark');
      if (scale === 2)
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '32px';
        });
      const card = page.locator('.product-card').filter({ hasText: longName });
      await card.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath(`pos-${width}-${scale}x-${dark ? 'dark' : 'light'}.png`),
        animations: 'disabled',
      });
      const geometry = await card.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const copy = node.querySelector('.product-copy')!.getBoundingClientRect();
        const title = node.querySelector('.product-copy strong')!;
        const price = node.querySelector('.product-price')!;
        const range = document.createRange();
        range.selectNodeContents(price);
        const fragments = Array.from(range.getClientRects());
        const titleRange = document.createRange();
        titleRange.selectNodeContents(title);
        const titleRects = Array.from(titleRange.getClientRects());
        return {
          copyRatio: copy.width / box.width,
          priceLines: new Set(fragments.map((r) => Math.round(r.y))).size,
          inside: [...fragments, ...titleRects].every(
            (r) => r.left >= box.left - 1 && r.right <= box.right + 1,
          ),
          fallback: node.querySelector('.product-image-fallback')!.getBoundingClientRect().width,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(geometry.copyRatio, `${width}: long name uses available row`).toBeGreaterThanOrEqual(
        width < 900 ? 0.72 : 0.55,
      );
      expect(geometry.priceLines).toBe(1);
      expect(geometry.inside).toBe(true);
      if (width < 900) expect(geometry.fallback).toBeLessThanOrEqual(32);
      else await expect(page.locator('.desktop-cart-wrap')).toBeVisible();
      expect(geometry.overflow).toBeLessThanOrEqual(1);
      await card.getByRole('button', { name: /Add one/ }).click();
      await expect(card.locator('output')).toHaveText('1');
      if (width >= 900) {
        const cart = page.locator('.desktop-cart-wrap');
        await expect(cart.locator('.grand-total dd')).toHaveText('EGP 12,345.67');
        const action = cart.getByRole('button', { name: 'Place Order' });
        await expect(action).toHaveText('Place Order');
        await expect(action).toHaveAttribute('aria-description', 'Payable total EGP 12,345.67');
        await page.screenshot({
          path: info.outputPath(`desktop-total-${width}.png`),
          animations: 'disabled',
        });
      }
      await card.getByRole('button', { name: 'Customize', exact: true }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
    } finally {
      await context.close();
    }
  }
});

test('checkout footer leaves content usable and validation focuses payment before split allocation', async ({
  browser,
  baseURL,
}, info) => {
  test.skip(info.project.name !== 'desktop-browser-fallback');
  if (!baseURL) throw new Error('Configured local fixture origin required');
  for (const { width, height, scale, dark } of [
    { width: 375, height: 812, scale: 1, dark: false },
    { width: 320, height: 640, scale: 2, dark: false },
    { width: 768, height: 430, scale: 1, dark: false },
    { width: 390, height: 844, scale: 1, dark: true },
  ]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true });
    await blockExternal(context);
    const page = await context.newPage();
    try {
      await setupOperations(page, baseURL);
      if (dark) await setWorkerAppearance(page, 'Demo Worker One', 'Dark');
      if (scale === 2)
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '32px';
        });
      await page.getByRole('button', { name: 'Add one Single Smashed Patty' }).click();
      await page.getByRole('button', { name: /Add one Double TUX Extra/ }).click();
      await page.getByRole('button', { name: /Review & pay/i }).click();
      const cart = page
        .getByRole('complementary', { name: 'Current order' })
        .filter({ visible: true });
      const footer = cart.locator('.cart-totals');
      const action = cart.getByRole('button', { name: 'Place Order' });
      await page.screenshot({
        path: info.outputPath(`checkout-${width}-${scale}x.png`),
        animations: 'disabled',
      });
      const footerGeometry = await footer.evaluate((node) => ({
        height: node.getBoundingClientRect().height,
        hint: !!node.querySelector('.checkout-payment-hint'),
      }));
      expect(footerGeometry.hint).toBe(false);
      expect(footerGeometry.height).toBeLessThanOrEqual(96);
      await expect(cart.locator('.payment-section')).toContainText('Choose a payment method');
      await action.click();
      await expect(cart.locator('.payment-section [role=alert]')).toBeVisible();
      await expect(cart.locator('.payment-section button').first()).toBeFocused();
      expect(await countOrders(page)).toBe(0);
      await page.screenshot({
        path: info.outputPath(`validation-${width}-${scale}x.png`),
        animations: 'disabled',
      });
      await expect(action).toContainText('EGP 12,465.67');
      await cart.getByRole('button', { name: 'Split payment', exact: true }).click();
      await expect(cart.locator('.split-editor')).toContainText('Order total');
      await expect(cart.locator('.split-editor')).toContainText('Remaining to allocate');
      const amountA = cart.getByLabel('Amount A');
      await amountA.fill('13000');
      await amountA.blur();
      await expect(cart.locator('.split-allocation-status')).toContainText('EGP 534.33');
      await action.click();
      await expect(cart.locator('.payment-section [role=alert]')).toBeVisible();
      await expect(amountA).toBeFocused();
      expect(await countOrders(page)).toBe(0);
      await amountA.fill('120');
      if (width === 375) {
        // Simulate the smaller layout viewport a keyboard can leave behind.
        // A physical OS keyboard is deliberately not claimed by this browser test.
        await page.setViewportSize({ width, height: 320 });
        await amountA.scrollIntoViewIfNeeded();
        await expect(amountA).toBeFocused();
        expect(
          await amountA.evaluate((node) => {
            const box = node.getBoundingClientRect();
            const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return hit === node;
          }),
        ).toBe(true);
        await page.screenshot({
          path: info.outputPath('checkout-keyboard-sized-viewport.png'),
          animations: 'disabled',
        });
        await page.setViewportSize({ width, height });
      }
      await amountA.blur();
      await expect(cart.getByLabel('Amount B', { exact: true })).toHaveValue('12345.67');
      await expect(cart.locator('.split-allocation-status')).toContainText('EGP 0.00');
      await page.screenshot({
        path: info.outputPath(`split-${width}-${scale}x.png`),
        animations: 'disabled',
      });
      await cart.locator('.split-allocation-status').scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath(`split-end-${width}-${scale}x.png`),
        animations: 'disabled',
      });
      if (scale === 2)
        await action.evaluate((button) => {
          (button as HTMLButtonElement).click();
          (button as HTMLButtonElement).click();
        });
      else await action.click();
      await expect(
        page.getByRole('status').filter({ hasText: 'Placed order POS-1' }),
      ).toBeVisible();
      await expect.poll(() => countOrders(page)).toBe(1);
    } finally {
      await context.close();
    }
  }
});

async function countOrders(page: Page): Promise<number> {
  const facts = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('tux-operations-v2');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const tx = db.transaction(['orders', 'outboxEvents'], 'readonly');
      const read = (store: string) =>
        new Promise<Record<string, unknown>[]>((resolve, reject) => {
          const request = tx.objectStore(store).getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      const [orders, outbox] = await Promise.all([read('orders'), read('outboxEvents')]);
      return { orders, placements: outbox.filter((e) => e.eventType === 'ORDER_PLACED') };
    } finally {
      db.close();
    }
  });
  expect(facts.placements).toHaveLength(facts.orders.length);
  if (facts.orders.length === 1) {
    expect(facts.orders[0]).toMatchObject({ displayOrderLabel: 'POS-1', posOrderNumber: 1 });
    expect(facts.placements[0]).toMatchObject({
      aggregateId: facts.orders[0]?.id,
      payload: { order: facts.orders[0] },
    });
  }
  return facts.orders.length;
}

test('configured product thumbnail stays visible while broken media leaves no placeholder column', async ({
  browser,
  baseURL,
}, info) => {
  test.skip(info.project.name !== 'desktop-browser-fallback');
  if (!baseURL) throw new Error('Configured local fixture origin required');
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
  });
  await blockExternal(context);
  const page = await context.newPage();
  try {
    await setupOperations(page, baseURL);
    // Deliberately local QA image, not artwork or a substitute published to the catalog.
    const origin = JSON.parse(readFileSync('deployments/operations-public.json', 'utf8'))
      .projectUrl as string;
    const thumbnailFile = 'aa000000-0000-4000-8000-000000000001.png';
    const brokenFile = 'aa000000-0000-4000-8000-000000000002.png';
    let recovered = false;
    const fixtureImage = {
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#205443"/><text x="12" y="38" fill="white" font-size="20">QA</text></svg>',
    };
    await page.route(
      `${origin}/storage/v1/object/public/catalog-product-images/**/${thumbnailFile}`,
      (r) =>
        r.fulfill({
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#205443"/><text x="12" y="38" fill="white" font-size="20">QA</text></svg>',
        }),
    );
    await page.route(
      `${origin}/storage/v1/object/public/catalog-product-images/**/${brokenFile}`,
      (r) => (recovered ? r.fulfill(fixtureImage) : r.fulfill({ status: 404, body: '' })),
    );
    await page.evaluate(
      async ({ thumbnailFile, brokenFile }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('tux-operations-v2');
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        try {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction('configurationSnapshots', 'readwrite');
            const store = tx.objectStore('configurationSnapshots');
            const request = store.getAll();
            request.onsuccess = () => {
              const snapshot = request.result[0] as {
                products: { id: string; shopId: string; name: string; imageKey: string | null }[];
              };
              store.put({
                ...snapshot,
                products: snapshot.products.map((product) => ({
                  ...product,
                  imageKey: `00000000-0000-4000-8000-000000000001/${product.shopId}/${product.id}/${product.name === 'Single Smashed Patty' ? thumbnailFile : brokenFile}`,
                })),
              });
            };
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          });
        } finally {
          db.close();
        }
      },
      { thumbnailFile, brokenFile },
    );
    await page.reload();
    await page.getByRole('button', { name: 'Continue existing day' }).click();
    await waitForActiveShell(page);
    const short = page.locator('.product-card').filter({ hasText: 'Single Smashed Patty' });
    const long = page.locator('.product-card').filter({ hasText: longName });
    const image = short.locator('img.product-image');
    await expect(image).toBeVisible();
    await expect(image).toHaveAttribute(
      'src',
      new RegExp(`^${origin}/storage/v1/object/public/catalog-product-images/.+/${thumbnailFile}$`),
    );
    await expect
      .poll(() => image.evaluate((node) => (node as HTMLImageElement).naturalWidth))
      .toBe(64);
    const media = await image.boundingBox();
    expect(media!.width).toBeGreaterThanOrEqual(40);
    await expect(long.locator('.product-image-fallback')).toHaveCount(1);
    await expect(long.locator('.product-image-fallback')).toBeHidden();
    await page.screenshot({
      path: info.outputPath('local-thumbnail-success-and-failure.png'),
      animations: 'disabled',
    });
    await short.getByRole('button', { name: 'Quick Info for Single Smashed Patty' }).click();
    const infoImage = page.getByRole('dialog').locator('img.product-image');
    await expect
      .poll(() => infoImage.evaluate((node) => (node as HTMLImageElement).naturalWidth))
      .toBe(64);
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    recovered = true;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect
      .poll(() =>
        long
          .locator('img.product-image')
          .evaluate((node) => (node as HTMLImageElement).naturalWidth),
      )
      .toBe(64);
    await short.getByRole('button', { name: 'Add one Single Smashed Patty' }).click();
    await expect(short.locator('output')).toHaveText('1');
  } finally {
    await context.close();
  }
});

test('zero-payable order and boundary split do not invent extra payment rules', async ({
  browser,
  baseURL,
}, info) => {
  test.skip(info.project.name !== 'desktop-browser-fallback');
  if (!baseURL) throw new Error('Configured local fixture origin required');
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
  });
  await blockExternal(context);
  const page = await context.newPage();
  try {
    await setupOperations(page, baseURL);
    await page.getByRole('button', { name: 'Add one Single Smashed Patty' }).click();
    await page.getByRole('button', { name: /Review & pay/i }).click();
    const cart = page
      .getByRole('complementary', { name: 'Current order' })
      .filter({ visible: true });
    await cart.getByRole('button', { name: 'Split payment', exact: true }).click();
    await expect(cart.locator('.split-editor')).toContainText(
      'Full total is allocated to one method.',
    );
    await expect(cart.getByLabel('Amount B', { exact: true })).toHaveValue('120.00');
    await cart.getByRole('button', { name: 'Cash', exact: true }).click();
    await expect(cart.locator('.split-editor')).toHaveCount(0);
    await cart.getByRole('button', { name: /Add discount/i }).click();
    await cart.getByRole('textbox', { name: 'Discount' }).fill('120');
    await cart.getByRole('textbox', { name: 'Discount' }).blur();
    const submit = cart.getByRole('button', { name: 'Place Order' });
    await expect(submit).toContainText('EGP 0.00');
    await expect(cart.locator('.payment-section .checkout-payment-hint')).toHaveCount(0);
    await submit.click();
    await expect(page.getByRole('status').filter({ hasText: 'Placed order POS-1' })).toBeVisible();
    await expect.poll(() => countOrders(page)).toBe(1);
  } finally {
    await context.close();
  }
});

test('payment reference and confirmation validation focus the actual missing field', async ({
  browser,
  baseURL,
}, info) => {
  test.skip(info.project.name !== 'desktop-browser-fallback');
  if (!baseURL) throw new Error('Configured local fixture origin required');
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
  });
  await blockExternal(context);
  const page = await context.newPage();
  try {
    await setupOperations(page, baseURL);
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('tux-operations-v2');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('configurationSnapshots', 'readwrite');
          const store = tx.objectStore('configurationSnapshots');
          const request = store.getAll();
          request.onsuccess = () => {
            const snapshot = request.result[0] as { paymentMethods: { displayName: string }[] };
            store.put({
              ...snapshot,
              paymentMethods: snapshot.paymentMethods.map((method) =>
                method.displayName === 'Instapay'
                  ? { ...method, requiresReference: true, manualConfirmationRequired: true }
                  : method,
              ),
            });
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    });
    await page.reload();
    await page.getByRole('button', { name: 'Continue existing day' }).click();
    await waitForActiveShell(page);
    await page.getByRole('button', { name: 'Add one Single Smashed Patty' }).click();
    await page.getByRole('button', { name: /Review & pay/i }).click();
    const cart = page
      .getByRole('complementary', { name: 'Current order' })
      .filter({ visible: true });
    await cart.getByRole('button', { name: 'Instapay', exact: true }).click();
    const submit = cart.getByRole('button', { name: 'Place Order' });
    const reference = cart.getByLabel('Payment reference');
    const confirmation = cart.getByRole('checkbox', { name: 'Payment manually confirmed' });
    await submit.click();
    await expect(reference).toBeFocused();
    await expect(cart.locator('.payment-section [role=alert]')).toContainText(
      'Payment reference is required',
    );
    await reference.fill('QA-REFERENCE');
    await reference.blur();
    await submit.click();
    await expect(confirmation).toBeFocused();
    await expect(cart.locator('.payment-section [role=alert]')).toContainText(
      'Manual confirmation is required',
    );
    expect(await countOrders(page)).toBe(0);
    await confirmation.check();
    await submit.click();
    await expect(page.getByRole('status').filter({ hasText: 'Placed order POS-1' })).toBeVisible();
    await expect.poll(() => countOrders(page)).toBe(1);
  } finally {
    await context.close();
  }
});

test('enlarged POS text keeps quantity glyphs centered and Review and pay currency unbroken', async ({
  browser,
  baseURL,
}, info) => {
  test.skip(info.project.name !== 'desktop-browser-fallback');
  if (!baseURL) throw new Error('Configured local fixture origin required');
  for (const { width, scale } of [
    { width: 375, scale: 2 },
    { width: 320, scale: 2 },
    { width: 375, scale: 1 },
  ]) {
    const context = await browser.newContext({ viewport: { width, height: 812 }, hasTouch: true });
    await blockExternal(context);
    const page = await context.newPage();
    try {
      await setupOperations(page, baseURL);
      if (scale === 2)
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '32px';
        });
      const card = page.locator('.product-card').filter({ hasText: 'Single Smashed Patty' });
      const stepper = card.locator('.product-quantity');
      await stepper.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath(`stepper-${width}-${scale}x.png`),
        animations: 'disabled',
      });
      const geometry = await stepper.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return {
          height: box.height,
          rows: style.gridTemplateRows,
          children: Array.from(node.querySelectorAll('button,output')).map((child) => {
            const cb = child.getBoundingClientRect();
            const css = getComputedStyle(child);
            const range = document.createRange();
            range.selectNodeContents(child);
            const rects = Array.from(range.getClientRects());
            return {
              label: child.textContent,
              childHeight: cb.height,
              padding: css.padding,
              font: css.fontSize,
              lineHeight: css.lineHeight,
              inside: rects.every(
                (r) =>
                  r.top >= box.top - 1 &&
                  r.bottom <= box.bottom + 1 &&
                  r.left >= box.left - 1 &&
                  r.right <= box.right + 1,
              ),
              rects: rects.map((r) => ({
                top: r.top - box.top,
                bottom: r.bottom - box.top,
                left: r.left - box.left,
                right: r.right - box.left,
              })),
            };
          }),
        };
      });
      expect
        .soft(
          geometry.children.every((c) => c.inside),
          JSON.stringify(geometry),
        )
        .toBe(true);
      const trigger = page.getByRole('button', { name: /Review & pay/i });
      async function expectWholeAmount(expected: string) {
        const amount = trigger.locator(':scope > strong');
        await expect(amount).toHaveText(expected);
        const layout = await amount.evaluate((node) => {
          const box = node.closest('button')!.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(node);
          const rects = Array.from(range.getClientRects());
          return {
            lines: new Set(rects.map((r) => Math.round(r.y))).size,
            inside: rects.every(
              (r) =>
                r.left >= box.left - 1 &&
                r.right <= box.right + 1 &&
                r.top >= box.top - 1 &&
                r.bottom <= box.bottom + 1,
            ),
          };
        });
        expect.soft(layout.lines, `${width}/${scale} ${expected}`).toBe(1);
        expect.soft(layout.inside).toBe(true);
      }
      await expectWholeAmount('EGP 0.00');
      await page.getByRole('button', { name: /Add one Double TUX Extra/ }).click();
      await expectWholeAmount('EGP 12,345.67');
      await page.screenshot({
        path: info.outputPath(`populated-trigger-${width}-${scale}x.png`),
        animations: 'disabled',
      });
      await trigger.click();
      await expect(page.getByRole('dialog', { name: 'Review & pay' })).toBeVisible();
    } finally {
      await context.close();
    }
  }
});

test('mobile safe-area Operations protects active header and checkout at each phone inset', async ({
  browser,
  baseURL,
}, info) => {
  test.skip(info.project.name !== 'desktop-browser-fallback');
  if (!baseURL) throw new Error('Configured local fixture origin required');
  const { emulateSafeArea, expectSafeSurface } = await import('./mobileSafeArea');
  for (const [width, inset] of [
    [320, 47],
    [360, 47],
    [390, 59],
    [430, 62],
  ] as const) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    await blockExternal(context);
    const page = await context.newPage();
    try {
      const verifyEnv = await emulateSafeArea(page, inset);
      await setupOperations(page, baseURL);
      await verifyEnv();
      await expect(page.locator('.operations-header')).toBeVisible();
      const brand = page.locator('.operations-header .operations-brand-slot');
      expect((await brand.boundingBox())!.y).toBeGreaterThanOrEqual(inset + 4);
      await page.screenshot({
        path: info.outputPath(`operations-${width}-inset-${inset}.png`),
        animations: 'disabled',
      });
      await expectSafeSurface(page, inset);
      const card = page.locator('.product-card').first();
      await card.getByRole('button', { name: /Add one/ }).click();
      await page.locator('.mobile-cart-trigger').click();
      const heading = page.locator('.mobile-cart-overlay .mobile-cart-bar');
      await expect(heading).toBeVisible();
      expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(inset);
      await page.screenshot({
        path: info.outputPath(`operations-checkout-${width}-inset-${inset}.png`),
        animations: 'disabled',
      });
    } finally {
      await context.close();
    }
  }
});
