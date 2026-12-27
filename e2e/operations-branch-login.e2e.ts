import { pbkdf2Sync } from 'node:crypto';
import { expect, test } from '@playwright/test';

const A = '10000000-0000-4000-8000-000000000001';
test('worker enters PIN directly; no branch listing and stable browser device', async ({
  page,
}) => {
  const enrollments: Array<{ shopId?: string; deviceId: string; pin: string }> = [];
  let directoryReads = 0;
  await page.route('**/api/device-session', (route) =>
    route.fulfill({ status: 404, json: { status: 'NOT_ENROLLED' } }),
  );
  await page.route('**/api/operations-shops', (route) => {
    directoryReads++;
    return route.fulfill({ status: 404, json: { error: 'retired' } });
  });
  await page.route('**/api/device-bootstrap', (route) => {
    enrollments.push(route.request().postDataJSON());
    return route.fulfill({ status: 401, json: { error: 'invalid_pin' } });
  });
  await page.goto('/');
  await expect(page.getByRole('combobox', { name: 'Branch' })).toHaveCount(0);
  const pin = page.getByLabel('Enter PIN to Sign In');
  await pin.fill('1234');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page.getByRole('alert').last()).toContainText('Invalid PIN');
  await pin.fill('1234');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect.poll(() => enrollments.length).toBe(2);
  expect(enrollments[0]?.pin).toBe('1234');
  expect(enrollments.every((r) => !('shopId' in r))).toBe(true);
  expect(enrollments[0]?.deviceId).toBe(enrollments[1]?.deviceId);
  expect(directoryReads).toBe(0);
});

