import { expect, test, type Route } from '@playwright/test';
import catalog from '../menu/fixtures/approved-v14-catalog.json';
const now = '2026-12-28T15:00:00Z';
const aId = 'c5900000-0000-4000-8000-000000000001',
  bId = 'c5900000-0000-4000-8000-000000000002';
function fixture(id: string, sessionLabel: string) {
  const user = {
    id,
    aud: 'authenticated',
    role: 'authenticated',
    email: id === aId ? 'a@example.invalid' : 'b@example.invalid',
    email_confirmed_at: now,
    created_at: now,
    updated_at: now,
    app_metadata: { provider: 'email' },
    user_metadata: {},
    identities: [],
  };
  const access_token =
    [
      { alg: 'HS256', typ: 'JWT' },
      {
        sub: id,
        session_id: sessionLabel,
        role: 'authenticated',
        aud: 'authenticated',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
    ]
      .map((x) => Buffer.from(JSON.stringify(x)).toString('base64url'))
      .join('.') + '.fixture';
  return {
    access_token,
    refresh_token: 'fixture-refresh-' + sessionLabel,
    token_type: 'bearer',
    expires_in: 3600,
    user,
  };
}
for (const target of [
  'different-subject',
  'same-subject-new-session',
  'original-recovery',
] as const) {
  test(`password recovery belongs only to its exact authenticated session: ${target}`, async ({
    context,
    page,
  }) => {
    const recovery = fixture(aId, 'recovery'),
      switched = fixture(target === 'different-subject' ? bId : aId, 'fresh-login');
    let callback = '',
      release = () => {},
      started = () => {};
    const writes: string[] = [];
    const held = new Promise<void>((r) => {
        release = r;
      }),
      signInStarted = new Promise<void>((r) => {
        started = r;
      });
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
        u = new URL(request.url());
      if (request.method() === 'OPTIONS') return respond(route, {});
      if (u.pathname === '/auth/v1/recover') {
        callback = u.searchParams.get('redirect_to') ?? '';
        return respond(route, {});
      }
      if (u.pathname === '/auth/v1/token') {
        if (u.searchParams.get('grant_type') === 'pkce') return respond(route, recovery);
        started();
        await held;
        return respond(route, switched);
      }
      const identity =
        request.headers().authorization === 'Bearer ' + recovery.access_token
          ? recovery
          : request.headers().authorization === 'Bearer ' + switched.access_token
            ? switched
            : null;
      if (!identity) return respond(route, {}, 401);
      if (u.pathname === '/auth/v1/user') {
        if (request.method() === 'PUT') {
          writes.push(identity.refresh_token);
          expect(request.postDataJSON()).toMatchObject({ password: 'fixture-recovery-new' });
        }
        return respond(route, identity.user);
      }
      if (u.pathname === '/rest/v1/menu_customer_profiles')
        return respond(route, [
          {
            user_id: identity.user.id,
            name: identity.user.id === aId ? 'Customer A' : 'Customer B',
            contact_number: '01012345678',
          },
        ]);
      if (u.pathname === '/rest/v1/menu_customer_saved_addresses') return respond(route, []);
      if (u.pathname === '/rest/v1/rpc/read_tux_menu_customer_history_v1')
        return respond(route, { schemaVersion: 1, orders: [], nextCursor: null });
      return respond(route, {}, 404);
    });
    const other = await context.newPage();
    await Promise.all([page.goto('/account'), other.goto('/account')]);
    const panel = page.getByRole('region', { name: 'Customer account' }),
      otherPanel = other.getByRole('region', { name: 'Customer account' });
    if (target !== 'original-recovery') {
      await otherPanel.getByLabel('Email', { exact: true }).fill(switched.user.email);
      await otherPanel.getByLabel('Password', { exact: true }).fill('fixture-password');
      await otherPanel.getByRole('button', { name: 'Sign in', exact: true }).click();
      await signInStarted;
    }
    await panel.getByRole('button', { name: 'Forgot password?' }).click();
    await panel.getByLabel('Email', { exact: true }).fill(recovery.user.email);
    await panel.getByRole('button', { name: 'Send reset link' }).click();
    await expect(
      panel.getByText('If the email belongs to an account', { exact: false }),
    ).toBeVisible();
    const callbackUrl = new URL(callback);
    callbackUrl.searchParams.set('code', 'fixture-recovery-code');
    await page.goto(callbackUrl.toString());
    await expect(panel.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    await panel.getByLabel('New password', { exact: true }).fill('fixture-recovery-new');
    await panel.getByLabel('Confirm password', { exact: true }).fill('fixture-recovery-new');
    if (target === 'original-recovery') {
      await panel.getByRole('button', { name: 'Update password' }).click();
      await expect(panel.getByRole('heading', { name: 'My account' })).toBeVisible();
      expect(writes).toEqual([recovery.refresh_token]);
      return;
    }
    release();
    await expect(otherPanel.getByRole('heading', { name: 'My account' })).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'My account' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Update password' })).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}

test('current-password change cannot cross an account switch during verification', async ({
  context,
  page,
}) => {
  const a = fixture(aId, 'change-a'),
    b = fixture(bId, 'change-b');
  let releaseB = () => {},
    startB = () => {},
    releaseUser = () => {},
    startUser = () => {};
  const bHeld = new Promise<void>((r) => {
      releaseB = r;
    }),
    bStarted = new Promise<void>((r) => {
      startB = r;
    }),
    userHeld = new Promise<void>((r) => {
      releaseUser = r;
    }),
    userStarted = new Promise<void>((r) => {
      startUser = r;
    });
  let holdA = false;
  const writes: string[] = [];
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
      u = new URL(request.url());
    if (request.method() === 'OPTIONS') return respond(route, {});
    if (u.pathname === '/auth/v1/token') {
      if (request.postDataJSON().email === b.user.email) {
        startB();
        await bHeld;
        return respond(route, b);
      }
      return respond(route, a);
    }
    const identity =
      request.headers().authorization === 'Bearer ' + a.access_token
        ? a
        : request.headers().authorization === 'Bearer ' + b.access_token
          ? b
          : null;
    if (!identity) return respond(route, {}, 401);
    if (u.pathname === '/auth/v1/user') {
      if (request.method() === 'PUT') writes.push(identity.user.id);
      else if (identity === a && holdA) {
        holdA = false;
        startUser();
        await userHeld;
      }
      return respond(route, identity.user);
    }
    if (u.pathname === '/rest/v1/menu_customer_profiles')
      return respond(route, [
        {
          user_id: identity.user.id,
          name: identity === a ? 'Customer A' : 'Customer B',
          contact_number: '01012345678',
        },
      ]);
    if (u.pathname === '/rest/v1/menu_customer_saved_addresses') return respond(route, []);
    if (u.pathname === '/rest/v1/rpc/read_tux_menu_customer_history_v1')
      return respond(route, { schemaVersion: 1, orders: [], nextCursor: null });
    return respond(route, {}, 404);
  });
  const other = await context.newPage();
  await Promise.all([page.goto('/account'), other.goto('/account')]);
  const panel = page.getByRole('region', { name: 'Customer account' }),
    otherPanel = other.getByRole('region', { name: 'Customer account' });
  await otherPanel.getByLabel('Email', { exact: true }).fill(b.user.email);
  await otherPanel.getByLabel('Password', { exact: true }).fill('fixture-password');
  await otherPanel.getByRole('button', { name: 'Sign in', exact: true }).click();
  await bStarted;
  await panel.getByLabel('Email', { exact: true }).fill(a.user.email);
  await panel.getByLabel('Password', { exact: true }).fill('fixture-password');
  await panel.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(panel.getByRole('heading', { name: 'My account' })).toBeVisible();
  await expect(panel.getByText('No saved addresses yet.', { exact: false })).toBeVisible();
  await panel.getByRole('link', { name: 'View order history' }).click();
  await expect(panel.getByText('You have no orders on this account yet.')).toBeVisible();
  await panel.getByRole('link', { name: 'Back to my account' }).click();
  await panel.getByRole('button', { name: 'Change password' }).click();
  await panel.getByLabel('Current password', { exact: true }).fill('fixture-password');
  await panel.getByLabel('New password', { exact: true }).fill('fixture-new-password');
  await panel.getByLabel('Confirm password', { exact: true }).fill('fixture-new-password');
  holdA = true;
  await panel.getByRole('button', { name: 'Update password' }).click();
  await userStarted;
  releaseB();
  await expect(otherPanel.getByText('Customer B', { exact: true })).toBeVisible();
  await expect(panel.getByText('Customer B', { exact: true })).toBeVisible();
  releaseUser();
  await expect(panel.getByRole('button', { name: 'Change password' })).toBeVisible();
  await expect.poll(() => writes.length).toBe(0);
});
