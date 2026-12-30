import { expect, test, type Page } from '@playwright/test';

const shopId = '11111111-1111-4111-8111-111111111111';
const catalogUrl = 'https://catalog.test/functions/v1/catalog-public';
const identity = {
  displayName: 'Published Burger Shop',
  address: '15 New Road, Cairo',
  phone: '+201012345678',
  latitude: 29.97,
  longitude: 31.32,
};
const ordering = {
  available: true,
  temporaryClosed: false,
  onlineOrdersPaused: false,
  minimumOrderMinor: 0,
  fulfillmentPreferences: ['PICKUP'],
  paymentPreferences: ['CASH'],
};
const schedule = {
  timezone: 'Africa/Cairo',
  weeklyHours: [
    {
      serviceKind: 'OPEN',
      dayOfWeek: 0,
      opensLocal: '19:54:50',
      closesLocal: '22:54:56',
      active: true,
    },
    {
      serviceKind: 'OPEN',
      dayOfWeek: 4,
      opensLocal: '15:00:00',
      closesLocal: '03:00:00',
      active: true,
    },
    { serviceKind: 'OPEN', dayOfWeek: 6, opensLocal: '12:00', closesLocal: '23:00', active: false },
    {
      serviceKind: 'ONLINE',
      dayOfWeek: 2,
      opensLocal: '11:00',
      closesLocal: '16:00',
      active: true,
    },
  ],
  specialHours: [
    {
      serviceKind: 'OPEN',
      serviceDate: '2099-12-25',
      closed: true,
      opensLocal: null,
      closesLocal: null,
    },
    {
      serviceKind: 'OPEN',
      serviceDate: '2099-12-31',
      closed: false,
      opensLocal: '16:00',
      closesLocal: '01:30',
    },
    {
      serviceKind: 'DELIVERY',
      serviceDate: '2099-12-26',
      closed: true,
      opensLocal: null,
      closesLocal: null,
    },
  ],
};

