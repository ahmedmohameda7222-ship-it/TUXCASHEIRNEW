import { expect, test, type BrowserContext, type Route } from '@playwright/test';
import catalog from '../menu/fixtures/approved-v14-catalog.json';

const idA = 'c6100000-0000-4000-8000-000000000001',
  idB = 'c6100000-0000-4000-8000-000000000002';
const now = '2026-12-28T15:00:00Z';
const makeIdentity = (id: string, email: string) => ({
  user: {
    id,
    aud: 'authenticated',
    role: 'authenticated',
    email,
    email_confirmed_at: now,
    created_at: now,
    updated_at: now,
    app_metadata: { provider: 'email' },
    user_metadata: {},
    identities: [],
  },
  jwt:
    [
      { alg: 'HS256', typ: 'JWT' },
      {
        sub: id,
        role: 'authenticated',
        aud: 'authenticated',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
    ]
      .map((x) => Buffer.from(JSON.stringify(x)).toString('base64url'))
      .join('.') + '.fixture',
});
const a = makeIdentity(idA, 'a@example.invalid'),
  b = makeIdentity(idB, 'b@example.invalid');
const tokenSignup = 'pkce_' + 'a'.repeat(56),
  tokenRecovery = 'pkce_' + 'b'.repeat(56),
  tokenExpired = 'pkce_' + 'c'.repeat(56),
  tokenDelayed = 'pkce_' + 'd'.repeat(56);
function session(identity: typeof a) {
  return {
    access_token: identity.jwt,
    refresh_token: 'fixture-refresh-' + identity.user.id,
    token_type: 'bearer',
    expires_in: 3600,
    user: identity.user,
  };
}
function href(type: 'signup' | 'recovery', token: string) {
  return '/account/email-action#type=' + type + '&token_hash=' + token;
}
async function install(context: BrowserContext) {
  let verifyCalls = 0,
    updates = 0,
    release: undefined | (() => void),
    held = false,
    password = 'fixture-old-password';
  const used = new Set<string>();
  const respond = (route: Route, value: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(value),
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET,POST,PUT,PATCH,OPTIONS',
      },
    });
  await context.route('https://catalog.test/**', (r) => respond(r, catalog));
  await context.route('https://customer-auth.test/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (request.method() === 'OPTIONS') return respond(route, {});
    if (url.pathname === '/auth/v1/verify') {
      expect(request.method()).toBe('POST');
      expect(request.headers().referer).toBeUndefined();
      verifyCalls++;
      const { token_hash, type } = request.postDataJSON();
      if (
        used.has(token_hash) ||
        token_hash === tokenExpired ||
        !(
          (type === 'signup' && token_hash === tokenSignup) ||
          (type === 'recovery' && (token_hash === tokenRecovery || token_hash === tokenDelayed))
        )
      )
        return respond(route, { message: 'Invalid or expired link', code: 'otp_expired' }, 403);
      used.add(token_hash);
      if (token_hash === tokenDelayed) {
        held = true;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      await respond(route, session(a)).catch(() => undefined);
      return;
    }
    if (url.pathname === '/auth/v1/token') {
      const body = request.postDataJSON();
      const identity = body.email === b.user.email ? b : a;
      if (identity === a && body.password !== password)
        return respond(route, { message: 'Invalid login' }, 400);
      return respond(route, session(identity));
    }
    const auth = request.headers().authorization;
    const identity = auth === 'Bearer ' + a.jwt ? a : auth === 'Bearer ' + b.jwt ? b : null;
    if (!identity) return respond(route, {}, 401);
    if (url.pathname === '/auth/v1/user') {
      if (request.method() === 'PUT') {
        expect(identity).toBe(a);
        password = request.postDataJSON().password;
        updates++;
      }
      return respond(route, identity.user);
    }
    if (url.pathname === '/auth/v1/logout') return respond(route, {});
    if (url.pathname === '/rest/v1/menu_customer_profiles')
      return respond(route, [
        {
          user_id: identity.user.id,
          name: identity === a ? 'Customer A' : 'Customer B',
          contact_number: '01012345678',
        },
      ]);
    if (url.pathname === '/rest/v1/menu_customer_saved_addresses') return respond(route, []);
    if (url.pathname === '/rest/v1/rpc/read_tux_menu_customer_history_v1')
      return respond(route, { schemaVersion: 1, orders: [], nextCursor: null });
    return respond(route, {}, 404);
  });
  return {
    calls: () => verifyCalls,
    updates: () => updates,
    held: () => held,
    release: () => release?.(),
  };
}
test('cross-device confirmation requires a click, scrubs URL, permits normal sign-in and rejects replay', async ({
  page,
  context,
}, info) => {
  const auth = await install(context);
  await page.goto(href('signup', tokenSignup));
  await expect(page.getByRole('heading', { name: 'Confirm your email' })).toBeVisible();
  await expect(page).toHaveURL(/\/account\/email-action$/);
  expect(auth.calls()).toBe(0);
  await expect(page.getByRole('button', { name: 'Confirm email' })).toBeEnabled();
  // This browser never requested the original email. Verification works without a local PKCE verifier.
  expect(
    await page.evaluate(() => localStorage.getItem('tux-menu-customer-auth-v1-code-verifier')),
  ).toBeNull();
  await page.getByRole('button', { name: 'Confirm email' }).click();
  await expect(
    page.getByRole('heading', { name: 'Your account has been successfully verified' }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Your account has been successfully verified' }),
  ).toHaveCSS('color', 'rgb(35, 114, 58)');
  expect(auth.calls()).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('tux-menu-customer-auth-v1'))).toBeNull();
  await page.screenshot({ path: info.outputPath('confirm-email-success.png') });
  await page.getByRole('link', { name: 'Back to login', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.goto(href('signup', tokenSignup));
  await page.getByRole('button', { name: 'Confirm email' }).click();
  await expect(page.getByRole('alert')).toContainText('invalid, expired or already used');
  await expect(page.getByRole('alert')).toHaveCSS('color', 'rgb(141, 16, 27)');
  await expect(
    page.getByRole('heading', { name: 'Your account has been successfully verified' }),
  ).toHaveCount(0);
  expect(auth.calls()).toBe(2);
  await page.screenshot({ path: info.outputPath('confirm-email-expired.png') });
});
test('fresh-device recovery pins the exact email session and never installs it in main auth', async ({
  page,
  context,
}, info) => {
  const auth = await install(context);
  await page.goto(href('recovery', tokenRecovery));
  expect(auth.calls()).toBe(0);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('tux-menu-customer-auth-v1'))).toBeNull();
  await page.getByLabel('New password', { exact: true }).fill('fixture-new-password');
  await page.getByRole('button', { name: 'Show new password' }).click();
  await expect(page.getByLabel('New password', { exact: true })).toHaveAttribute('type', 'text');
  await expect(page.getByLabel('Confirm password', { exact: true })).toHaveAttribute(
    'type',
    'password',
  );
  await page.getByLabel('Confirm password', { exact: true }).fill('wrong-confirmation');
  await page.getByRole('button', { name: 'Show confirm password' }).click();
  await page.getByRole('button', { name: 'Update password' }).click();
  await expect(page.getByRole('alert')).toContainText('Passwords do not match');
  expect(auth.updates()).toBe(0);
  await page.getByLabel('Confirm password', { exact: true }).fill('fixture-new-password');
  await page.getByRole('button', { name: 'Update password' }).click();
  await expect(page.getByRole('heading', { name: 'Password updated' })).toBeVisible();
  expect(auth.updates()).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('tux-menu-customer-auth-v1'))).toBeNull();
  await page.screenshot({ path: info.outputPath('reset-password-success.png') });
  await page.getByRole('link', { name: 'Sign in', exact: true }).click();
  await page.getByLabel('Email', { exact: true }).fill(a.user.email);
  await page.getByLabel('Password', { exact: true }).fill('fixture-old-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Could not sign in');
  await page.getByLabel('Password', { exact: true }).fill('fixture-new-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'My account' })).toBeVisible();
});
test('malformed, wrong-purpose and expired email links fail closed', async ({ page, context }) => {
  const auth = await install(context);
  await page.goto('/account/email-action#type=email&token_hash=' + tokenRecovery);
  await expect(page.getByRole('alert')).toContainText('invalid, expired or already used');
  await expect(page.getByRole('alert')).toHaveCSS('color', 'rgb(141, 16, 27)');
  await expect(page).toHaveURL(/\/account\/email-action$/);
  expect(auth.calls()).toBe(0);
  await page.goto('/account');
  await page.goto(href('signup', tokenRecovery));
  await page.getByRole('button', { name: 'Confirm email' }).click();
  await expect(page.getByRole('alert')).toContainText('invalid, expired or already used');
  await page.goto('/account');
  await page.goto(href('recovery', tokenExpired));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toContainText('invalid, expired or already used');
  expect(auth.calls()).toBe(2);
  expect(auth.updates()).toBe(0);
});
test('another account signing in during a delayed old email action cannot receive recovery authority', async ({
  page,
  context,
}, info) => {
  const auth = await install(context);
  await page.goto(href('recovery', tokenDelayed));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect.poll(auth.held).toBe(true);
  const second = await context.newPage();
  await second.goto('/account');
  await second.getByLabel('Email', { exact: true }).fill(b.user.email);
  await second.getByLabel('Password', { exact: true }).fill('fixture-password');
  await second.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(second.getByText('Customer B', { exact: true })).toBeVisible();
  auth.release();
  await expect(page.getByRole('alert')).toContainText('Another account is signed in');
  await expect(page.getByLabel('New password', { exact: true })).toHaveCount(0);
  expect(auth.updates()).toBe(0);
  expect(await second.evaluate(() => localStorage.getItem('tux-menu-customer-auth-v1'))).toContain(
    idB,
  );
  await page.screenshot({ path: info.outputPath('cross-account-denied.png') });
  await second.close();
});

