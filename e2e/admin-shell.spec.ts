import { captureAdminSequence } from './adminViewportSequence';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN_CORE_VIEWPORTS } from './adminViewports';

const ownerSession = {
  principal: {
    employeeId: 'employee-e2e',
    businessId: 'business-e2e',
    role: 'OWNER',
    permissions: [
      'orders.view',
      'catalog.view',
      'inventory.view',
      'customers.view',
      'purchasing.view',
      'staff.view',
      'delivery.view',
      'finance.view',
      'reports.view',
      'alerts.view',
      'devices.view',
      'whatsapp.view',
      'settings.manage',
      'audit.view',
    ],
    shopIds: ['shop-a', 'shop-b'],
    shopSummaries: [
      { id: 'shop-a', name: 'TUX Maadi', active: true, temporaryClosed: false },
      { id: 'shop-b', name: 'TUX Zamalek', active: false, temporaryClosed: true },
    ],
  },
  csrfToken: 'a'.repeat(64),
};

async function mockSession(page: Page) {
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(ownerSession),
    });
  });
}

for (const viewport of ADMIN_CORE_VIEWPORTS) {
  test(`renders the adaptive Admin shell at ${viewport.name} width`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockSession(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
    await expect(page.locator('main#main-content')).toBeVisible();
    const horizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(horizontalOverflow).toBe(false);
    const mobile = page.locator('[data-admin-mobile-nav]');
    const desktop = page.locator('[data-admin-desktop-nav]');
    if (viewport.name === 'phone') {
      await expect(mobile).toBeVisible();
      await expect(desktop).toBeHidden();
      for (const label of ['Home', 'Orders', 'Catalog', 'Inventory', 'More']) {
        const tabLabel = mobile.getByText(label);
        await expect(tabLabel).toBeVisible();
        expect(
          await tabLabel.evaluate((element) =>
            Number.parseFloat(getComputedStyle(element).fontSize),
          ),
        ).toBeGreaterThanOrEqual(12);
      }
    } else {
      await expect(mobile).toBeHidden();
      await expect(desktop).toBeVisible();
      if (viewport.name === 'tablet') {
        await expect(desktop.getByText('Home', { exact: true })).toBeVisible();
        await expect(desktop.getByText('Settings', { exact: true })).toHaveCount(0);
        const sidebarWidth = await desktop.evaluate(
          (element) => element.getBoundingClientRect().width,
        );
        expect(sidebarWidth).toBeGreaterThanOrEqual(200);
      }
    }
    // CI artifact proves the actual rendered viewport at this exact PR head.
    await page.screenshot({
      path: `test-results/admin-stage1-shell-${viewport.name}.png`,
      fullPage: true,
    });
  });
}

test('OWNER uses the sole authorized restaurant without Settings reads', async ({ page }) => {
  await mockSession(page);
  const settingsReads: string[] = [];
  await page.route('**/api/admin/settings?*', (route) => {
    settingsReads.push(route.request().url());
    return route.fulfill({ status: 403, body: '{}' });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
  await expect(page.locator('.shop-switcher select')).toHaveCount(0);
  expect(settingsReads).toEqual([]);
});

test('restricted MANAGER uses the only active assigned shop and cannot see inactive or unauthorized shops', async ({
  page,
}) => {
  await page.route('**/api/admin/session', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ...ownerSession,
        principal: {
          ...ownerSession.principal,
          role: 'MANAGER',
          permissions: ['orders.view'],
          shopIds: ['shop-b', 'shop-a'],
          shopSummaries: [
            { id: 'shop-a', name: 'TUX Maadi', active: true, temporaryClosed: false },
            { id: 'shop-b', name: 'TUX Zamalek', active: false, temporaryClosed: false },
            {
              id: 'shop-secret',
              name: 'Unauthorized Branch',
              active: true,
              temporaryClosed: false,
            },
          ],
        },
      }),
    }),
  );
  const settingsReads: string[] = [];
  await page.route('**/api/admin/settings?*', (route) => {
    settingsReads.push(route.request().url());
    return route.fulfill({ status: 403, body: '{}' });
  });
  await page.goto('/');
  const switcher = page.locator('.shop-switcher select');
  await expect(switcher).toHaveCount(0);
  const orderReads: string[] = [];
  await page.route('**/api/admin/orders?*', (route) => {
    orderReads.push(new URL(route.request().url()).searchParams.get('shopId') ?? '');
    return route.fulfill({ status: 403, json: { error: 'test_fixture' } });
  });
  await page.goto('/orders');
  await expect.poll(() => orderReads.length).toBeGreaterThan(0);
  expect([...new Set(orderReads)]).toEqual(['shop-a']);
  await expect(page.getByText('TUX Zamalek', { exact: false })).toHaveCount(0);
  await expect(page.getByText('Unauthorized Branch', { exact: false })).toHaveCount(0);
  expect(settingsReads).toEqual([]);
});
for (const viewport of [
  { name: 'small-phone', width: 320, height: 720 },
  { name: 'narrow-phone', width: 375, height: 844 },
  { name: 'desktop-1280', width: 1280, height: 800 },
]) {
  test(`keeps Admin navigation and layout within ${viewport.name} viewport`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockSession(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
    await expect(page.locator('#main-content')).toBeVisible();
    const phone = viewport.width < 768;
    if (phone) {
      await expect(page.locator('[data-admin-mobile-nav]')).toBeVisible();
      await expect(page.locator('[data-admin-desktop-nav]')).toBeHidden();
    } else {
      await expect(page.locator('[data-admin-mobile-nav]')).toBeHidden();
      await expect(page.locator('[data-admin-desktop-nav]')).toBeVisible();
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
    ).toBe(false);
    await page.screenshot({
      path: `test-results/admin-stage1-shell-${viewport.name}.png`,
      fullPage: true,
    });
  });
}

