import { expect as baseExpect, test, type Route } from '@playwright/test';
const expect = baseExpect.configure({ timeout: 15_000 });
import catalog from '../menu/fixtures/approved-v14-catalog.json';
const subject = 'c3300000-0000-4000-8000-000000000077';
const email = 'delete@example.invalid';
const user = {
  id: subject,
  aud: 'authenticated',
  role: 'authenticated',
  email,
  email_confirmed_at: '2026-12-27T15:00:00Z',
  created_at: '2026-12-27T15:00:00Z',
  updated_at: '2026-12-27T15:00:00Z',
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: {},
  identities: [],
};
const jwt = (fresh: boolean) =>
  [
    JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
    JSON.stringify({
      sub: subject,
      role: 'authenticated',
      aud: 'authenticated',
      session_id: fresh
        ? 'c3300000-0000-4000-8000-000000000079'
        : 'c3300000-0000-4000-8000-000000000078',
      exp: Math.floor(Date.now() / 1000) + 3600,
      amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }],
    }),
  ]
    .map((value) => Buffer.from(value).toString('base64url'))
    .join('.') + '.fixture';
test('account deletion requires confirmation, fresh password, blocks active orders, acknowledges lost response, signs out', async ({
  page,
}, info) => {
  const old = jwt(false),
    fresh = jwt(true);
  let proof = '',
    deletions = 0,
    prepares = 0,
    signIns = 0,
    blocked = true,
    deleted = false;
  const respond = async (r: Route, v: unknown, status = 200) => {
    if (r.request().method() !== 'OPTIONS') await qaDelay();
    return r.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(v),
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET,POST,OPTIONS',
      },
    });
  };
  await page.route('https://catalog.test/**', (r) => respond(r, catalog));
  await page.route('https://customer-auth.test/**', async (r) => {
    const req = r.request(),
      url = new URL(req.url()),
      auth = req.headers().authorization;
    if (req.method() === 'OPTIONS') return respond(r, {});
    if (url.pathname === '/auth/v1/token') {
      signIns++;
      if (req.postDataJSON().password !== 'fixture-password')
        return respond(r, { message: 'Invalid credentials' }, 400);
      return respond(r, {
        access_token: signIns === 1 ? old : fresh,
        refresh_token: signIns === 1 ? 'old-refresh' : 'fresh-refresh',
        token_type: 'bearer',
        expires_in: 3600,
        user,
      });
    }
    if (url.pathname === '/auth/v1/user')
      return deleted ? respond(r, { message: 'Deleted' }, 401) : respond(r, user);
    if (url.pathname === '/auth/v1/logout')
      return deleted ? respond(r, { message: 'Deleted' }, 401) : respond(r, {});
    if (url.pathname === '/rest/v1/menu_customer_profiles')
      return respond(r, [{ user_id: subject, name: 'Delete me', contact_number: '01012345678' }]);
    if (url.pathname === '/rest/v1/menu_customer_saved_addresses') return respond(r, []);
    if (url.pathname === '/rest/v1/rpc/read_tux_menu_customer_history_v1')
      return respond(r, { schemaVersion: 1, orders: [], nextCursor: null });
    if (url.pathname === '/functions/v1/customer-account-delete') {
      const body = req.postDataJSON();
      expect(Object.keys(body).sort()).toEqual(['action', 'proof']);
      expect(body.proof).toMatch(/^[a-f0-9]{64}$/);
      if (body.action === 'prepare') {
        expect(auth).toBe('Bearer ' + old);
        proof = body.proof;
        prepares++;
        return respond(r, { status: 'PREPARED' });
      }
      if (body.action === 'complete') {
        expect(body.proof).toBe(proof);
        expect(auth).toBe('Bearer ' + fresh);
        deletions++;
        if (blocked) return respond(r, { status: 'ORDER_IN_PROGRESS' }, 409);
        deleted = true;
        return r.abort('failed');
      }
      if (body.action === 'status') {
        return respond(r, { status: deleted && body.proof === proof ? 'DELETED' : 'UNKNOWN' });
      }
    }
    return respond(r, {}, 404);
  });
  await page.goto('/account');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('fixture-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'My account', exact: true })).toBeVisible();
  const deletion = page.getByRole('button', { name: 'Delete account', exact: true });
  await deletion.click();
  await expect(
    page.getByText('Do you want to delete your account?', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(prepares).toBe(0);
  await deletion.click();
  await page.getByLabel('Current password', { exact: true }).fill('bad-password');
  await page.getByRole('button', { name: 'Delete my account', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Please wait…', exact: true })).toBeDisabled();
  await expect(page.getByRole('alert').last()).toContainText('password');
  expect(deletions).toBe(0);
  await page.getByLabel('Current password', { exact: true }).fill('fixture-password');
  await page.getByRole('button', { name: 'Delete my account', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Please wait…', exact: true })).toBeDisabled();
  await expect(page.getByRole('alert').last()).toContainText('order');
  expect(deletions).toBe(1);
  await page.screenshot({ path: info.outputPath('account-delete-blocked.png'), fullPage: true });
  blocked = false;
  await page.getByLabel('Current password', { exact: true }).fill('fixture-password');
  await page.getByRole('button', { name: 'Delete my account', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Please wait…', exact: true })).toBeDisabled();
  await expect(
    page.getByText('Your account has been successfully deleted', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('');
  expect(deletions).toBe(2);
  await page.screenshot({ path: info.outputPath('account-delete-signed-out.png'), fullPage: true });
});

for (const otherAccount of [false, true])
  test(`Google account deletion ${otherAccount ? 'never deletes a switched account' : 'requires fresh same-subject OAuth and final confirmation'}`, async ({
    page,
  }, info) => {
    const newSubject = 'c3300000-0000-4000-8000-000000000080';
    const gUser = { ...user, app_metadata: { provider: 'google', providers: ['google'] } };
    const otherUser = { ...gUser, id: newSubject, email: 'other@example.invalid' };
    const initial = jwt(false),
      renewed = jwt(true);
    const otherToken = renewed
      .split('.')
      .map((part, i) =>
        i === 1
          ? Buffer.from(
              JSON.stringify({
                ...JSON.parse(Buffer.from(part, 'base64url').toString()),
                sub: newSubject,
              }),
            ).toString('base64url')
          : part,
      )
      .join('.');
    let authorizations = 0,
      proof = '',
      deletions = 0,
      deleted = false;
    const respond = async (r: Route, v: unknown, status = 200) => {
      if (r.request().method() !== 'OPTIONS') await qaDelay();
      return r.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(v),
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-headers': '*',
          'access-control-allow-methods': 'GET,POST,OPTIONS',
        },
      });
    };
    await page.route('https://catalog.test/**', (r) => respond(r, catalog));
    await page.route('https://customer-auth.test/**', async (r) => {
      const req = r.request(),
        url = new URL(req.url()),
        auth = req.headers().authorization;
      if (req.method() === 'OPTIONS') return respond(r, {});
      if (url.pathname === '/auth/v1/authorize') {
        authorizations++;
        expect(url.searchParams.get('provider')).toBe('google');
        expect(url.searchParams.get('code_challenge_method')).toBe('s256');
        return r.fulfill({
          status: 302,
          headers: {
            location: 'http://127.0.0.1:4179/account/google?code=fixture-code-' + authorizations,
          },
        });
      }
      if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'pkce') {
        const other = otherAccount && authorizations === 2;
        return respond(r, {
          access_token: authorizations === 1 ? initial : other ? otherToken : renewed,
          refresh_token: 'google-fixture-' + authorizations,
          token_type: 'bearer',
          expires_in: 3600,
          user: other ? otherUser : gUser,
        });
      }
      if (url.pathname === '/auth/v1/user')
        return deleted
          ? respond(r, { message: 'Deleted' }, 401)
          : respond(r, auth === 'Bearer ' + otherToken ? otherUser : gUser);
      if (url.pathname === '/auth/v1/logout')
        return deleted ? respond(r, { message: 'Deleted' }, 401) : respond(r, {});
      if (url.pathname === '/rest/v1/menu_customer_profiles')
        return respond(r, [
          {
            user_id: auth === 'Bearer ' + otherToken ? newSubject : subject,
            name: auth === 'Bearer ' + otherToken ? 'Other Customer' : 'Google Customer',
            contact_number: '01012345678',
          },
        ]);
      if (url.pathname === '/rest/v1/menu_customer_saved_addresses') return respond(r, []);
      if (url.pathname === '/rest/v1/rpc/read_tux_menu_customer_history_v1')
        return respond(r, { schemaVersion: 1, orders: [], nextCursor: null });
      if (url.pathname === '/functions/v1/customer-account-delete') {
        const body = req.postDataJSON();
        if (body.action === 'prepare') {
          expect(auth).toBe('Bearer ' + initial);
          proof = body.proof;
          return respond(r, { status: 'PREPARED' });
        }
        if (body.action === 'complete') {
          expect(body.proof).toBe(proof);
          expect(auth).toBe('Bearer ' + renewed);
          deletions++;
          deleted = true;
          return respond(r, { status: 'DELETED' });
        }
        if (body.action === 'status')
          return respond(r, { status: deleted && body.proof === proof ? 'DELETED' : 'UNKNOWN' });
      }
      return respond(r, {}, 404);
    });
    await page.goto('/account');
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(page.getByText('Google Customer', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Delete account', exact: true }).click();
    await expect(
      page.getByText('Do you want to delete your account?', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Verify with Google', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Please wait…', exact: true })).toBeDisabled();
    if (otherAccount) {
      await expect(page.getByText('Other Customer', { exact: true })).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Delete my account', exact: true }),
      ).toHaveCount(0);
      expect(deletions).toBe(0);
      return;
    }
    await expect(
      page.getByRole('button', { name: 'Delete my account', exact: true }),
    ).toBeVisible();
    expect(authorizations).toBe(2);
    expect(deletions).toBe(0);
    await page.screenshot({
      path: info.outputPath('google-final-confirmation.png'),
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Delete my account', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Please wait…', exact: true })).toBeDisabled();
    await expect(
      page.getByText('Your account has been successfully deleted', { exact: true }),
    ).toBeVisible();
    expect(deletions).toBe(1);
  });
// Isolated benchmark only. Explicit fixture response delay, not live API latency.
const qaLatency = Number(process.env['TUX_QA_LATENCY'] || '0');
const qaDelay = () => new Promise<void>((resolve) => setTimeout(resolve, qaLatency));
test.beforeEach(async ({ page }, info) => {
  if (qaLatency) test.setTimeout(120_000);
  const started = Date.now();
  const requests = new Map<string, number>();
  const network: Array<{ endpoint: string; elapsedMs: number; status: number }> = [];
  page.on('request', (r) => {
    if (r.url().startsWith('https://') && !r.url().includes('tiles.test')) {
      const u = new URL(r.url());
      const endpoint = r.method() + ' ' + u.host + u.pathname;
      requests.set(endpoint, (requests.get(endpoint) ?? 0) + 1);
    }
  });
  page.on('response', (r) => {
    if (r.url().startsWith('https://') && !r.url().includes('tiles.test')) {
      const u = new URL(r.url());
      network.push({ endpoint: r.request().method() + ' ' + u.host + u.pathname, elapsedMs: Date.now() - started, status: r.status() });
    }
  });
  info.attachments.push({ name: 'perf-marker', contentType: 'text/plain', body: Buffer.from(String(started)) });
  page.once('close', () => console.log('PERF_FEATURE', JSON.stringify({title:info.title, latencyMs:qaLatency, durationMs:Date.now()-started,requests:Object.fromEntries(requests),network})));
});