test('a verified PIN opens Operations even when the server menu payload is invalid', async ({
  page,
}) => {
  let signedInDeviceId: string | null = null;
  let deviceChecks = 0;
  let canonicalChecks = 0;
  const delayMs = Number(process.env['TUX_LATENCY_MS'] ?? '450');
  const delay = () => new Promise<void>((resolve) => setTimeout(resolve, delayMs));
  const workerAuthAttempts: string[] = [];
  const bootstrapDevices: string[] = [];
  await page.route('**/api/device-session', async (route) => {
    deviceChecks++;
    await delay();
    return route.fulfill({
      status: signedInDeviceId === null ? 404 : 200,
      contentType: 'application/json',
      body:
        signedInDeviceId === null
          ? JSON.stringify({ error: 'no_device_session' })
          : JSON.stringify({ shopId: A, deviceId: signedInDeviceId }),
    });
  });
  await page.route('**/api/operations-shops', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ shops: [{ id: A, name: 'tux maadi' }] }),
    }),
  );
  await page.route('**/api/device-bootstrap', async (route) => {
    const body = route.request().postDataJSON() as { deviceId: string };
    signedInDeviceId = body.deviceId;
    bootstrapDevices.push(body.deviceId);
    await delay();
    const salt = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
    const digest = pbkdf2Sync('1234', salt, 210_000, 32, 'sha256');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        shopId: A,
        deviceId: signedInDeviceId,
        shop: { id: A, name: 'tux maadi', active: true },
        worker: {
          id: '20000000-0000-4000-8000-000000000001',
          shopId: A,
          displayName: 'Test Worker',
          pinHash: `pbkdf2-sha256$210000$${salt.toString('hex')}$${digest.toString('hex')}`,
          active: true,
        },
      }),
    });
  });
  await page.route('**/api/worker-auth', async (route) => {
    workerAuthAttempts.push(route.request().postDataJSON().pin);
    await delay();
    if (signedInDeviceId === null)
      return route.fulfill({ status: 401, json: { error: 'device_authentication_required' } });
    if (route.request().postDataJSON().pin !== '5678')
      return route.fulfill({ status: 401, json: { error: 'invalid_pin' } });
    const salt = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
    const digest = pbkdf2Sync('5678', salt, 210_000, 32, 'sha256');
    return route.fulfill({
      json: {
        worker: {
          id: '20000000-0000-4000-8000-000000000002',
          shopId: A,
          displayName: 'Second Worker',
          active: true,
          pinHash: `pbkdf2-sha256$210000$${salt.toString('hex')}$${digest.toString('hex')}`,
        },
      },
    });
  });
  await page.route('**/api/operations-sync*', async (route) => {
    canonicalChecks++;
    await delay();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        shopId: A,
        openDayId: null,
        openDay: null,
        openWorkerCount: 0,
        localDayStatus: null,
      }),
    });
  });
  await page.route('**/api/operations-config*', (route) => {
    const requested = new URL(route.request().url()).searchParams.has('version');
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(requested ? { version: 1, bundle: { invalid: true } } : { version: 1 }),
    });
  });
  let exitAttempts = 0;
  await page.route('**/api/operations-session-exit', async (route) => {
    if (route.request().postDataJSON().action !== 'PREPARE_EXIT')
      return route.fulfill({ json: {} });
    exitAttempts++;
    await delay();
    return exitAttempts === 1
      ? route.fulfill({ status: 503, json: { error: 'unavailable' } })
      : route.fulfill({ json: { decision: 'END_DAY_REQUIRED' } });
  });

  let started = Date.now();
  await page.goto('/');
  await expect(page.getByLabel('Enter PIN to Sign In')).toBeVisible();
  console.log(
    `OPS ${delayMs}ms fixture: cold entry ms`,
    Date.now() - started,
    'device checks',
    deviceChecks,
  );
  await expect(page.getByRole('combobox', { name: 'Branch' })).toHaveCount(0);
  await page.getByLabel('Enter PIN to Sign In').fill('1234');
  started = Date.now();
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page.getByRole('button', { name: 'Checking…' })).toBeDisabled({ timeout: 100 });
  await expect(page.locator('.welcome-action')).toHaveCount(0);
  await expect(page.locator('.welcome-action')).toBeVisible();
  console.log(
    `OPS ${delayMs}ms fixture: first login ms`,
    Date.now() - started,
    'canonical checks',
    canonicalChecks,
  );
  await expect(page.getByText('Could not install the Operations configuration')).toHaveCount(0);
  await page.locator('.welcome-action').click();
  await expect(page.getByRole('heading', { name: 'Orders unavailable' })).toBeVisible();
  await expect(page.getByText('Menu data is syncing.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry menu' })).toBeVisible();
  deviceChecks = 0;
  started = Date.now();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Orders unavailable' })).toBeVisible();
  console.log(
    `OPS ${delayMs}ms fixture: active reload ms`,
    Date.now() - started,
    'device checks',
    deviceChecks,
  );
  // One startup fence and at most one independent background WhatsApp scope check.
  expect(deviceChecks).toBeGreaterThanOrEqual(1);
  expect(deviceChecks).toBeLessThanOrEqual(2);
  // A slow shift switch must retain the old authenticated operator until remote PIN
  // and canonical day checks finish; a failed check leaves the original operator.
  await page.locator('.operator-trigger').click();
  await page.getByRole('menuitem', { name: 'Switch / Sign in worker' }).click();
  const switchDialog = page.getByRole('dialog', { name: 'Switch worker' });
  await switchDialog.getByLabel('Enter PIN to Sign In').fill('9999');
  await switchDialog.getByRole('button', { name: 'Sign In' }).click();
  await expect(switchDialog.getByRole('button', { name: 'Checking…' })).toBeDisabled({
    timeout: 100,
  });
  await expect(switchDialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  await expect(switchDialog.getByRole('alert')).toContainText('Invalid PIN');
  await expect(page.locator('.operator-name')).toHaveText('Test Worker');
  await switchDialog.getByLabel('Enter PIN to Sign In').fill('5678');
  started = Date.now();
  await switchDialog.getByRole('button', { name: 'Sign In' }).click();
  await expect(switchDialog.getByRole('button', { name: 'Checking…' })).toBeDisabled({
    timeout: 100,
  });
  await expect(page.locator('.welcome-action')).toHaveCount(0);
  await expect(page.locator('.welcome-action')).toBeVisible();
  console.log(`OPS ${delayMs}ms fixture: switch confirmation ms`, Date.now() - started);
  await page.locator('.welcome-action').click();
  await expect(page.locator('.operator-name')).toHaveText('Second Worker');
  expect(workerAuthAttempts).toEqual(['9999', '5678']);
  await page.locator('.operator-trigger').click();
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Signing out…' })).toBeDisabled();
  await expect(page.locator('.operator-name')).toHaveText('Second Worker');
  await expect(page.getByRole('alert').last()).toContainText('Worker session exit check failed');
  await expect(page.getByRole('menuitem', { name: 'Sign out', exact: true })).toBeEnabled();
  // The canonical last-worker result must open reconciliation, not fake a sign-out.
  started = Date.now();
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Signing out…' })).toBeDisabled();
  await expect(page.getByRole('dialog', { name: /End Day/ })).toBeVisible();
  console.log(`OPS ${delayMs}ms fixture: sign out final-worker guard ms`, Date.now() - started);
  await expect(page.locator('.operator-name')).toHaveText('Second Worker');
  // Browser retains its local data; an expired/missing cookie should restore
  // via the same worker PIN, never a branch chooser or device setup page.
  signedInDeviceId = null;
  await page.reload();
  await page.getByLabel('Enter PIN to Sign In').fill('1234');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page.locator('.welcome-action')).toBeVisible();
  expect(bootstrapDevices).toHaveLength(2);
  expect(workerAuthAttempts).toEqual(['9999', '5678', '1234']);
  expect(bootstrapDevices[0]).toBe(bootstrapDevices[1]);
  await expect(page.getByRole('combobox', { name: 'Branch' })).toHaveCount(0);
});
