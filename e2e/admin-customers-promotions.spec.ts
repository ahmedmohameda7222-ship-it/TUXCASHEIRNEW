import { capturePremiumScreenshot, premiumVisualViewports } from './premiumVisualEvidence';
import { expect, test, type Page } from '@playwright/test';
const shopId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherShopId = '99999999-9999-4999-8999-999999999999';
const customerId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const otherId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const orderId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const session = {
  principal: {
    employeeId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    businessId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    role: 'OWNER',
    permissions: [
      'customers.view',
      'customers.merge',
      'orders.view',
      'finance.view',
      'loyalty.manage',
      'promotions.manage',
    ],
    shopIds: [shopId],
    shopSummaries: [{ id: shopId, name: 'TUX Maadi', active: true, temporaryClosed: false }],
  },
  csrfToken: 'c'.repeat(64),
};
const customer = {
  id: customerId,
  displayName: 'Mona Saleh',
  normalizedPhone: '+201012345678',
  orderCount: 2,
  lifetimeSpendMinor: 42500,
  lastOrderAt: '2026-12-26T12:00:00Z',
  lastOrderValueMinor: 42500,
  lastOrderStatus: 'DONE',
};
const other = {
  ...customer,
  id: otherId,
  displayName: 'Nour Hassan',
  normalizedPhone: '+201099999999',
  orderCount: 0,
  lifetimeSpendMinor: 0,
  lastOrderAt: null,
  lastOrderValueMinor: null,
  lastOrderStatus: null,
};
const detail = {
  ...customer,
  addresses: [{ id: 'address1', address: 'Road 9, Maadi' }],
  orders: [
    {
      id: orderId,
      displayOrderNo: 42,
      totalMinor: 42500,
      status: 'DONE',
      createdAt: '2026-12-26T12:00:00Z',
      orderType: 'Delivery',
    },
    {
      id: 'eeeeeeee-dddd-4ddd-8ddd-dddddddddddd',
      displayOrderNo: 31,
      totalMinor: 33000,
      status: 'CANCELLED',
      createdAt: '2026-12-25T12:00:00Z',
      orderType: 'Pickup',
    },
  ],
};
async function mock(
  page: Page,
  opts: { restricted?: boolean; twoShops?: boolean; empty?: boolean; fail?: boolean } = {},
) {
  const calls: string[] = [];
  const commands: unknown[] = [];
  let failures = 0;
  await page.route('**/api/admin/session', (route) =>
    route.fulfill({
      json: {
        ...session,
        principal: {
          ...session.principal,
          permissions: opts.restricted ? ['customers.view'] : session.principal.permissions,
          shopIds: opts.twoShops ? [shopId, otherShopId] : [shopId],
          shopSummaries: opts.twoShops
            ? [
                ...session.principal.shopSummaries,
                { id: otherShopId, name: 'Other shop', active: false, temporaryClosed: false },
              ]
            : session.principal.shopSummaries,
        },
      },
    }),
  );
  await page.route('**/api/admin/customers**', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (req.method() === 'POST') {
      commands.push(req.postDataJSON());
      expect(req.headers()['x-tux-admin-csrf']).toBe(session.csrfToken);
      return route.fulfill({
        json: {
          ok: true,
          survivorCustomerId: customerId,
          mergedCustomerId: otherId,
          replayed: false,
        },
      });
    }
    const view = url.searchParams.get('view') ?? '';
    calls.push(view);
    expect(['directory', 'profile']).toContain(view);
    if (view === 'profile')
      return route.fulfill({
        json: {
          customer:
            url.searchParams.get('customerId') === otherId
              ? { ...other, addresses: [], orders: [] }
              : opts.restricted
                ? { ...detail, orders: [] }
                : detail,
        },
      });
    if (opts.fail && failures < 2) {
      failures += 1;
      return route.fulfill({ status: 503, json: { error: 'unavailable' } });
    }
    const search = url.searchParams.get('q')?.toLowerCase() ?? '';
    const rows = opts.empty
      ? []
      : url.searchParams.get('shopId') === otherShopId
        ? [{ ...other, displayName: 'Other shop customer' }]
        : [customer, other];
    const matches = rows.filter((c) =>
      `${c.displayName} ${c.normalizedPhone}`.toLowerCase().includes(search),
    );
    const sorted =
      url.searchParams.get('sort') === 'spend'
        ? [...matches].sort((a, b) => b.lifetimeSpendMinor - a.lifetimeSpendMinor)
        : [...matches].sort((a, b) => a.displayName.localeCompare(b.displayName));
    return route.fulfill({
      json: {
        customers: sorted.slice(
          Number(url.searchParams.get('offset') ?? 0),
          Number(url.searchParams.get('offset') ?? 0) + Number(url.searchParams.get('limit') ?? 10),
        ),
        topCustomer: opts.restricted ? null : (rows.find((c) => c.lifetimeSpendMinor > 0) ?? null),
        totalCustomers: rows.length,
        matchingCustomers: matches.length,
        canViewSpend: !opts.restricted,
      },
    });
  });
  return { calls, commands };
}
for (const viewport of premiumVisualViewports(
  [360, 390, 768, 1024, 1440].map((width) => ({ width, height: 900 })),
)) {
  const { width, height } = viewport;
  test(`customer list and real history stay usable at ${width}px`, async ({ page }) => {
    const { calls } = await mock(page);
    await page.setViewportSize({ width, height });
    await page.goto('/customers');
    const list = page.getByRole('region', { name: 'Customer directory' });
    await expect(list.getByRole('button', { name: /Mona Saleh/ })).toBeVisible();
    await expect(list.getByText(customer.normalizedPhone, { exact: true })).toHaveCount(1);
    await expect(page.getByText('CRM settings', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Loyalty', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('article', { name: 'Customer Mona Saleh' })).toHaveCount(0);
    if (process.env['CUSTOMER_SCREENSHOTS'] && [390, 1440].includes(width))
      await page.screenshot({ path: `/tmp/tux-customers-list-${width}.png`, fullPage: true });
    await list.getByRole('button', { name: /Mona Saleh/ }).click();
    await expect(page.getByRole('article', { name: 'Customer Mona Saleh' })).toBeVisible();
    await expect(page.getByText('Road 9, Maadi')).toBeVisible();
    await expect(page.getByRole('link', { name: /#42/ })).toHaveAttribute(
      'href',
      `/orders/${orderId}`,
    );
    await expect(page.getByText(/Cancelled/)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Order history' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(calls.every((v) => ['directory', 'profile'].includes(v))).toBe(true);
    await capturePremiumScreenshot(page, 'crm');
    if (process.env['CUSTOMER_SCREENSHOTS'] && [390, 1440].includes(width))
      await page.screenshot({ path: `/tmp/tux-customers-detail-${width}.png`, fullPage: true });
  });
}
test('legacy CRM settings link returns to customer directory without CRM requests', async ({
  page,
}) => {
  const { calls } = await mock(page);
  await page.goto('/customers/settings');
  await expect(page).toHaveURL(/\/customers$/);
  await expect(page.locator('.admin-customers-directory').getByText('Mona Saleh')).toBeVisible();
  expect(calls).toEqual(['directory']);
});
test('search is debounced and inactive restaurant records remain excluded', async ({ page }) => {
  await mock(page, { twoShops: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/customers');
  await expect(page.locator('.admin-customers-directory').getByText('Mona Saleh')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search customers' }).fill('Nour');
  await expect(page.locator('.admin-customers-directory').getByText('Mona Saleh')).toHaveCount(0);
  await expect(page.getByText('Nour Hassan')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search customers' }).clear();
  await expect(page.locator('.admin-customers-directory').getByText('Mona Saleh')).toBeVisible();
  await expect(page.locator('.shop-switcher select')).toHaveCount(0);
  await expect(page.getByText('Other shop customer')).toHaveCount(0);
});
test('restricted customer reader cannot merge or drill into protected order history', async ({
  page,
}) => {
  await mock(page, { restricted: true });
  await page.goto(`/customers/${customerId}`);
  await expect(page.getByText('Mona Saleh', { exact: true }).last()).toBeVisible();
  await expect(page.getByText('Order history is not available for your access.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Merge duplicate' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /#42/ })).toHaveCount(0);
});
test('merge duplicate requires confirmation and submits canonical IDs', async ({ page }) => {
  const { commands } = await mock(page);
  await page.goto(`/customers/${customerId}`);
  await page.getByRole('button', { name: 'Merge duplicate' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Nour Hassan/ })
    .click();
  const submit = page
    .getByRole('dialog')
    .getByRole('button', { name: 'Merge customer', exact: true });
  await expect(submit).toBeDisabled();
  await page.getByRole('checkbox').check();
  await submit.click();
  await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({
    type: 'customer.merge',
    survivorCustomerId: customerId,
    mergedCustomerId: otherId,
    confirmed: true,
  });
});
test('empty directory has no fake customers', async ({ page }) => {
  await mock(page, { empty: true });
  await page.goto('/customers');
  await expect(page.getByText('No matching customers')).toBeVisible();
  await expect(page.getByText('0 customers')).toBeVisible();
});
test('failed directory offers working retry', async ({ page }) => {
  await mock(page, { fail: true });
  await page.goto('/customers');
  await expect(page.getByText('Customers could not be loaded')).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('.admin-customers-directory').getByText('Mona Saleh')).toBeVisible();
});

test('global top spender stays actionable during search and lifetime sort goes to server', async ({
  page,
}) => {
  await mock(page);
  const captured: URL[] = [];
  await page.route('**/api/admin/customers**', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('view') !== 'directory') {
      await route.fallback();
      return;
    }
    captured.push(url);
    const rich = {
      ...other,
      orderCount: 4,
      lifetimeSpendMinor: 100000,
      lastOrderAt: '2026-12-24T11:00:00Z',
      lastOrderValueMinor: 40000,
      lastOrderStatus: 'DONE',
    };
    const q = url.searchParams.get('q') ?? '';
    const customers = q
      ? [customer]
      : url.searchParams.get('sort') === 'spend'
        ? [rich, customer]
        : [customer, rich];
    await route.fulfill({
      json: {
        customers,
        topCustomer: rich,
        totalCustomers: 2,
        matchingCustomers: customers.length,
        canViewSpend: true,
      },
    });
  });
  await page.goto('/customers');
  const insights = page.getByLabel('Customer insights');
  await expect(insights).toContainText('Nour Hassan');
  await expect(insights).toContainText('EGP 1,000.00');
  await page.getByRole('combobox', { name: 'Sort customers' }).selectOption('spend');
  await expect(page.locator('.admin-customer-row').first()).toContainText('Nour Hassan');
  expect(captured.some((u) => u.searchParams.get('sort') === 'spend')).toBe(true);
  await page.getByRole('searchbox', { name: 'Search customers' }).fill('Mona');
  await expect(page.locator('.admin-customer-row')).toHaveCount(1);
  await expect(insights).toContainText('Nour Hassan');
  await page.getByRole('button', { name: 'Top spender' }).click();
  await expect(page).toHaveURL(new RegExp(`/customers/${otherId}$`));
});

test('modern ON receipt is named ON across Customer history, not internal #83', async ({
  page,
}, info) => {
  await mock(page);
  await page.route('**/api/admin/customers**', (route) => {
    const p = new URL(route.request().url()).searchParams;
    if (p.get('view') !== 'profile') return route.fallback();
    return route.fulfill({
      json: {
        customer: {
          ...detail,
          orders: [{ ...detail.orders[0], displayOrderNo: 83, displayOrderLabel: 'ON-7' }],
        },
      },
    });
  });
  await page.goto('/customers');
  await page.getByRole('button', { name: /Mona Saleh/ }).click();
  await expect(page.getByRole('link', { name: /ON-7/ })).toHaveAttribute(
    'href',
    '/orders/' + orderId,
    { timeout: 3000 },
  );
  await expect(page.getByRole('link', { name: /#83/ })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('customer-identity.png') });
});

for (const width of [390, 768, 1440])
  test(`Owner online accounts are independent and usable at ${width}px`, async ({ page }) => {
    await mock(page);
    await page.route('**/api/admin/customers**', async (route) => {
      const query = new URL(route.request().url()).searchParams;
      if (query.get('view') === 'online-accounts')
        return route.fulfill({
          json: {
            total: 10,
            matching: 10,
            accounts: [
              { id: otherId, name: 'Online Nour', contactNumber: '01012345678' },
              ...Array.from({ length: 8 }, (_, index) => ({
                id: `00000000-0000-4000-8000-00000000000${index}`,
                name: `Online customer ${index + 1}`,
                contactNumber: '01012345678',
              })),
              { id: customerId, name: 'Online Mona', contactNumber: '01012345678' },
            ],
          },
        });
      if (query.get('view') === 'online-account')
        return route.fulfill({
          json: {
            id: customerId,
            name: 'Online Mona',
            contactNumber: '01012345678',
            addresses: [
              {
                id: 'one',
                address: 'First street',
                buildingNumber: '12',
                apartmentNumber: '5',
                landmark: null,
              },
              {
                id: 'two',
                address: 'Second street',
                buildingNumber: '14',
                apartmentNumber: null,
                landmark: 'Near hospital',
              },
            ],
            orderCount: 1,
            orders: [
              {
                id: 'request',
                orderId,
                createdAt: '2026-12-26T12:00:00Z',
                orderNumber: 'ON-12',
                status: 'COLLECTED',
                totalMinor: 42500,
              },
            ],
          },
        });
      return route.fallback();
    });
    await page.setViewportSize({ width, height: width < 1101 ? 720 : 900 });
    await page.goto('/customers');
    await page.getByRole('button', { name: 'Online Accounts', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Online accounts' });
    await expect(panel.getByRole('button', { name: /Online Mona/ })).toBeVisible();
    await expect(panel.getByRole('button', { name: /Online Nour/ })).toBeVisible();
    const search = panel.getByRole('searchbox', { name: 'Search online accounts' });
    await search.fill('Online');
    await page.waitForResponse((r) => r.url().includes('q=Online'));
    const target = panel.getByRole('button', { name: /Online Mona/ });
    await target.scrollIntoViewIfNeeded();
    const scrollBefore = await page.evaluate(() => scrollY);
    await target.click();
    const detail = page.getByRole('complementary', { name: 'Online account details' });
    await expect(detail.getByText('First street')).toBeVisible();
    await expect(detail.getByText('Second street')).toBeVisible();
    await expect(detail.getByRole('heading', { name: 'Online Mona' })).toBeInViewport();
    await expect(detail.getByRole('link', { name: 'ON-12' })).toHaveAttribute(
      'href',
      `/orders/${orderId}`,
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: test.info().outputPath(`online-accounts-${width}.png`),
      fullPage: true,
    });
    if (width < 1101) {
      await expect(panel).toBeHidden();
      const backToMore = page.getByRole('link', { name: 'Back to More', exact: true });
      // Compact details use the same dedicated mobile header as ordinary customers.
      if (width < 768) await expect(backToMore).toBeHidden();
      await detail.getByRole('link', { name: /Back to online accounts/ }).click();
      await expect(panel).toBeVisible();
      if (width < 768) await expect(backToMore).toBeVisible();
      await expect(search).toHaveValue('Online');
      await expect
        .poll(async () => Math.abs((await page.evaluate(() => scrollY)) - scrollBefore))
        .toBeLessThanOrEqual(5);
      await expect(target).toBeInViewport();
      await expect(target).toBeFocused();
    } else {
      await expect(panel).toBeVisible();
      await expect(
        page.locator('.admin-record-panel[data-panel-owner="admin-online-accounts"]'),
      ).toHaveAttribute('data-panel-mode', 'split');
      await detail.getByRole('button', { name: 'Close online account details' }).click();
      await expect(detail).toBeHidden();
      await expect(search).toHaveValue('Online');
      await expect(target).toBeFocused();
    }
  });

test('visual polish keeps customer order amounts intact at 150% text size', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page);
  await page.goto('/customers');
  await page
    .getByRole('region', { name: 'Customer directory' })
    .getByRole('button', { name: /Mona Saleh/ })
    .click();
  await page.addStyleTag({ content: 'html { font-size: 150% !important; }' });
  const amount = page.locator('.admin-customer-order-list li > a > strong').first();
  await expect(amount).toContainText('425.00');
  expect(
    await amount.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return new Set(Array.from(range.getClientRects(), (rect) => rect.y)).size;
    }),
  ).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
