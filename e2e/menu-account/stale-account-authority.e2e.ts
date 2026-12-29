import { expect, test, type Route } from '@playwright/test';
import catalog from '../menu/fixtures/approved-v14-catalog.json';

// A real SDK lookup is deliberately delayed after an authenticated action starts.
// A sign-out must fence every later private read or write, not rely on RLS failure.
test('sign-out fences a held account verification before subsequent profile or address requests', async ({
  context,
  page,
}) => {
  const uid = 'cc000000-0000-4000-8000-000000000001';
  const addressId = 'cc000000-0000-4000-8000-000000000002';
  const user = {
    id: uid,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'fixture@example.invalid',
    email_confirmed_at: '2026-12-27T15:00:00Z',
    created_at: '2026-12-27T15:00:00Z',
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: {},
    identities: [],
  };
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
      .map((value) => Buffer.from(value).toString('base64url'))
      .join('.') + '.fixture';
  const respond = (route: Route, value: unknown, status = 200) =>
    route.fulfill({
      status,
      json: value,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
      },
    });
  let hold = false,
    signedOut = false,
    release!: () => void,
    heldStarted!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const started = new Promise<void>((r) => {
    heldStarted = r;
  });
  const stale: string[] = [];
  await context.route('https://catalog.test/**', (r) => respond(r, catalog));
  await context.route('https://customer-auth.test/**', async (route) => {
    const request = route.request(),
      u = new URL(request.url());
    if (request.method() === 'OPTIONS') return respond(route, {});
    if (u.pathname === '/auth/v1/token')
      return respond(route, {
        access_token: jwt,
        refresh_token: 'fixture-refresh',
        token_type: 'bearer',
        expires_in: 3600,
        user,
      });
    if (u.pathname === '/auth/v1/logout') {
      signedOut = true;
      return respond(route, {});
    }
    if (u.pathname === '/auth/v1/user') {
      if (hold) {
        heldStarted();
        await gate;
      }
      return respond(route, user);
    }
    if (signedOut && u.pathname.startsWith('/rest/v1/')) stale.push(u.pathname);
    if (u.pathname === '/rest/v1/menu_customer_profiles')
      return respond(route, [
        { user_id: uid, name: 'Fixture customer', contact_number: '01012345678' },
      ]);
    if (u.pathname === '/rest/v1/rpc/read_tux_menu_customer_history_v1')
      return respond(route, { schemaVersion: 1, orders: [], nextCursor: null });
    if (u.pathname === '/rest/v1/menu_customer_saved_addresses')
      return respond(route, [
        {
          id: addressId,
          auth_user_id: uid,
          address: 'Fixture Street',
          building_number: '1',
          apartment_number: null,
          landmark: null,
          latitude: 30,
          longitude: 31,
          revision: 1,
        },
      ]);
    if (u.pathname === '/rest/v1/rpc/remove_tux_menu_customer_address_v1')
      return respond(route, {});
    return respond(route, {}, 404);
  });
  await page.goto('/account');
  const a = page.getByRole('region', { name: 'Customer account' });
  await a.getByLabel('Email', { exact: true }).fill(user.email);
  await a.getByLabel('Password', { exact: true }).fill('fixture-password');
  await a.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(a.getByText('Fixture Street', { exact: true })).toBeVisible();
  // History now has its own page; the profile must be ready but must not eagerly fetch history.
  await expect(a.getByRole('link', { name: 'View order history', exact: true })).toBeVisible();
  await a.getByRole('button', { name: 'Remove address', exact: true }).click();
  hold = true;
  await a.getByRole('button', { name: 'Remove', exact: true }).click();
  await started;
  try {
    await a.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(a.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
    expect(signedOut).toBe(true);
  } finally {
    release();
  }
  // Wait for the held network response and the old operation continuation to run.
  await page.waitForTimeout(600);
  expect(stale).toEqual([]);
  await expect(a.getByText('Fixture Street', { exact: true })).toHaveCount(0);
});
