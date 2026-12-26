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
  const bootstrapDevices: string[] = [];
  await page.route('**/api/device-session', (route) =>
    route.fulfill({
      status: signedInDeviceId === null ? 404 : 200,
      contentType: 'application/json',
      body:
        signedInDeviceId === null
          ? JSON.stringify({ error: 'no_device_session' })
          : JSON.stringify({ shopId: A, deviceId: signedInDeviceId }),
    }),
  );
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
  await page.route('**/api/worker-auth', (route) =>
    route.fulfill({ status: 401, json: { error: 'device_authentication_required' } }),
  );
  await page.route('**/api/operations-sync*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        shopId: A,
        openDayId: null,
        openDay: null,
        openWorkerCount: 0,
        localDayStatus: null,
      }),
    }),
  );
  await page.route('**/api/operations-config*', (route) => {
    const requested = new URL(route.request().url()).searchParams.has('version');
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(requested ? { version: 1, bundle: { invalid: true } } : { version: 1 }),
    });
  });
  await page.route('**/api/operations-session-exit', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
  );

  await page.goto('/');
  await expect(page.getByRole('combobox', { name: 'Branch' })).toHaveCount(0);
  await page.getByLabel('Enter PIN to Sign In').fill('1234');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page.locator('.welcome-action')).toBeVisible();
  await expect(page.getByText('Could not install the Operations configuration')).toHaveCount(0);
  await page.locator('.welcome-action').click();
  await expect(page.getByRole('heading', { name: 'Orders unavailable' })).toBeVisible();
  await expect(page.getByText('Menu data is syncing.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry menu' })).toBeVisible();
  // Browser retains its local data; an expired/missing cookie should restore
  // via the same worker PIN, never a branch chooser or device setup page.
  signedInDeviceId = null;
  await page.reload();
  await page.getByLabel('Enter PIN to Sign In').fill('1234');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page.locator('.welcome-action')).toBeVisible();
  expect(bootstrapDevices).toHaveLength(2);
  expect(bootstrapDevices[0]).toBe(bootstrapDevices[1]);
  await expect(page.getByRole('combobox', { name: 'Branch' })).toHaveCount(0);
});
