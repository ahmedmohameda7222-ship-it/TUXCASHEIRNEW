import { pbkdf2Sync } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { minimalConfiguration } from './worker-system-color-test-helpers';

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

test('invalid opening data blocks Operations until safe retry without duplicate day or session', async ({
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
    const pin = route.request().postDataJSON().pin;
    if (pin !== '5678' && pin !== '1234')
      return route.fulfill({ status: 401, json: { error: 'invalid_pin' } });
    const salt = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
    const digest = pbkdf2Sync(pin, salt, 210_000, 32, 'sha256');
    return route.fulfill({
      json: {
        worker: {
          id:
            pin === '1234'
              ? '20000000-0000-4000-8000-000000000001'
              : '20000000-0000-4000-8000-000000000002',
          shopId: A,
          displayName: pin === '1234' ? 'Test Worker' : 'Second Worker',
          active: true,
          pinHash: `pbkdf2-sha256$210000$${salt.toString('hex')}$${digest.toString('hex')}`,
        },
      },
    });
  });
  let canonicalDay: Record<string, unknown> | null = null;
  const canonicalSessions = new Map<string, Record<string, unknown>>();
  const accepted = new Set<string>();
  await page.route('**/api/operations-sync*', async (route) => {
    await delay();
    if (route.request().method() === 'POST') {
      const envelope = route.request().postDataJSON();
      const p = envelope.payload;
      const eventId = String(envelope.eventId ?? envelope.id);
      if (accepted.has(eventId)) return route.fulfill({ json: { status: 'REPLAY' } });
      const active = canonicalDay as Record<string, unknown> | null;
      if (active !== null && p.session && p.session.businessDayId !== active.id)
        return route.fulfill({
          status: 423,
          json: { error: 'business_day_open_conflict', canonicalDayId: active.id },
        });
      if (p.eventType === 'BUSINESS_DAY_STARTED') canonicalDay = p.businessDay;
      if (p.session)
        canonicalSessions.set(p.session.id, { ...p.session, deviceId: signedInDeviceId });
      if (p.previousSession)
        canonicalSessions.set(p.previousSession.id, {
          ...p.previousSession,
          deviceId: signedInDeviceId,
        });
      accepted.add(eventId);
      return route.fulfill({ json: { status: 'APPLIED' } });
    }
    canonicalChecks++;
    const openDay = canonicalDay as Record<string, unknown> | null;
    const localDay = new URL(route.request().url()).searchParams.get('localDayId');
    const sessions = [...canonicalSessions.values()].filter(
      (session) => session.businessDayId === openDay?.id,
    );
    return route.fulfill({
      json: {
        shopId: A,
        openDayId: openDay?.id ?? null,
        openingConfigurationAuthority: openDay === null ? 'NONE' : 'CAPTURED',
        openingConfigurationVersion: openDay === null ? null : 1,
        openDay,
        openWorkerCount: sessions.filter((session) => session.endedAt === null).length,
        localDayStatus: localDay !== null && localDay === openDay?.id ? 'OPEN' : null,
        snapshot:
          openDay === null
            ? null
            : {
                version: 1,
                dayId: openDay.id,
                revision: '1',
                fingerprint: 'a'.repeat(64),
                orders: [],
                expenses: [],
                sessions,
                workers: [],
                reconciliation: null,
              },
      },
    });
  });
  let validConfiguration = false;
  await page.route('**/api/operations-config*', (route) => {
    const requested = new URL(route.request().url()).searchParams.has('version');
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        requested
          ? { version: 1, bundle: validConfiguration ? minimalConfiguration() : { invalid: true } }
          : { version: 1 },
      ),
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
  await expect(page.getByRole('alert')).toContainText('Could not refresh restaurant data');
  await expect(page.getByRole('navigation', { name: 'Operations' })).toHaveCount(0);
  // The server already accepted the opening facts before the captured version was
  // fetched. Preserve exactly those identities; retry must not open another day.
  const startedDay = canonicalDay as Record<string, unknown> | null;
  expect(startedDay).not.toBeNull();
  const startedSessions = [...canonicalSessions.keys()];
  expect(startedSessions).toHaveLength(1);
  validConfiguration = true;
  await page.getByLabel('Enter PIN to Sign In').fill('1234');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page.getByRole('heading', { name: 'Business Day is open' })).toBeVisible();
  expect(canonicalDay).toEqual(startedDay);
  expect([...canonicalSessions.keys()]).toEqual(startedSessions);
  console.log(
    `OPS ${delayMs}ms fixture: safe activation retry ms`,
    Date.now() - started,
    'canonical checks',
    canonicalChecks,
  );
  await page.getByRole('button', { name: 'Continue existing day' }).click();
  await expect(page.getByText('Single Smashed Patty', { exact: true }).first()).toBeVisible();
  deviceChecks = 0;
  started = Date.now();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Business Day is open' })).toBeVisible();
  await page.getByRole('button', { name: 'Create new day' }).click();
  await expect(page.getByRole('dialog', { name: /End Day/ })).toBeVisible();
  await page
    .getByRole('dialog', { name: /End Day/ })
    .getByRole('button', { name: 'Cancel', exact: true })
    .click();
  await expect(page.getByText('Single Smashed Patty', { exact: true }).first()).toBeVisible();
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
  expect(workerAuthAttempts).toEqual(['1234', '9999', '5678']);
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
  await expect(page.getByRole('heading', { name: 'Business Day is open' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue existing day' }).click();
  expect(bootstrapDevices).toHaveLength(2);
  expect(workerAuthAttempts).toEqual(['1234', '9999', '5678', '1234']);
  expect(bootstrapDevices[0]).toBe(bootstrapDevices[1]);
  await expect(page.getByRole('combobox', { name: 'Branch' })).toHaveCount(0);
  const originalDay = canonicalDay as Record<string, unknown> | null;
  expect(originalDay).not.toBeNull();
  canonicalDay = { ...originalDay, id: '40000000-0000-4000-8000-000000000099' };
  canonicalSessions.clear();
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('different canonical Business Day');
  await expect(page.getByRole('navigation', { name: 'Operations' })).toHaveCount(0);
  const localDays = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('tux-operations-v2');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const tx = db.transaction('businessDays', 'readonly');
      return await new Promise<Record<string, unknown>[]>((resolve, reject) => {
        const req = tx.objectStore('businessDays').getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  });
  expect(localDays.some((day) => day.id === originalDay!.id && day.status === 'OPEN')).toBe(true);
  expect(localDays.some((day) => day.id === canonicalDay!.id)).toBe(false);
});
