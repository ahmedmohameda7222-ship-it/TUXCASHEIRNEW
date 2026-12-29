import { createHash } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';
import catalog from '../menu/fixtures/approved-v14-catalog.json';

const origin = 'http://127.0.0.1:4179';
const uid = 'c3300000-0000-4000-8000-000000000033';
const email = 'fixture-google@example.invalid';
const now = '2026-12-27T15:00:00Z';
const jwt =
  [
    JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
    JSON.stringify({
      sub: uid,
      role: 'authenticated',
      aud: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ]
    .map((v) => Buffer.from(v).toString('base64url'))
    .join('.') + '.fixture';
const googleUser = {
  id: uid,
  aud: 'authenticated',
  role: 'authenticated',
  email,
  email_confirmed_at: now,
  created_at: now,
  updated_at: now,
  app_metadata: { provider: 'google', providers: ['google'] },
  user_metadata: { tux_name: 'Forged name', tux_contact_number: '01098765432', role: 'owner' },
  identities: [],
};
const linkedUser = {
  ...googleUser,
  app_metadata: { provider: 'email', providers: ['email', 'google'] },
};

type Mode = 'new' | 'linked' | 'denied' | 'exchange-error';
async function fixture(page: Page, mode: Mode) {
  const user = mode === 'linked' ? linkedUser : googleUser;
  let profile: Record<string, unknown> | null =
    mode === 'linked'
      ? { user_id: uid, name: 'Existing customer', contact_number: '01012345678' }
      : null;
  let authorizations = 0,
    exchanges = 0,
    profileWrites = 0,
    historyReads = 0,
    resetRequests = 0;
  let challenge = '';
  const respond = (route: Route, value: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(value),
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS',
      },
    });
  await page.route('https://catalog.test/**', (route) => respond(route, catalog));
  await page.route('https://customer-auth.test/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      method = request.method();
    if (method === 'OPTIONS') return respond(route, {});
    if (url.pathname === '/auth/v1/authorize') {
      authorizations++;
      expect(url.searchParams.get('provider')).toBe('google');
      expect(url.searchParams.get('redirect_to')).toBe(origin + '/account/google');
      expect(url.searchParams.get('code_challenge_method')).toBe('s256');
      expect(new Set(url.searchParams.get('scopes')!.split(' '))).toEqual(
        new Set(['openid', 'email', 'profile']),
      );
      challenge = url.searchParams.get('code_challenge')!;
      expect(challenge.length).toBe(43);
      return route.fulfill({
        status: 302,
        headers: {
          location:
            origin +
            '/account/google' +
            (mode === 'denied'
              ? '#error=access_denied&error_description=DO_NOT_DISPLAY_RAW_PROVIDER_ERROR'
              : '?code=fixture-code'),
        },
      });
    }
    if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'pkce') {
      exchanges++;
      const p = request.postDataJSON();
      if (p.auth_code !== 'fixture-code') return respond(route, { error: 'invalid_grant' }, 400);
      expect(p.auth_code).toBe('fixture-code');
      expect(createHash('sha256').update(p.code_verifier).digest('base64url')).toBe(challenge);
      if (mode === 'exchange-error')
        return respond(
          route,
          { error: 'invalid_grant', error_description: 'DO_NOT_DISPLAY_RAW_PROVIDER_ERROR' },
          400,
        );
      return respond(route, {
        access_token: jwt,
        refresh_token: 'fixture-google-refresh',
        token_type: 'bearer',
        expires_in: 3600,
        user,
      });
    }
    if (url.pathname === '/auth/v1/recover') {
      expect(request.postDataJSON().email).toBe(email);
      resetRequests++;
      return respond(route, {});
    }
    if (url.pathname === '/auth/v1/user') {
      expect(request.headers().authorization).toBe('Bearer ' + jwt);
      return respond(route, user);
    }
    if (url.pathname === '/auth/v1/logout') return respond(route, {});
    if (url.pathname === '/rest/v1/menu_customer_profiles') {
      expect(request.headers().authorization).toBe('Bearer ' + jwt);
      if (method === 'GET') return respond(route, profile ? [profile] : []);
      profileWrites++;
      const body = request.postDataJSON();
      expect(body).toEqual({ name: 'Real customer', contact_number: '01012345678' });
      profile = { user_id: uid, ...body };
      return respond(route, [profile]);
    }
    if (url.pathname === '/rest/v1/menu_customer_saved_addresses') return respond(route, []);
    if (url.pathname === '/rest/v1/rpc/read_tux_menu_customer_history_v1') {
      expect(request.headers().authorization).toBe('Bearer ' + jwt);
      historyReads++;
      return respond(route, { schemaVersion: 1, orders: [], nextCursor: null });
    }
    return respond(route, {}, 404);
  });
  return {
    counts: () => ({ authorizations, exchanges, profileWrites, historyReads, resetRequests }),
  };
}