for (const scheme of ['light', 'dark'] as const) {
  test(`captures ${scheme} mode desktop and mobile shell with real labels`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockSession(page);
    for (const viewport of [
      { name: 'desktop', width: 1440, height: 900 },
      { name: 'phone', width: 390, height: 844 },
    ]) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/');
      await expect(page.locator('.shop-switcher select')).toHaveCount(0);
      await page.screenshot({
        path: `test-results/admin-stage1-shell-${scheme}-${viewport.name}.png`,
      });
    }
  });
}

test('200% page zoom keeps the Admin header and shop scope usable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockSession(page);
  await page.goto('/');
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2';
  });
  await expect(page.locator('.shop-switcher select')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: 'test-results/admin-stage1-zoom-200-percent-css.png' });
});

test('final Admin modules are discoverable from More while secondary routes keep More active', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSession(page);
  await page.goto('/staff');
  const mobile = page.locator('[data-admin-mobile-nav]');
  await expect(mobile.getByRole('link', { name: 'More' })).toHaveAttribute('aria-current', 'page');
  await expect(mobile.getByRole('link', { name: 'Home' })).not.toHaveAttribute(
    'aria-current',
    'page',
  );
  await mobile.getByRole('link', { name: 'More' }).click();
  await expect(page.getByRole('heading', { name: 'More' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Staff/ }).first()).toBeVisible();
  for (const label of ['WhatsApp']) {
    await expect(page.locator('.admin-more-card').filter({ hasText: label })).toBeVisible();
  }
  await page.screenshot({ path: 'test-results/p01-mobile-more-390.png' });
});

test('P01 desktop navigation groups Catalog under Operations and preserves selected route', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockSession(page);
  await page.goto('/catalog/products');
  const main = page.locator('main#main-content');
  await expect(main.getByRole('heading', { name: 'Catalog' })).toBeVisible();
  const nav = page.locator('[data-admin-desktop-nav]');
  await expect(nav.getByRole('link', { name: 'Catalog' })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('heading', { name: 'Operations', exact: true })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Catalog' })).toBeVisible();
  await expect(nav.getByRole('heading', { name: 'Messaging' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'WhatsApp' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Devices / Operations' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Alerts' })).toHaveCount(0);
  await page.screenshot({ path: 'test-results/p01-desktop-sidebar-catalog-active.png' });
});

test('Retired deep links are unavailable; WhatsApp remains operational', async ({ page }) => {
  await mockSession(page);
  for (const path of [
    '/alerts',
    '/devices',
    '/devices/printers',
    '/devices/opening-closing',
    '/devices/manager-log',
    '/approvals',
    '/approvals/rules',
    '/audit',
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: 'Not available' })).toBeVisible();
  }
  await page.goto('/whatsapp');
  await expect(page.getByRole('heading', { name: 'WhatsApp', exact: true })).toBeVisible();
  await expect(page.getByText('Planned capability')).toHaveCount(0);
});

