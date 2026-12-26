import { expect, test } from '@playwright/test';
test('retired settings/shop alias redirects to Home and exposes no branch creation', async ({
  page,
}) => {
  await page.route('**/api/admin/session', (route) =>
    route.fulfill({
      json: {
        principal: {
          employeeId: 'owner',
          businessId: 'business',
          role: 'OWNER',
          permissions: ['settings.manage', 'shops.manage'],
          shopIds: ['maadi'],
          shopSummaries: [{ id: 'maadi', name: 'TUX Maadi', active: true, temporaryClosed: false }],
        },
        csrfToken: 's'.repeat(64),
      },
    }),
  );
  await page.goto('/settings/shop');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add new shop' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Manage restaurant' })).toBeVisible();
});