test('Google PKCE registration requires explicit customer contact; no editable metadata or guest history auto-link', async ({
  page,
}, info) => {
  const f = await fixture(page, 'new');
  await page.goto('/account');
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('google-signin.png'), fullPage: true });
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page.getByRole('heading', { name: 'Your contact details' })).toBeVisible();
  await expect(page.getByLabel('Your name')).toHaveValue('');
  await expect(page.getByLabel('Contact number')).toHaveValue('');
  await page.screenshot({ path: info.outputPath('google-contact.png'), fullPage: true });
  expect(f.counts()).toEqual({
    authorizations: 1,
    exchanges: 1,
    profileWrites: 0,
    historyReads: 0,
    resetRequests: 0,
  });
  expect(new URL(page.url()).search).toBe('');
  await page.getByLabel('Your name').fill('Real customer');
  await page.getByLabel('Contact number').fill('01012345678');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByText('Real customer', { exact: true })).toBeVisible();
  await expect(page.getByText('Order history', { exact: true })).toBeVisible();
  await expect.poll(() => f.counts().profileWrites).toBe(1);
  await page.reload();
  await expect(page.getByText('Real customer', { exact: true })).toBeVisible();
  expect(f.counts().profileWrites).toBe(1);
  await page.getByRole('button', { name: 'Set or reset password' }).click();
  await expect(
    page.getByText('If your account can receive email, you will receive a password reset link.'),
  ).toBeVisible();
  expect(f.counts().resetRequests).toBe(1);
});

test('linked Google login keeps existing Supabase UID profile and does not create duplicates', async ({
  page,
}) => {
  const f = await fixture(page, 'linked');
  await page.goto('/account');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page.getByText('Existing customer', { exact: true })).toBeVisible();
  expect(f.counts().historyReads).toBe(0);
  await expect(page.getByRole('button', { name: 'Change password' })).toBeVisible();
  await page.getByRole('link', { name: 'View order history' }).click();
  await expect.poll(() => f.counts().historyReads).toBeGreaterThan(0);
  expect(f.counts().profileWrites).toBe(0);
});

for (const mode of ['denied', 'exchange-error'] as const)
  test(`Google ${mode} shows safe retry without raw provider data`, async ({ page }) => {
    const f = await fixture(page, mode);
    await page.goto('/account');
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(
      page.getByText('Could not sign in with Google. Try again or use your email.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeEnabled();
    expect(new URL(page.url()).search + new URL(page.url()).hash).toBe('');
    await expect(page.getByText('DO_NOT_DISPLAY_RAW_PROVIDER_ERROR')).toHaveCount(0);
    expect(f.counts().profileWrites).toBe(0);
  });

test('callback in another browser without a verifier cannot exchange or register', async ({
  page,
}) => {
  const f = await fixture(page, 'new');
  await page.goto('/account/google?code=unsolicited-code');
  await expect(
    page.getByText('Could not sign in with Google. Try again or use your email.'),
  ).toBeVisible();
  expect(new URL(page.url()).search).toBe('');
  expect(f.counts().exchanges).toBe(0);
  expect(f.counts().profileWrites).toBe(0);
});

test('implicit token fragment cannot authenticate the PKCE-only Google callback', async ({
  page,
}) => {
  const f = await fixture(page, 'new');
  await page.goto(
    '/account/google#access_token=untrusted&refresh_token=untrusted&expires_in=3600&token_type=bearer',
  );
  await expect(
    page.getByText('Could not sign in with Google. Try again or use your email.'),
  ).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  expect(f.counts().exchanges).toBe(0);
  expect(f.counts().profileWrites).toBe(0);
});

test('a different auth flow verifier does not authorize an unsolicited Google callback', async ({
  page,
}) => {
  const f = await fixture(page, 'new');
  await page.addInitScript(() =>
    localStorage.setItem('tux-menu-customer-auth-v1-code-verifier', JSON.stringify('v'.repeat(43))),
  );
  await page.goto('/account/google?code=unsolicited-code');
  await expect(
    page.getByText('Could not sign in with Google. Try again or use your email.'),
  ).toBeVisible();
  expect(f.counts().exchanges).toBe(0);
  expect(f.counts().profileWrites).toBe(0);
});
