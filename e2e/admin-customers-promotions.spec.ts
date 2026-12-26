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
  completedOrderValueMinor: 42500,
  lastOrderAt: '2026-12-26T12:00:00Z',
};
const other = {
  ...customer,
  id: otherId,
  displayName: 'Nour Hassan',
  normalizedPhone: '+201099999999',
  orderCount: 0,
  completedOrderValueMinor: 0,
  lastOrderAt: null,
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
                { id: otherShopId, name: 'Other shop', active: true, temporaryClosed: false },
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
    return route.fulfill({
      json: {
        customers: rows.filter((c) =>
          `${c.displayName} ${c.normalizedPhone}`.toLowerCase().includes(search),
        ),
      },
    });
  });
  return { calls, commands };
}
for (const width of [360, 390, 768, 1024, 1440])
  test(`customer list and real history stay usable at ${width}px`, async ({ page }) => {
    const { calls } = await mock(page);
    await page.setViewportSize({ width, height: 900 });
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
    if (process.env['CUSTOMER_SCREENSHOTS'] && [390, 1440].includes(width))
      await page.screenshot({ path: `/tmp/tux-customers-detail-${width}.png`, fullPage: true });
  });
test('legacy CRM settings link returns to customer directory without CRM requests', async ({
  page,
}) => {
  const { calls } = await mock(page);
  await page.goto('/customers/settings');
  await expect(page).toHaveURL(/\/customers$/);
  await expect(page.getByText('Mona Saleh')).toBeVisible();
  expect(calls).toEqual(['directory']);
});
test('search is debounced and shop change clears stale records', async ({ page }) => {
  await mock(page, { twoShops: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/customers');
  await expect(page.getByText('Mona Saleh')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search customers' }).fill('Nour');
  await expect(page.getByText('Mona Saleh')).toHaveCount(0);
  await expect(page.getByText('Nour Hassan')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search customers' }).clear();
  await expect(page.getByText('Mona Saleh')).toBeVisible();
  await page.locator('.shop-switcher select').selectOption(otherShopId);
  await expect(page.getByText('Other shop customer')).toBeVisible();
  await expect(page.getByText('Mona Saleh')).toHaveCount(0);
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
  await expect(page.getByText('0 loaded customers')).toBeVisible();
});
test('failed directory offers working retry', async ({ page }) => {
  await mock(page, { fail: true });
  await page.goto('/customers');
  await expect(page.getByText('Customers could not be loaded')).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('Mona Saleh')).toBeVisible();
});