test('P01 uses sole active restaurant and revalidates the authenticated assignment on reload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSession(page);
  const homeReads: string[] = [];
  await page.route('**/api/admin/reports?*', (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('view') === 'home')
      homeReads.push(url.searchParams.get('shopId') ?? '');
    return route.fulfill({ status: 403, json: { error: 'test_fixture' } });
  });
  await page.goto('/');
  await expect(page.locator('.shop-switcher select')).toHaveCount(0);
  await expect.poll(() => homeReads.includes('shop-a')).toBe(true);
  expect(homeReads).not.toContain('shop-b');
  await page.screenshot({ path: 'test-results/p01-shop-selection-390.png' });

  // Shop selection is memory-only: reloading requires revalidating the
  // authenticated principal and selecting a currently permitted shop.
  await page.route('**/api/admin/session', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ...ownerSession,
        principal: {
          ...ownerSession.principal,
          role: 'MANAGER',
          permissions: ['orders.view'],
          shopIds: ['shop-a'],
          shopSummaries: [
            { id: 'shop-a', name: 'TUX Maadi', active: true, temporaryClosed: false },
          ],
        },
      }),
    }),
  );
  await page.reload();
  const orderReads: string[] = [];
  await page.route('**/api/admin/orders?*', (route) => {
    orderReads.push(new URL(route.request().url()).searchParams.get('shopId') ?? '');
    return route.fulfill({ status: 403, json: { error: 'test_fixture' } });
  });
  await page.goto('/orders');
  await expect.poll(() => orderReads.length).toBeGreaterThan(0);
  expect([...new Set(orderReads)]).toEqual(['shop-a']);
  await expect(page.locator('.shop-switcher select')).toHaveCount(0);
  await expect(page.getByText('TUX Zamalek')).toHaveCount(0);
});

