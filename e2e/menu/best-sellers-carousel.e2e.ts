import { expect, test, type Page } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

const flaggedIds = ['352b11c1-16be-5ef3-99fc-f7f4e597d75d', '91cc63aa-d5f5-5c96-a2c6-3fb31d27d6a8'];
const catalogUrl = 'https://catalog.test/functions/v1/catalog-public';

async function openHome(page: Page) {
  const snapshot = {
    ...catalog,
    products: catalog.products.map((product) => ({
      ...product,
      bestSeller: flaggedIds.includes(product.id),
    })),
  };
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.route(`${catalogUrl}**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(snapshot),
    }),
  );
  await page.goto('/');
  const rail = page.locator('.feature-grid');
  await expect(rail.locator('[data-product]')).not.toHaveCount(0);
  await rail.scrollIntoViewIfNeeded();
  return rail;
}

test('published best sellers get their own heading and only actual flags are featured', async ({
  page,
}, info) => {
  const rail = await openHome(page);
  await expect(page.getByRole('heading', { name: 'Best Sellers', exact: true })).toBeVisible();
  expect(
    await rail
      .locator('[data-product]')
      .evaluateAll((buttons) =>
        [...new Set(buttons.map((button) => button.getAttribute('data-product')))].sort(),
      ),
  ).toEqual([...flaggedIds].sort());
  expect(await rail.getByText('Best seller', { exact: true }).count()).toEqual(
    await rail.locator('[data-product]').count(),
  );
  await page.screenshot({ path: info.outputPath('best-sellers-desktop.png'), fullPage: true });
});

test('mouse drags left and right, pauses while held, resumes and keeps product buttons clickable', async ({
  page,
}) => {
  const rail = await openHome(page);
  const x = () => rail.evaluate((element) => element.scrollLeft);
  await expect.poll(x).toBeGreaterThan(0);
  await rail.evaluate((element) => {
    const cycle =
      (element.children[2] as HTMLElement).offsetLeft -
      (element.children[0] as HTMLElement).offsetLeft;
    element.scrollLeft = cycle + 100;
  });
  const box = (await rail.boundingBox())!;
  const px = box.x + box.width / 2;
  const py = box.y + box.height / 2;
  await page.mouse.move(px, py);
  await page.mouse.down();
  const held = await x();
  await page.waitForTimeout(300);
  expect(Math.abs((await x()) - held)).toBeLessThan(3);
  await page.mouse.move(px - 100, py, { steps: 8 });
  await page.mouse.up();
  const afterLeft = await x();
  expect(afterLeft).toBeGreaterThan(held + 80);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.mouse.move(px - 100, py);
  await page.mouse.down();
  await page.mouse.move(px + 20, py, { steps: 8 });
  await page.mouse.up();
  const afterRight = await x();
  expect(afterRight).toBeLessThan(afterLeft - 95);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(x, { timeout: 5000 }).toBeGreaterThan(afterRight + 10);
  // A subsequent ordinary click must not be eaten by drag suppression.
  await page.mouse.click(px, py);
  await expect(page.getByRole('dialog')).toBeVisible();
  const beforeDialog = await x();
  await page.waitForTimeout(300);
  expect(Math.abs((await x()) - beforeDialog)).toBeLessThan(3);
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('touch swipes work in both directions without autoplay in reduced motion', async ({
  browser,
}, info) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    baseURL: 'http://127.0.0.1:4174',
    hasTouch: true,
    isMobile: true,
    reducedMotion: 'reduce',
  });
  try {
    const page = await context.newPage();
    const rail = await openHome(page);
    const x = () => rail.evaluate((element) => element.scrollLeft);
    await rail.evaluate((element) => {
      const cycle =
        (element.children[2] as HTMLElement).offsetLeft -
        (element.children[0] as HTMLElement).offsetLeft;
      element.scrollLeft = cycle + 100;
    });
    const first = await x();
    await page.waitForTimeout(400);
    expect(Math.abs((await x()) - first)).toBeLessThan(3);
    const box = (await rail.boundingBox())!;
    const px = Math.round(box.x + box.width / 2);
    const py = Math.round(box.y + box.height / 2);
    const cdp = await context.newCDPSession(page);
    const swipe = async (direction: -1 | 1) => {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: px, y: py }],
      });
      const before = await x();
      for (let step = 1; step <= 8; step++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: px + direction * step * 12, y: py }],
        });
        await page.waitForTimeout(35);
      }
      await expect
        .poll(async () => {
          const value = await x();
          return direction < 0 ? value > before + 45 : value < before - 45;
        })
        .toBe(true);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await swipe(-1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.waitForTimeout(2200);
    await swipe(1);
    // Native inertia may continue after release. Reduced motion means no
    // autoplay after the actual gesture settles.
    await page.waitForTimeout(2200);
    const afterRight = await x();
    await page.waitForTimeout(400);
    expect(Math.abs((await x()) - afterRight)).toBeLessThan(3);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('best-sellers-touch.png') });
    await page.touchscreen.tap(px, py);
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: 'Close dialog' }).click();
    const beforeVertical = await page.evaluate(() => window.scrollY);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: px, y: py }],
    });
    for (let step = 1; step <= 8; step++)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: px, y: py - step * 12 }],
      });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBeGreaterThan(beforeVertical + 40);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('Explore our menu has only the page title and no redundant breadcrumb', async ({
  page,
}, info) => {
  await openHome(page);
  await page.getByRole('link', { name: 'Explore our menu' }).click();
  await expect(page.getByRole('heading', { name: 'Our menu', exact: true })).toBeVisible();
  await expect(page.locator('.menu-heading')).toHaveText('Our menu');
  await expect(page.locator('.menu-heading a')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('our-menu-desktop.png') });
});

test('native touch drag remains bidirectional with autoplay even if touch pointer capture is cancelled', async ({
  browser,
}, info) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    baseURL: 'http://127.0.0.1:4174',
    hasTouch: true,
    isMobile: true,
    reducedMotion: 'no-preference',
  });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      document.addEventListener(
        'pointerdown',
        (event) => {
          if (event.pointerType === 'touch')
            (window as unknown as { __touchPointer: number }).__touchPointer = event.pointerId;
        },
        true,
      );
    });
    const rail = await openHome(page);
    const x = () => rail.evaluate((el) => el.scrollLeft);
    await expect.poll(x).toBeGreaterThan(0);
    const center = () =>
      rail.evaluate((el) => {
        const cycle =
          (el.children[2] as HTMLElement).offsetLeft - (el.children[0] as HTMLElement).offsetLeft;
        el.scrollLeft = cycle + 100;
      });
    const box = (await rail.boundingBox())!;
    const px = Math.round(box.x + box.width / 2),
      py = Math.round(box.y + box.height / 2);
    const cdp = await context.newCDPSession(page);
    await center();
    const drag = async (direction: -1 | 1, cancelPointer: boolean) => {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: px, y: py }],
      });
      if (cancelPointer) {
        // Simulate the mobile browser cancelling its JS pointer stream while
        // the actual native touch gesture is still in progress.
        await rail.evaluate((el) =>
          el.dispatchEvent(
            new PointerEvent('pointercancel', {
              bubbles: true,
              pointerType: 'touch',
              pointerId: (window as unknown as { __touchPointer: number }).__touchPointer,
            }),
          ),
        );
      }
      const held = await x();
      await page.waitForTimeout(cancelPointer ? 250 : 1800);
      expect(Math.abs((await x()) - held)).toBeLessThan(3);
      for (let step = 1; step <= 8; step++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: px + direction * step * 12, y: py }],
        });
        await page.waitForTimeout(35);
      }
      // Measure while finger is held, not after browser momentum or autoplay.
      await expect
        .poll(
          async () => {
            const value = await x();
            return direction < 0 ? value > held + 45 : value < held - 45;
          },
          { timeout: 800 },
        )
        .toBe(true);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(page.getByRole('dialog')).toHaveCount(0);
    };
    await drag(-1, true);
    await page.waitForTimeout(2200);
    const beforeResume = await x();
    await expect
      .poll(async () => Math.abs((await x()) - beforeResume), { timeout: 5000 })
      .toBeGreaterThan(10);
    await center();
    await drag(1, false);
    await page.waitForTimeout(2200);
    const rightReleased = await x();
    await expect
      .poll(async () => Math.abs((await x()) - rightReleased), { timeout: 5000 })
      .toBeGreaterThan(10);
    await page.touchscreen.tap(px, py);
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await page.screenshot({ path: info.outputPath('native-touch-autoplay.png') });
  } finally {
    await context.close();
  }
});

test('WebKit mobile emulation: native horizontal rail and touch tap remain usable', async ({
  browser,
  browserName,
}, info) => {
  test.skip(
    browserName !== 'webkit',
    'Actual WebKit rendering, native scroller geometry and touch tap, not physical iPhone drag',
  );
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    baseURL: 'http://127.0.0.1:4174',
    hasTouch: true,
    isMobile: true,
    reducedMotion: 'reduce',
  });
  try {
    const page = await context.newPage();
    const rail = await openHome(page);
    await expect(rail).toHaveCSS('touch-action', 'auto');
    await rail.evaluate((el) => {
      const cycle =
        (el.children[2] as HTMLElement).offsetLeft - (el.children[0] as HTMLElement).offsetLeft;
      el.scrollLeft = cycle + 100;
    });
    const box = (await rail.boundingBox())!;
    const px = Math.round(box.x + box.width / 2),
      py = Math.round(box.y + box.height / 2);
    const x = () => rail.evaluate((el) => el.scrollLeft);
    const first = await x();
    // Playwright does not implement a mobile WebKit wheel or drag. Verify
    // the native scroll container moves and renders in both directions,
    // then use its supported actual touchscreen tap.
    expect(await rail.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await rail.evaluate((el) => el.scrollBy({ left: 90, behavior: 'instant' }));
    await expect.poll(x).toBeGreaterThan(first + 45);
    const left = await x();
    await rail.evaluate((el) => el.scrollBy({ left: -90, behavior: 'instant' }));
    await expect.poll(x).toBeLessThan(left - 45);
    await page.touchscreen.tap(px, py);
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await page.screenshot({ path: info.outputPath('webkit-mobile-native-rail.png') });
  } finally {
    await context.close();
  }
});