async function mockCatalog(page: Page, shop: Record<string, unknown>, policy = ordering) {
  await page.route(`${catalogUrl}**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        schemaVersion: 2,
        shopId,
        revision: 'c'.repeat(64),
        categories: [],
        products: [],
        modifiers: [],
        productModifierLinks: [],
        comboBeverageOptions: [],
        shop,
        ordering: policy,
      }),
    }),
  );
}

for (const width of [390, 1440]) {
  test.describe(`published restaurant settings, width ${width}`, () => {
    test.use({ viewport: { width, height: 844 } });

    test('renders seven days, exact current published hours and special exceptions on home and Menu', async ({
      page,
    }, testInfo) => {
      await mockCatalog(page, { ...identity, ...schedule });
      await page.goto('/');
      const footer = page.locator('footer');
      const hours = footer.getByRole('list', { name: 'Opening hours', exact: true });
      await expect(hours).toBeVisible();
      await expect(hours.getByRole('listitem')).toHaveCount(7);
      await expect(hours.getByRole('listitem').nth(0)).toHaveText(/Sunday.*7:54 PM.*10:54 PM/);
      await expect(hours.getByRole('listitem').nth(1)).toHaveText(/Monday.*Closed/);
      await expect(hours.getByRole('listitem').nth(2)).toHaveText(/Tuesday.*Closed/);
      await expect(hours.getByRole('listitem').nth(4)).toHaveText(
        /Thursday.*3:00 PM.*3:00 AM.*next day/,
      );
      await expect(hours.getByRole('listitem').nth(6)).toHaveText(/Saturday.*Closed/);
      await expect(footer.getByText('25 December 2099')).toBeVisible();
      await expect(footer.getByText('31 December 2099')).toBeVisible();
      await expect(footer.getByText('26 December 2099')).toHaveCount(0);
      await expect(footer.getByText(identity.displayName, { exact: true })).toBeVisible();
      await footer.scrollIntoViewIfNeeded();
      expect(await footer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await footer.screenshot({ path: testInfo.outputPath('opening-hours-footer.png') });
      await page.getByRole('link', { name: 'Explore our menu' }).click();
      await expect(footer.getByRole('list', { name: 'Opening hours', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Restaurant info →' }).click();
      const info = page.getByRole('dialog', { name: 'Restaurant information' });
      await expect(
        info.getByRole('list', { name: 'Opening hours', exact: true }).getByRole('listitem'),
      ).toHaveCount(7);
      await expect(info.getByText(identity.address)).toBeVisible();
      expect(
        await info.locator('.menu-modal-body').evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await info.screenshot({ path: testInfo.outputPath('restaurant-information.png') });
      await expect(info.getByRole('link', { name: /Contact/ })).toHaveAttribute(
        'href',
        'tel:+201012345678',
      );
    });

    test('refresh displays changed published identity, hours and temporary closure without navigating', async ({
      page,
    }) => {
      const currentShop = { ...identity, ...schedule };
      const currentOrdering = { ...ordering };
      await mockCatalog(page, currentShop, currentOrdering);
      await page.goto('/menu', { waitUntil: 'networkidle' });
      const footer = page.locator('footer');
      await expect(footer.getByText(identity.displayName, { exact: true })).toBeVisible();
      await expect(
        footer
          .getByRole('list', { name: 'Opening hours', exact: true })
          .getByRole('listitem')
          .nth(0),
      ).toHaveText(/Sunday.*7:54 PM/);
      currentShop.displayName = 'Updated shop';
      currentShop.address = 'New published street';
      currentShop.phone = '+201155555555';
      currentShop.weeklyHours = [
        {
          serviceKind: 'OPEN',
          dayOfWeek: 0,
          opensLocal: '15:00',
          closesLocal: '03:00',
          active: true,
        },
      ];
      currentShop.specialHours = [];
      currentOrdering.available = false;
      currentOrdering.temporaryClosed = true;
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(footer.getByText('Updated shop', { exact: true })).toBeVisible();
      await expect(footer.getByText('New published street')).toBeVisible();
      await expect(
        footer
          .getByRole('list', { name: 'Opening hours', exact: true })
          .getByRole('listitem')
          .nth(0),
      ).toHaveText(/Sunday.*3:00 PM.*3:00 AM/);
      await expect(footer.getByRole('link', { name: 'Call us' })).toHaveAttribute(
        'href',
        'tel:+201155555555',
      );
      await expect(footer.getByText("We're temporarily closed.")).toBeVisible();
    });

    test('does not fabricate unpublished schedule, phone, directions or pickup availability', async ({
      page,
    }) => {
      await mockCatalog(
        page,
        { ...identity, address: null, phone: null, latitude: null, longitude: null },
        { ...ordering, available: false, onlineOrdersPaused: true },
      );
      await page.goto('/menu');
      const footer = page.locator('footer');
      await expect(footer.getByText('Opening hours unavailable')).toBeVisible();
      await expect(footer.getByText('Online orders are currently paused.')).toBeVisible();
      await expect(footer.locator('a[href^="tel:"]')).toHaveCount(0);
      await expect(footer.locator('a[href*="wa.me"]')).toHaveCount(0);
      await expect(footer.getByRole('link', { name: 'Location' })).toHaveCount(0);
      await expect(page.getByText('Daily · 3 PM – 3 AM')).toHaveCount(0);
      await expect(page.getByText('Pickup orders only')).toHaveCount(0);
    });
  });
}

test('loading is not described as an unpublished schedule or closure', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`${catalogUrl}**`, async (route) => {
    await held;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        schemaVersion: 2,
        shopId,
        revision: 'c'.repeat(64),
        categories: [],
        products: [],
        modifiers: [],
        productModifierLinks: [],
        comboBeverageOptions: [],
        shop: { ...identity, ...schedule },
        ordering,
      }),
    });
  });
  try {
    await page.goto('/menu');
    const footer = page.locator('footer');
    await expect(footer.getByText('Loading opening hours…')).toBeVisible();
    await expect(footer.getByText('Opening hours unavailable')).toHaveCount(0);
    await expect(footer.getByText('Checking current menu availability…')).toBeVisible();
    release();
    await expect(footer.getByRole('list', { name: 'Opening hours', exact: true })).toBeVisible();
    await expect(footer.getByText('Accepting pickup orders')).toBeVisible();
  } finally {
    release();
  }
});

test('restaurant info consistently shows checking during catalog revalidation', async ({
  page,
}) => {
  let hold = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`${catalogUrl}**`, async (route) => {
    if (hold) await held;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        schemaVersion: 2,
        shopId,
        revision: 'c'.repeat(64),
        categories: [],
        products: [],
        modifiers: [],
        productModifierLinks: [],
        comboBeverageOptions: [],
        shop: { ...identity, ...schedule },
        ordering,
      }),
    });
  });
  try {
    await page.goto('/menu', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Restaurant info →' }).click();
    const info = page.getByRole('dialog', { name: 'Restaurant information' });
    await expect(info.getByText('Accepting pickup orders')).toBeVisible();
    hold = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(info.getByText('Checking current menu availability…')).toBeVisible();
    await expect(info.getByText('Checking pickup and delivery availability…')).toBeVisible();
    await expect(
      info.getByText('Pickup and delivery availability could not be confirmed.'),
    ).toHaveCount(0);
    release();
    await expect(info.getByText('Accepting pickup orders')).toBeVisible();
  } finally {
    release();
  }
});