test('owner can collapse the desktop rail, navigate via named icons and restore the preference', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockSession(page);
  await page.goto('/');
  const nav = page.locator('[data-admin-desktop-nav]');
  const toggle = page.getByRole('button', { name: 'Collapse sidebar' });
  await expect(toggle).toBeVisible();
  const expandedWidth = (await nav.boundingBox())!.width;
  await toggle.click();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  expect((await nav.boundingBox())!.width).toBeLessThan(expandedWidth / 2);
  await expect(nav.getByRole('link', { name: 'Orders' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await nav.getByRole('link', { name: 'Orders' }).click();
  await expect(page.getByRole('heading', { name: 'Orders', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
});

test('owner requested shell: logo stays above the collapse control, role badge and header separator are gone', async ({
  page,
}) => {
  await mockSession(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const nav = page.locator('[data-admin-desktop-nav]');
  for (const name of ['Collapse sidebar', 'Expand sidebar']) {
    const toggle = page.getByRole('button', { name });
    const logo = nav.locator('.admin-brand-logo');
    await expect(logo).toBeVisible();
    const l = (await logo.boundingBox())!,
      t = (await toggle.boundingBox())!;
    expect(l.y + l.height).toBeLessThanOrEqual(t.y);
    await toggle.click();
  }
  await expect(page.locator('.admin-topbar__context')).toHaveCount(0);
  expect(
    await page.locator('.admin-topbar').evaluate((el) => getComputedStyle(el).borderBottomWidth),
  ).toBe('0px');
  const radii = await page.locator('main#main-content').evaluate((el) => {
    const s = getComputedStyle(el);
    return [s.borderTopLeftRadius, s.borderTopRightRadius];
  });
  expect(parseFloat(radii[0]!)).toBeGreaterThan(0);
  expect(parseFloat(radii[1]!)).toBe(0);
});

// Focused design evidence: synthetic data, native viewport screenshot (not full-page stitching).
test('visual redesign audit 390x844', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSession(page);
  await page.goto('/more');
  await expect(page.getByRole('heading', { name: 'More', exact: true })).toBeVisible();
  await captureAdminSequence(page, info, 'more');
});

test('mobile shell is flat with one work bar, role-safe account navigation and honest offline state', async ({
  page,
  context,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSession(page);
  await page.goto('/more');
  await expect(page.getByRole('heading', { name: 'More', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();
  await page.getByRole('link', { name: 'Purchasing', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Purchasing', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'User menu' })).toBeHidden();
  const nav = await page.locator('[data-admin-mobile-nav]').boundingBox();
  expect(nav?.x).toBe(0);
  expect(nav?.width).toBe(390);
  expect(nav?.y).toBeGreaterThanOrEqual(780);
  await context.setOffline(true);
  await expect(page.getByText('Offline · read-only', { exact: true })).toBeVisible();
  await page.screenshot({
    path: info.outputPath('mobile-offline-banner.png'),
    animations: 'disabled',
  });
  await context.setOffline(false);
  await expect(page.getByText('Offline · read-only', { exact: true })).toHaveCount(0);
  await page.locator('[data-admin-mobile-nav]').getByRole('link', { name: 'More' }).click();
  await page.getByRole('button', { name: 'User menu' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
});

// Customer acceptance: stable parent navigation and a true compact bottom sheet.
test('secondary mobile pages return to More and filters use a bottom anchored accessible sheet', async ({
  page,
  context,
}, info) => {
  const { blockExternal, setupAdmin } = await import('./ui-redesign-visual-fixtures');
  await blockExternal(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await setupAdmin(page, info.project.use.baseURL as string);
  const back = page.getByRole('link', { name: 'Back to More' });
  await expect(back).toBeVisible();
  expect((await back.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  await expect(page.getByRole('heading', { name: 'Purchasing', exact: true })).toHaveCount(1);
  const filter = page.getByRole('button', { name: 'Filters', exact: true });
  await filter.click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toBeVisible();
  const box = await sheet.boundingBox();
  expect(box!.y + box!.height).toBeGreaterThanOrEqual(842);
  expect(box!.width).toBeGreaterThanOrEqual(364);
  await page.screenshot({ path: info.outputPath('refined-purchasing-bottom-sheet-390.png') });
  await sheet.getByRole('button', { name: 'Close dialog' }).click();
  await expect(sheet).toBeHidden();
  await expect(filter).toBeFocused();
  await page.screenshot({ path: info.outputPath('refined-purchasing-header-390.png') });
  await back.click();
  await expect(page).toHaveURL(/\/more$/);
  await expect(page.getByRole('heading', { name: 'More', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Purchasing', exact: true }).click();
  await expect(back).toBeVisible();
  for (const width of [320, 360, 375, 390, 430, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: width < 431 ? 700 : 960 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    if (width < 768) await expect(back).toBeVisible();
    else await expect(back).toBeHidden();
    await page.screenshot({ path: info.outputPath(`refinement-admin-shell-${width}.png`) });
  }
});

test('mobile detail Back restores parent scroll position and current purchase search', async ({
  page,
  context,
}, info) => {
  const { blockExternal, setupAdmin } = await import('./ui-redesign-visual-fixtures');
  await blockExternal(context);
  await page.setViewportSize({ width: 390, height: 640 });
  await setupAdmin(page, info.project.use.baseURL as string);
  const search = page.getByRole('searchbox', { name: 'Search purchases' });
  await search.fill('Prime Foods');
  const last = page.locator('.direct-purchase-row').last();
  await last.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const prior = await page.evaluate(() => window.scrollY);
  expect(prior).toBeGreaterThan(80);
  await last.click();
  const back = page.getByRole('link', { name: /Back to purchases/i });
  await expect(back).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThanOrEqual(1);
  await back.click();
  await expect(search).toHaveValue('Prime Foods');
  await expect
    .poll(() => page.evaluate((y) => Math.abs(window.scrollY - y), prior))
    .toBeLessThanOrEqual(4);
});

test('enlarged Admin text reflows five stable tab destinations without clipping labels', async ({
  page,
}, info) => {
  await mockSession(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/more');
  const nav = page.locator('[data-admin-mobile-nav]');
  await expect(nav).toBeVisible();
  await page.evaluate(() => (document.documentElement.style.fontSize = '32px'));
  const metrics = await nav.evaluate((el) =>
    Array.from(el.querySelectorAll('a')).map((a) => {
      const box = a.getBoundingClientRect();
      const label = a.querySelector('span')!;
      const range = document.createRange();
      range.selectNodeContents(label);
      return {
        name: label.textContent,
        size: parseFloat(getComputedStyle(label).fontSize),
        inside: Array.from(range.getClientRects()).every(
          (r) =>
            r.x >= box.x - 1 &&
            r.right <= box.right + 1 &&
            r.y >= box.y - 1 &&
            r.bottom <= box.bottom + 1,
        ),
      };
    }),
  );
  await page.screenshot({ path: info.outputPath('admin-mobile-tabs-200-percent-320.png') });
  expect(metrics).toHaveLength(5);
  expect(
    metrics.every((m) => m.size >= 22 && m.inside),
    JSON.stringify(metrics),
  ).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const last = page.locator('.admin-more-card').last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  expect(
    await last.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
    }),
  ).toBe(true);
});

for (const [width, inset] of [
  [320, 47],
  [360, 47],
  [390, 59],
  [430, 62],
] as const) {
  test(`mobile safe-area Admin ${width}px protects route titles and actual notification`, async ({
    page,
    context,
  }, info) => {
    const { emulateSafeArea, expectSafeSurface } = await import('./mobileSafeArea');
    const { blockExternal } = await import('./ui-redesign-visual-fixtures');
    await blockExternal(context);
    await page.setViewportSize({ width, height: 844 });
    const verifyEnv = await emulateSafeArea(page, inset);
    await mockSession(page);
    await page.route('**/api/admin/logout', (r) =>
      r.fulfill({ status: 503, json: { error: 'unavailable' } }),
    );
    for (const [route, title] of [
      ['/inventory', 'Inventory'],
      ['/catalog/products', 'Catalog'],
      ['/staff', 'Staff'],
      ['/more', 'More'],
    ] as const) {
      await page.goto(route);
      await verifyEnv();
      const heading = page.getByRole('heading', { name: title, exact: true });
      await expect(heading).toBeVisible();
      expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(inset + 4);
      await page.screenshot({
        path: info.outputPath(`${title.toLowerCase()}-${width}-inset-${inset}.png`),
        animations: 'disabled',
      });
      await expectSafeSurface(page, inset);
    }
    await page.getByRole('button', { name: 'User menu' }).click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    const toast = page.getByText('Sign-out could not complete. Reconnect and try again.');
    await expect(toast).toBeVisible();
    const toaster = page.locator('[data-sonner-toaster][data-y-position="top"]');
    expect((await toaster.boundingBox())!.y).toBeGreaterThanOrEqual(inset + 16);
    // Sonner enters from above; wait for its real transition to settle. The
    // opaque status-bar surface also masks the transition while it enters.
    await expect.poll(async () => (await toast.boundingBox())!.y).toBeGreaterThanOrEqual(inset + 8);
    await page.screenshot({
      path: info.outputPath(`notice-${width}-inset-${inset}.png`),
      animations: 'disabled',
    });
  });
}

test('safe-area stays opaque during scroll and has no zero-inset phone spacer', async ({
  page,
  context,
}, info) => {
  const { emulateSafeArea, expectSafeSurface } = await import('./mobileSafeArea');
  const { blockExternal, setupAdmin } = await import('./ui-redesign-visual-fixtures');
  await blockExternal(context);
  await page.setViewportSize({ width: 390, height: 640 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const verify = await emulateSafeArea(page, 59);
  await setupAdmin(page, info.project.use.baseURL as string);
  await verify();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(80);
  await expectSafeSurface(page, 59);
  await page.screenshot({
    path: info.outputPath('purchasing-scroll-dark-59.png'),
    animations: 'disabled',
  });
  await page.locator('.direct-purchase-row').last().click();
  const back = page.getByRole('link', { name: /Back to purchases/i });
  await expect(back).toBeVisible();
  expect((await back.boundingBox())!.y).toBeGreaterThanOrEqual(63);
  await page.screenshot({
    path: info.outputPath('purchase-detail-dark-59.png'),
    animations: 'disabled',
  });
  const verifyZero = await emulateSafeArea(page, 0, 0);
  await verifyZero();
  await back.click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expectSafeSurface(page, 0);
  const heading = page.getByRole('heading', { name: 'Purchasing', exact: true });
  expect((await heading.boundingBox())!.y).toBeLessThan(32);
  await page.screenshot({
    path: info.outputPath('purchasing-zero-inset-dark.png'),
    animations: 'disabled',
  });
});

test('safe-area protects every remaining Admin workspace heading on a notched phone', async ({
  page,
  context,
}, info) => {
  const { emulateSafeArea, expectSafeSurface } = await import('./mobileSafeArea');
  const { blockExternal } = await import('./ui-redesign-visual-fixtures');
  await blockExternal(context);
  await page.setViewportSize({ width: 390, height: 844 });
  const verify = await emulateSafeArea(page, 59);
  await mockSession(page);
  for (const [route, title] of [
    ['/', 'Home'],
    ['/orders', 'Orders'],
    ['/customers', 'Customers'],
    ['/purchasing', 'Purchasing'],
    ['/delivery', 'Delivery'],
    ['/finance', 'Finance'],
    ['/reports', 'Reports'],
    ['/whatsapp', 'WhatsApp'],
  ] as const) {
    await page.goto(route);
    await verify();
    const heading = page.getByRole('heading', { name: title, exact: true });
    await expect(heading).toBeVisible();
    expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(63);
    await expectSafeSurface(page, 59);
    await page.screenshot({
      path: info.outputPath(`${title.toLowerCase()}-390-inset-59.png`),
      animations: 'disabled',
    });
  }
});
