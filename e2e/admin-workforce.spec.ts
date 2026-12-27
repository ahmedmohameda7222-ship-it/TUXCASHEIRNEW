import { capturePremiumScreenshot, premiumVisualViewports } from './premiumVisualEvidence';
import type { EmployeeDetail, StaffWorkspace } from '@tux/admin-contracts';
import { expect, test, type Page } from '@playwright/test';
const shopId = '11111111-1111-4111-8111-111111111111',
  employeeId = '22222222-2222-4222-8222-222222222222',
  accountId = '33333333-3333-4333-8333-333333333333',
  ownerId = '44444444-4444-4444-8444-444444444444',
  peerId = '55555555-5555-4555-8555-555555555555',
  addedId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  addedWorkerId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const csrfToken = 'w'.repeat(64),
  session = {
    principal: {
      employeeId: ownerId,
      businessId: '66666666-6666-4666-8666-666666666666',
      displayName: 'Ahmed',
      role: 'OWNER',
      permissions: ['staff.view', 'staff.manage', 'staff.payments'],
      shopIds: [shopId],
      shopSummaries: [{ id: shopId, name: 'TUX Maadi', active: true, temporaryClosed: false }],
    },
    csrfToken,
  };
const comp = {
  id: 'comp-id',
  employeeId,
  compensationType: 'HOURLY' as const,
  rateMinor: 5000,
  paydayOfMonth: 25,
  effectiveFrom: '2026-12-01',
  version: 1,
  createdAt: '2026-12-01T10:00:00Z',
};
const summary = {
  employeeId,
  shopId,
  scheduledShiftId: null,
  scheduledStartsAt: null,
  scheduledEndsAt: null,
  plannedBreakMinutes: 0,
  actualStartsAt: '2026-12-10T10:00:00Z',
  actualEndsAt: '2026-12-10T16:00:00Z',
  workedMinutes: 360,
  actualWorkedMinutes: 360,
  lateMinutes: 0,
  leftEarlyMinutes: 0,
  overtimeMinutes: 0,
  absent: false,
  businessDayId: 'day-1',
  businessDayStartedAt: '2026-12-10T09:00:00Z',
  workerSessionId: 'session-1',
};
function employee(overrides: Partial<EmployeeDetail> = {}): EmployeeDetail {
  return {
    id: employeeId,
    businessId: session.principal.businessId,
    displayName: 'Mona Ali',
    phone: '+201000000000',
    hireDate: null,
    notes: null,
    role: 'STAFF',
    active: true,
    profileVersion: 2,
    credentialVersion: 3,
    customPermissions: [],
    assignments: [{ shopId, assigned: true }],
    operationsIdentities: [],
    pinConfigured: true,
    compensation: [comp],
    shifts: [],
    attendanceEvents: [
      {
        id: 'attendance-1',
        employeeId,
        shopId,
        workerId: 'worker-1',
        workerSessionId: 'session-1',
        eventType: 'SESSION_START',
        occurredAt: '2026-12-10T10:00:00Z',
        createdAt: '2026-12-10T10:00:00Z',
      },
    ],
    attendanceCorrections: [],
    attendanceSummaries: [summary],
    leaveRequests: [],
    payments: [],
    ...overrides,
  };
}
const employeeRow = {
  id: employeeId,
  displayName: 'Mona Ali',
  phone: '+201000000000',
  role: 'STAFF' as const,
  active: true,
  pinConfigured: true,
  shopIds: [shopId],
  operationsSetupRequiredShopIds: [],
};
async function mock(
  page: Page,
  opts: {
    failPay?: boolean;
    noAccount?: boolean;
    denyReauth?: boolean;
    failCompensation?: boolean;
    requestDelayMs?: number;
    waitForProfileRefresh?: () => Promise<void>;
  } = {},
) {
  const commands: Record<string, unknown>[] = [];
  const staffRequests: string[] = [];
  const changes: unknown[] = [];
  let reauth = 0,
    failedComp = false,
    loggedOut = false,
    added: EmployeeDetail | null = null;
  let existing = employee();
  let profileUpdated = false;
  await page.route('**/api/admin/session', async (route) => {
    if (route.request().method() === 'POST') {
      changes.push(route.request().postDataJSON());
      expect(route.request().headers()['x-tux-admin-csrf']).toBe(csrfToken);
      loggedOut = true;
      return route.fulfill({ json: { ok: true, reauthenticationRequired: true } });
    }
    return loggedOut
      ? route.fulfill({ status: 401, json: { error: 'session_required' } })
      : route.fulfill({ json: session });
  });
  await page.route('**/api/admin/reauth', (route) => {
    reauth++;
    return route.fulfill(
      opts.denyReauth
        ? { status: 401, json: { error: 'invalid_pin' } }
        : { json: { ok: true, reauthenticatedAt: '2026-12-26T12:00:00Z' } },
    );
  });
  await page.route('**/api/admin/staff**', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    expect(request.method() === 'POST' || url.searchParams.get('shopId') === shopId).toBe(true);
    staffRequests.push(
      request.method() === 'POST'
        ? String(request.postDataJSON().type)
        : url.searchParams.has('employeeId')
          ? 'detail'
          : 'workspace',
    );
    if (opts.requestDelayMs)
      await new Promise((resolve) => setTimeout(resolve, opts.requestDelayMs));
    if (request.method() === 'GET') {
      if (profileUpdated) await opts.waitForProfileRefresh?.();
      if (url.searchParams.get('view') === 'owners')
        return route.fulfill({
          json: {
            owners: [
              {
                employeeId: ownerId,
                displayName: 'Ahmed',
                active: true,
                loginConfigured: true,
                profileVersion: 1,
              },
              {
                employeeId: peerId,
                displayName: 'Karim',
                active: true,
                loginConfigured: true,
                profileVersion: 1,
              },
            ],
          },
        });
      if (url.searchParams.get('employeeId'))
        return route.fulfill({
          json: { employee: url.searchParams.get('employeeId') === addedId ? added : existing },
        });
      const workspace: StaffWorkspace = {
        employees: {
          rows: [
            { ...employeeRow, displayName: existing.displayName, phone: existing.phone },
            { ...employeeRow, id: ownerId, role: 'OWNER', displayName: 'Ahmed' },
            ...(added
              ? [
                  {
                    ...employeeRow,
                    id: addedId,
                    displayName: added.displayName,
                    pinConfigured: added.pinConfigured ?? false,
                  },
                ]
              : []),
          ],
          nextCursor: null,
        },
        workers: [],
        financeAccounts: opts.noAccount
          ? []
          : [{ id: accountId, shopId, accountType: 'CASH', name: 'Payroll Cash' }],
      };
      return route.fulfill({ json: workspace });
    }
    expect(request.headers()['x-tux-admin-csrf']).toBe(csrfToken);
    const cmd = request.postDataJSON() as Record<string, unknown>;
    commands.push(cmd);
    if (cmd.type === 'employee.update') {
      expect(cmd.expectedVersion).toBe(existing.profileVersion);
      existing = {
        ...existing,
        displayName: String(cmd.displayName),
        phone: typeof cmd.phone === 'string' ? cmd.phone : null,
        profileVersion: existing.profileVersion + 1,
      };
      profileUpdated = true;
      return route.fulfill({
        json: { ok: true, replayed: false, employeeId, profileVersion: existing.profileVersion },
      });
    }
    if (cmd.type === 'employee.create') {
      added = employee({
        id: addedId,
        displayName: String(cmd.displayName),
        phone: null,
        pinConfigured: false,
        operationsIdentities: [{ kind: 'SETUP_REQUIRED', shopId }],
        compensation: [],
        attendanceEvents: [],
        attendanceSummaries: [],
      });
      return route.fulfill({ json: { ok: true, employeeId: addedId } });
    }
    if (cmd.type === 'compensation.set' && opts.failCompensation && !failedComp) {
      failedComp = true;
      return route.fulfill({ status: 500, json: { error: 'temporary_failure' } });
    }
    if (cmd.type === 'compensation.set' && added)
      added = {
        ...added,
        compensation: [
          {
            ...comp,
            employeeId: addedId,
            compensationType: cmd.compensationType as 'HOURLY' | 'PER_SHIFT',
            rateMinor: Number(cmd.rateMinor),
            paydayOfMonth: Number(cmd.paydayOfMonth),
          },
        ],
      };
    if (cmd.type === 'employee.pin' && added) added = { ...added, pinConfigured: true };
    if (cmd.type === 'employee.provision-worker' && added) {
      expect(added.pinConfigured).toBe(true);
      added = {
        ...added,
        operationsIdentities: [
          {
            kind: 'LINKED',
            shopId,
            workerId: addedWorkerId,
            workerName: added.displayName,
            workerActive: true,
            credentialVersion: 1,
          },
        ],
      };
      return route.fulfill({ json: { ok: true, workerId: addedWorkerId, shopId } });
    }
    if (cmd.type === 'payment.record' && opts.failPay)
      return route.fulfill({ status: 200, json: { ok: false, code: 'payment_rejected' } });
    return route.fulfill({ json: { ok: true, replayed: false } });
  });
  return { commands, changes, staffRequests, reauthCount: () => reauth };
}
const employeeButton = (page: Page) => page.getByRole('button', { name: /Mona Ali/ });
for (const viewport of premiumVisualViewports(
  [360, 390, 430, 768, 1024, 1440].map((width) => ({ width, height: 900 })),
))
  test(`Staff mobile-first workspace at ${viewport.width}px`, async ({ page }) => {
    await mock(page);
    await page.setViewportSize(viewport);
    await page.goto('/staff');
    await expect(employeeButton(page)).toBeVisible();
    await expect(page.locator('.shop-switcher select')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Ahmed/ })).toHaveCount(0);
    await capturePremiumScreenshot(page, 'workforce-list');
    await employeeButton(page).click();
    await expect(page.getByRole('article', { name: 'Employee Mona Ali' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Attendance' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Payroll' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Schedule' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    if (process.env['STAFF_SCREENSHOTS'] && [390, 1440].includes(viewport.width))
      await page.screenshot({
        path: `/tmp/tux-staff-detail-${viewport.width}.png`,
        fullPage: true,
      });
  });
async function fillAdd(page: Page) {
  await page.getByRole('button', { name: 'Add Employee', exact: true }).click();
  const form = page.getByRole('dialog');
  if (process.env['STAFF_SCREENSHOTS'] && page.viewportSize()?.width === 390)
    await page.screenshot({ path: '/tmp/tux-staff-add-390.png', fullPage: true });
  await form.getByLabel('Name', { exact: true }).fill('Hassan');
  await form.getByLabel('Employee PIN', { exact: true }).fill('928374');
  await form.getByLabel('Confirm PIN').fill('928374');
  await form.getByText('Per shift', { exact: true }).click();
  await form.getByLabel('Rate (EGP / shift)').fill('200');
  await form.getByLabel('Pay day of month').fill('25');
  await expect(form.getByLabel('Your Admin PIN')).toHaveCount(0);
  return form;
}
test('add employee is a single form, scoped to Maadi, composed with actual pay and PIN', async ({
  page,
}) => {
  const f = await mock(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/staff');
  const form = await fillAdd(page);
  expect(await form.getByRole('button', { name: 'Next', exact: true }).count()).toBe(0);
  await form.getByRole('button', { name: 'Add Employee', exact: true }).click();
  await expect.poll(() => f.commands.length).toBe(4);
  expect(f.commands[0]).toMatchObject({
    type: 'employee.create',
    role: 'STAFF',
    shopId,
    displayName: 'Hassan',
  });
  expect(f.commands[1]).toMatchObject({
    type: 'compensation.set',
    compensationType: 'PER_SHIFT',
    rateMinor: 20000,
    paydayOfMonth: 25,
  });
  expect(f.commands[2]).toMatchObject({ type: 'employee.pin', employeeId: addedId });
  expect(f.commands[3]).toMatchObject({
    type: 'employee.provision-worker',
    employeeId: addedId,
    shopId,
  });
  await expect(page).toHaveURL(new RegExp(`/staff/${addedId}$`));
});
test('slow network employee setup does not serialize list refreshes between write commands', async ({
  page,
}) => {
  const delayMs = Number(process.env['TUX_LATENCY_MS'] ?? '450');
  const f = await mock(page, { requestDelayMs: delayMs });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/staff');
  await expect(employeeButton(page)).toBeVisible();
  const form = await fillAdd(page);
  f.staffRequests.length = 0;
  const started = Date.now();
  await form.getByRole('button', { name: 'Add Employee', exact: true }).click();
  await expect(form.getByRole('button', { name: /Saving/ })).toBeDisabled({ timeout: 100 });
  await expect(page.getByText('Employee added.')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/staff/${addedId}$`));
  console.log(
    `STAFF ${delayMs}ms fixture: click-to-confirmation ms`,
    Date.now() - started,
    'requests',
    f.staffRequests,
  );
  const provisioning = f.staffRequests.indexOf('employee.provision-worker');
  expect(f.staffRequests.slice(0, provisioning + 1)).toEqual([
    'employee.create',
    'compensation.set',
    'employee.pin',
    'detail',
    'employee.provision-worker',
  ]);
  await expect(page.getByText('Ready', { exact: true })).toBeVisible();
  expect(f.commands.map((command) => command.type)).toEqual([
    'employee.create',
    'compensation.set',
    'employee.pin',
    'employee.provision-worker',
  ]);
});
test('partial setup retries pay and credential setup without creating a second employee', async ({
  page,
}) => {
  const f = await mock(page, { failCompensation: true });
  await page.goto('/staff');
  const form = await fillAdd(page);
  await form.getByRole('button', { name: 'Add Employee', exact: true }).click();
  await expect(form.getByRole('alert')).toBeVisible();
  await form.getByRole('button', { name: 'Complete setup' }).click();
  await expect.poll(() => f.commands.filter((c) => c.type === 'employee.pin').length).toBe(1);
  expect(f.commands.filter((c) => c.type === 'employee.create')).toHaveLength(1);
  await expect(page).toHaveURL(new RegExp(`/staff/${addedId}$`));
  expect(f.commands.filter((c) => c.type === 'employee.provision-worker')).toHaveLength(1);
});
test('confirmed profile save renders the new value and revision without waiting for a slow readback', async ({
  page,
}) => {
  let releaseRefresh!: () => void;
  const refresh = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });
  const delayMs = Number(process.env['TUX_LATENCY_MS'] ?? '450');
  const f = await mock(page, { requestDelayMs: delayMs, waitForProfileRefresh: () => refresh });
  try {
    await page.goto(`/staff/${employeeId}`);
    await page.getByRole('button', { name: 'Edit details' }).click();
    const form = page.getByRole('dialog', { name: 'Edit employee' });
    await form.getByLabel('Name').fill('Mona Noor');
    const started = Date.now();
    await form.getByRole('button', { name: 'Save changes' }).click();
    await expect(form.getByRole('button', { name: 'Saving…' })).toBeDisabled({ timeout: 100 });
    await expect(page.getByText('Profile saved.')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Mona Noor' })).toBeVisible({
      timeout: delayMs * 3 + 1000,
    });
    await expect(form).toHaveCount(0);
    console.log(`STAFF ${delayMs}ms fixture: profile confirmation ms`, Date.now() - started);
    await page.getByRole('button', { name: 'Edit details' }).click();
    await form.getByLabel('Name').fill('Mona Final');
    await form.getByRole('button', { name: 'Save changes' }).click();
    await expect
      .poll(() =>
        f.commands.filter((c) => c.type === 'employee.update').map((c) => c.expectedVersion),
      )
      .toEqual([2, 3]);
    await expect(page.getByRole('heading', { name: 'Mona Final' })).toBeVisible();
  } finally {
    releaseRefresh();
  }
});
test('employee PIN reset needs only active owner session and never edits an owner', async ({
  page,
}) => {
  const f = await mock(page);
  await page.goto(`/staff/${employeeId}`);
  await page.getByRole('button', { name: 'Reset employee PIN' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('New employee PIN').fill('928374');
  await form.getByLabel('Confirm PIN').fill('928374');
  await expect(form.getByLabel('Your Admin PIN')).toHaveCount(0);
  await form.getByRole('button', { name: 'Reset PIN' }).click();
  await expect.poll(() => f.commands.length).toBe(1);
  expect(f.commands[0]).toMatchObject({ type: 'employee.pin', employeeId });
  expect(f.reauthCount()).toBe(0);
});
test('Owners list visible, only own profile changes PIN, employees not repeated', async ({
  page,
}) => {
  const f = await mock(page);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/staff/owners');
  await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText('Ahmed (You)', { exact: true })).toBeVisible();
  await expect(page.getByText('Karim', { exact: true })).toBeVisible();
  if (process.env['STAFF_SCREENSHOTS'])
    await page.screenshot({ path: '/tmp/tux-staff-owners-390.png', fullPage: true });
  // The approved profile moved from Staff into the single top-right account menu.
  await expect(page.getByRole('button', { name: 'My profile' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reset employee PIN' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'User menu' })).toBeHidden();
  await page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name: 'More', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'More', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'User menu' }).click();
  await expect(page.getByRole('button', { name: 'My profile' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await page.getByRole('button', { name: 'My profile' }).click();
  const d = page.getByRole('dialog', { name: 'My profile' });
  await expect(d.getByLabel('Current PIN')).toHaveCount(0);
  await d.getByLabel('New PIN', { exact: true }).fill('927384');
  await d.getByLabel('Confirm new PIN').fill('927384');
  await d.getByRole('button', { name: 'Change PIN' }).click();
  await expect.poll(() => f.changes.length).toBe(1);
  expect(f.changes[0]).toEqual({ newPin: '927384' });
  expect(f.commands).toHaveLength(0);
});
test('actual attendance and hourly payroll use recorded sessions; actual pay recorded once', async ({
  page,
}) => {
  const f = await mock(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/staff/${employeeId}?section=attendance`);
  await page.getByLabel('Attendance month').fill('2026-12');
  await expect(page.getByLabel('Attendance summary')).toContainText('6h 0m');
  await page.getByRole('tab', { name: 'Payroll' }).click();
  await page.getByLabel('Pay month').fill('2026-12');
  await expect(page.getByLabel('Payroll summary')).toContainText('EGP 300.00');
  if (process.env['STAFF_SCREENSHOTS'])
    await page.screenshot({ path: '/tmp/tux-staff-payroll-390.png', fullPage: true });
  await page.getByRole('button', { name: 'Record payment' }).click();
  const d = page.getByRole('dialog', { name: 'Record staff payment' });
  await d.getByLabel('Paid amount (EGP)').fill('300');
  await d.getByLabel('Payment account').selectOption(accountId);
  await d.getByLabel('Payment date').fill('2026-12-25');
  await expect(d.getByLabel('Your Admin PIN')).toHaveCount(0);
  await d.getByRole('button', { name: 'Record payment' }).click();
  await expect.poll(() => f.commands.length).toBe(1);
  expect(f.commands[0]).toMatchObject({
    type: 'payment.record',
    paidAmountMinor: 30000,
    expectedAmountMinor: 30000,
    financeAccountId: accountId,
    payPeriodStart: '2026-12-01',
    payPeriodEnd: '2026-12-31',
  });
});
test('no finance account means no payment action', async ({ page }) => {
  await mock(page, { noAccount: true });
  await page.goto(`/staff/${employeeId}?section=pay`);
  await expect(page.getByText('No active payment account.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Record payment' })).toHaveCount(0);
});

test('mobile long employee form uses full visible viewport and keeps dismiss and form actions reachable', async ({
  page,
}, info) => {
  await mock(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/staff');
  const open = page.getByRole('button', { name: 'Add Employee', exact: true });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Add Employee' });
  await expect(dialog).toBeVisible();
  let box = await dialog.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(389);
  expect(box!.height).toBeGreaterThanOrEqual(843);
  await page.screenshot({ path: info.outputPath('employee-full-screen-390.png') });
  await page.setViewportSize({ width: 390, height: 440 }); // keyboard-height browser proxy only
  await dialog.getByLabel('Pay day of month').focus();
  await dialog.getByLabel('Pay day of month').scrollIntoViewIfNeeded();
  await expect(dialog.getByLabel('Pay day of month')).toBeInViewport();
  await expect(dialog.getByRole('button', { name: 'Close dialog' })).toBeInViewport();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).scrollIntoViewIfNeeded();
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport();
  await page.screenshot({ path: info.outputPath('employee-full-screen-keyboard-height-390.png') });
  await dialog.getByRole('button', { name: 'Close dialog' }).click();
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 900 });
  await open.click();
  box = await dialog.boundingBox();
  expect(box!.width).toBeLessThanOrEqual(560);
  expect(box!.x).toBeGreaterThan(250);
  await page.screenshot({ path: info.outputPath('employee-centered-desktop-1280.png') });
});

test('safe-area protects Add Employee fullscreen and resulting success notice', async ({
  page,
}, info) => {
  const { emulateSafeArea, expectSafeSurface } = await import('./mobileSafeArea');
  await page.setViewportSize({ width: 390, height: 844 });
  const verifyEnv = await emulateSafeArea(page, 59);
  const fixture = await mock(page);
  await page.goto('/staff');
  await verifyEnv();
  const form = await fillAdd(page);
  const title = page.getByRole('dialog').getByRole('heading');
  expect((await title.boundingBox())!.y).toBeGreaterThanOrEqual(63);
  await page.screenshot({
    path: info.outputPath('employee-form-inset-59.png'),
    animations: 'disabled',
  });
  await form.getByRole('button', { name: 'Add Employee', exact: true }).click();
  await expect.poll(() => fixture.commands.length).toBe(4);
  const notice = page.getByText('Employee added.', { exact: true });
  await expect(notice).toBeVisible();
  expect((await notice.boundingBox())!.y).toBeGreaterThanOrEqual(63);
  await expectSafeSurface(page, 59);
  await page.screenshot({
    path: info.outputPath('employee-added-inset-59.png'),
    animations: 'disabled',
  });
});