test('legacy confirmation callback never overwrites an existing main session or claims success', async ({
  page,
  context,
}) => {
  const auth = await install(context);
  await page.goto('/account/confirm?code=fixture-code');
  await expect(page).toHaveURL(/\/account\/confirm$/);
  await expect(page.getByRole('heading', { name: 'Confirm your account' })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Your account has been successfully verified' }),
  ).toHaveCount(0);
  await page.getByRole('link', { name: 'Sign in', exact: true }).click();
  await page.getByLabel('Email', { exact: true }).fill(b.user.email);
  await page.getByLabel('Password', { exact: true }).fill('fixture-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByText('Customer B', { exact: true })).toBeVisible();
  await page.goto('/account/confirm?code=another-fixture-code');
  await expect(page).toHaveURL(/\/account\/confirm$/);
  await expect(
    page.getByText('Your current session has not been changed.', { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Your account has been successfully verified' }),
  ).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('tux-menu-customer-auth-v1'))).toContain(
    idB,
  );
  expect(auth.calls()).toBe(0);
});

test('verified-email success does not route into another account signed in afterward', async ({
  page,
  context,
}) => {
  const auth = await install(context);
  await page.goto(href('signup', tokenSignup));
  await page.getByRole('button', { name: 'Confirm email' }).click();
  await expect(
    page.getByRole('heading', { name: 'Your account has been successfully verified' }),
  ).toBeVisible();
  expect(auth.calls()).toBe(1);
  const second = await context.newPage();
  await second.goto('/account');
  await second.getByLabel('Email', { exact: true }).fill(b.user.email);
  await second.getByLabel('Password', { exact: true }).fill('fixture-password');
  await second.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(second.getByText('Customer B', { exact: true })).toBeVisible();
  await expect(
    page.getByText('Another account is signed in. Sign out before signing in to this account.'),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to login', exact: true })).toHaveCount(0);
  expect(await second.evaluate(() => localStorage.getItem('tux-menu-customer-auth-v1'))).toContain(
    idB,
  );
  await second.close();
});
