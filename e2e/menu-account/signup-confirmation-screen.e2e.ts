import { expect, test, type Page, type Route } from '@playwright/test';
import catalog from '../menu/fixtures/approved-v14-catalog.json';

const id = 'c3300000-0000-4000-8000-000000000001';
const enteredEmail = 'new-customer@example.invalid';
const now = '2026-12-27T15:00:00Z';
const user = {
  id,
  aud: 'authenticated',
  role: 'authenticated',
  email: enteredEmail,
  email_confirmed_at: now,
  created_at: now,
  updated_at: now,
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: {},
  identities: [],
};
const jwt =
  [
    { alg: 'HS256', typ: 'JWT' },
    {
      sub: id,
      role: 'authenticated',
      aud: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
  ]
    .map((value) => Buffer.from(JSON.stringify(value)).toString('base64url'))
    .join('.') + '.fixture';
const session = {
  access_token: jwt,
  refresh_token: 'fixture-refresh',
  token_type: 'bearer',
  expires_in: 3600,
  user,
};
const respond = (route: Route, value: unknown, status = 200) =>
  route.fulfill({
    status,
    json: value,
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,PUT,PATCH,OPTIONS',
    },
  });
async function setup(page: Page, mode: 'pending' | 'error' | 'session') {
  let signupCalls = 0;
  let profileCalls = 0;
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.route('https://catalog.test/**', (route) => respond(route, catalog));
  await page.route('https://customer-auth.test/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'OPTIONS') return respond(route, {});
    if (path === '/auth/v1/signup') {
      signupCalls++;
      expect(req.postDataJSON().email).toBe(enteredEmail);
      if (mode === 'error') return respond(route, { message: 'Fixture provider unavailable' }, 503);
      if (mode === 'session') return respond(route, session);
      return respond(route, { ...user, email_confirmed_at: null });
    }
    if (path === '/auth/v1/user') return respond(route, user);
    if (path === '/rest/v1/menu_customer_profiles') {
      profileCalls++;
      expect(req.headers().authorization).toBe('Bearer ' + jwt);
      return respond(route, [
        { user_id: id, name: 'Test customer', contact_number: '01012345678' },
      ]);
    }
    if (path === '/rest/v1/rpc/read_tux_menu_customer_history_v1')
      return respond(route, { schemaVersion: 1, orders: [], nextCursor: null });
    if (path === '/rest/v1/menu_customer_saved_addresses') return respond(route, []);
    return respond(route, {}, 404);
  });
  return { signupCalls: () => signupCalls, profileCalls: () => profileCalls };
}
async function submitSignup(page: Page) {
  await page.goto('/account');
  const account = page.getByRole('region', { name: 'Customer account' });
  await account.getByRole('button', { name: 'Create account' }).click();
  await account.getByLabel('Your name').fill('Test customer');
  await account.getByLabel('Contact number').fill('01012345678');
  await account.getByLabel('Email', { exact: true }).fill(enteredEmail);
  await account.getByLabel('Password', { exact: true }).fill('fixture-password');
  await account.getByLabel('Confirm password', { exact: true }).fill('fixture-password');
  await account.getByRole('button', { name: 'Create account', exact: true }).click();
  return account;
}
for (const width of [320, 390, 1440]) {
  test(`pending signup shows dedicated private confirmation screen at ${width}px`, async ({
    page,
    context,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const auth = await setup(page, 'pending');
    const account = await submitSignup(page);
    const heading = account.getByRole('heading', { name: 'Check your email' });
    await expect(heading).toBeVisible();
    await expect(heading).toBeFocused();
    await expect(account.getByText(enteredEmail, { exact: true })).toBeVisible();
    await expect(account.getByText(/If confirmation is needed/)).toBeVisible();
    await expect(account.locator('input')).toHaveCount(0);
    expect(auth.signupCalls()).toBe(1);
    expect(auth.profileCalls()).toBe(0);
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(enteredEmail);
    expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(enteredEmail);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({ path: info.outputPath(`signup-pending-${width}.png`), fullPage: true });
    const second = await context.newPage();
    await second.route(/^https:\/\//, (route) => route.abort());
    await second.goto('/account');
    await expect(second.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(second.getByText(enteredEmail, { exact: true })).toHaveCount(0);
    await second.close();
    if (width === 390) {
      await account.getByRole('link', { name: 'Back to menu' }).click();
      await expect(page).toHaveURL(/\/menu$/);
      await page.goto('/account');
      await expect(account.getByRole('heading', { name: 'Sign in' })).toBeVisible();
      await expect(account.getByLabel('Email', { exact: true })).toHaveValue('');
    } else {
      await account.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(account.getByRole('heading', { name: 'Sign in' })).toBeVisible();
      await expect(account.getByLabel('Email', { exact: true })).toHaveValue(enteredEmail);
      await expect(account.getByLabel('Password', { exact: true })).toHaveAttribute(
        'type',
        'password',
      );
      await expect(account.getByLabel('Password', { exact: true })).toHaveValue('');
    }
  });
}
test('signup provider error never claims email confirmation and retains retry form', async ({
  page,
}) => {
  const auth = await setup(page, 'error');
  const account = await submitSignup(page);
  await expect(account.getByRole('alert')).toContainText('Could not start account registration');
  await expect(account.getByRole('heading', { name: 'Check your email' })).toHaveCount(0);
  await expect(account.getByRole('button', { name: 'Create account', exact: true })).toBeEnabled();
  expect(auth.signupCalls()).toBeGreaterThan(0);
  expect(auth.profileCalls()).toBe(0);
});
test('successful immediate verified signup opens the real account rather than confirmation screen', async ({
  page,
}) => {
  const auth = await setup(page, 'session');
  const account = await submitSignup(page);
  await expect(account.getByRole('heading', { name: 'My account' })).toBeVisible();
  await expect(account.getByText('Test customer', { exact: true })).toBeVisible();
  await expect(account.getByRole('heading', { name: 'Check your email' })).toHaveCount(0);
  expect(auth.signupCalls()).toBe(1);
  expect(auth.profileCalls()).toBeGreaterThan(0);
});
