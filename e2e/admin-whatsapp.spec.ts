import { expect, test, type Page } from '@playwright/test';

const SHOP = '11111111-1111-4111-8111-111111111111';
const CONVERSATION = '22222222-2222-4222-8222-222222222222';
const SECOND = '33333333-3333-4333-8333-333333333333';
const CHANNEL = '44444444-4444-4444-8444-444444444444';
const session = (manage = true) => ({
  principal: {
    employeeId: '55555555-5555-4555-8555-555555555555',
    businessId: '66666666-6666-4666-8666-666666666666',
    role: manage ? 'OWNER' : 'MANAGER',
    permissions: manage ? ['whatsapp.view', 'whatsapp.manage'] : ['whatsapp.view'],
    shopIds: [SHOP],
    shopSummaries: [{ id: SHOP, name: 'TUX Maadi', active: true, temporaryClosed: false }],
  },
  csrfToken: 'a'.repeat(64),
});

async function mockWhatsApp(
  page: Page,
  manage = true,
  mode: 'unconfigured' | 'pending' | 'connected' | 'stale' | 'error' = 'unconfigured',
) {
  const configured = mode !== 'unconfigured';
  const verified = mode === 'connected' || mode === 'stale' || mode === 'error';
  const views: string[] = [];
  await page.route('**/api/admin/session', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(session(manage)),
    }),
  );
  await page.route('**/api/admin/whatsapp*', async (route) => {
    if (route.request().method() === 'POST') {
      const csrf = route.request().headers()['x-tux-admin-csrf'];
      return route.fulfill({
        status: csrf === 'a'.repeat(64) && manage ? 200 : 403,
        contentType: 'application/json',
        body: JSON.stringify(
          csrf === 'a'.repeat(64) && manage
            ? { ok: true, code: 'updated', version: 2 }
            : { error: 'csrf_invalid' },
        ),
      });
    }
    const view = new URL(route.request().url()).searchParams.get('view');
    const url = new URL(route.request().url());
    const cursor = url.searchParams.get('cursor');
    views.push(view ?? 'unknown');
    const responses: Record<string, unknown> = {
      overview: {
        view,
        shopId: SHOP,
        canManage: manage,
        configured: false,
        automationEnabled: false,
        health: 'UNKNOWN',
        recentActivityAt: null,
        totals: { conversations: 1, failed: 1, uncertain: 1, approvedTemplates: 0 },
      },
      conversations: {
        view,
        rows: cursor
          ? [
              {
                id: SECOND,
                displayName: 'Nour',
                maskedPhone: '+20••••••9999',
                unreadCount: 0,
                lastMessageAt: '2026-10-21T11:00:00Z',
                linkedOrderId: null,
              },
            ]
          : [
              {
                id: CONVERSATION,
                displayName: 'Customer with a very long safe display name',
                maskedPhone: '+20••••••5678',
                unreadCount: 2,
                lastMessageAt: '2026-10-22T12:00:00Z',
                linkedOrderId: null,
              },
            ],
        nextCursor: cursor ? null : '2026-10-22T12:00:00Z',
      },
      conversation: {
        view,
        conversation: {
          id: CONVERSATION,
          displayName: 'Customer',
          maskedPhone: '+20••••••5678',
          unreadCount: 2,
          lastMessageAt: '2026-10-22T12:00:00Z',
          linkedOrderId: null,
        },
        customerId: null,
        orderIds: [],
        nextCursor: cursor ? null : '2026-10-22T11:59:00Z',
        messages: cursor
          ? [
              {
                id: 'm0',
                direction: 'INBOUND',
                kind: 'TEXT',
                text: 'Hello, is delivery open?',
                status: 'DELIVERED',
                author: 'Customer',
                senderKind: 'CUSTOMER',
                failureCode: null,
                createdAt: '2026-10-21T17:00:00Z',
              },
            ]
          : [
              {
                id: 'm1',
                direction: 'OUTBOUND',
                kind: 'TEXT',
                text: '<img src=x onerror=alert(1)>',
                status: 'SENT',
                author: 'Mona',
                senderKind: 'WORKER',
                failureCode: null,
                createdAt: '2026-10-22T11:59:00Z',
              },
              {
                id: 'm2',
                direction: 'OUTBOUND',
                kind: 'TEXT',
                text: 'Automatic update',
                status: 'UNCERTAIN',
                author: 'TUX Automatic',
                senderKind: 'SYSTEM',
                failureCode: 'provider_timeout',
                createdAt: '2026-10-22T12:00:00Z',
              },
            ],
      },
      'quick-replies': { view, canManage: manage, rows: [] },
      channels: {
        view,
        canManage: manage,
        configured,
        rows: configured
          ? [
              {
                id: CHANNEL,
                provider: 'META_CLOUD_API',
                maskedBusinessPhone: '+20••••••0099',
                active: true,
              },
            ]
          : [],
      },
      health: {
        view,
        configured,
        state:
          mode === 'connected'
            ? 'HEALTHY'
            : mode === 'stale'
              ? 'STALE'
              : mode === 'error'
                ? 'ERROR'
                : 'UNKNOWN',
        lastWebhookAt: verified ? '2026-12-26T20:00:00Z' : null,
        lastOutboundAt: verified ? '2026-12-26T20:01:00Z' : null,
        lastErrorCode: mode === 'error' ? 'PROVIDER_UNAVAILABLE' : null,
      },
    };
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(responses[view ?? 'overview']),
    });
  });
  return views;
}

const widths = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 375, height: 844 },
  { width: 320, height: 720 },
] as const;
for (const viewport of widths)
  test(`renders one WhatsApp workspace at ${viewport.width}x${viewport.height}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    const views = await mockWhatsApp(page);
    await page.goto('/whatsapp');
    await expect(page.getByRole('heading', { name: 'WhatsApp', exact: true })).toBeVisible();
    await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Connect WhatsApp' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Conversations' })).toBeVisible();
    await expect(page.getByText('Customer with a very long safe display name')).toBeVisible();
    await expect(
      page.getByRole('link', {
        name: /Overview|Templates|Automatic Messages|Analytics|Channels|Health/,
      }),
    ).toHaveCount(0);
    expect(views).not.toContain('overview');
    expect(views).not.toContain('quick-replies');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: testInfo.outputPath(`whatsapp-${viewport.width}x${viewport.height}.png`),
    });
  });

test('keeps conversations read-only, escapes HTML, loads older history and preserves attribution', async ({
  page,
}, testInfo) => {
  await mockWhatsApp(page, true, 'connected');
  await page.goto(`/whatsapp/conversations/${CONVERSATION}`);
  await expect(page.getByText('Mona')).toBeVisible();
  await expect(page.getByText('TUX Automatic')).toBeVisible();
  await expect(page.getByText('<img src=x onerror=alert(1)>')).toBeVisible();
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /send/i })).toHaveCount(0);
  await expect(page.getByText('Uncertain', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Load older messages' }).click();
  await expect(page.getByText('Hello, is delivery open?')).toBeVisible();
  await expect(page.getByText('Mona')).toHaveCount(1);
  await expect(
    page.getByRole('link', { name: /Customer with a very long safe display name/ }),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('desktop-conversation.png') });
  await page.getByRole('button', { name: 'Close conversation' }).click();
  await expect(page).toHaveURL(/\/whatsapp$/);
});

test('a mismatched conversation identity never reveals another customer’s history', async ({
  page,
}) => {
  // The fixture intentionally returns CONVERSATION even when SECOND is requested.
  await mockWhatsApp(page, true, 'connected');
  await page.goto(`/whatsapp/conversations/${SECOND}`);
  await expect(page.getByText('Conversation unavailable', { exact: true })).toBeVisible();
  await expect(page.getByText('Mona', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Automatic update', { exact: true })).toHaveCount(0);
});

test('setup is official, owner-only, and never reports an unverified connection as connected', async ({
  page,
}, testInfo) => {
  await mockWhatsApp(page, true, 'pending');
  await page.goto('/whatsapp');
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  await expect(page.getByText('+20••••••0099')).toBeVisible();
  await page.getByRole('button', { name: 'Connect WhatsApp' }).click();
  const setup = page.getByRole('region', { name: 'Connect your business number' });
  await expect(setup).toBeVisible();
  await expect(setup.getByRole('link', { name: 'Open WhatsApp Manager' })).toHaveAttribute(
    'href',
    'https://business.facebook.com/wa/manage/',
  );
  await expect(setup.getByText(/keep your existing WhatsApp Business number/i)).toBeVisible();
  await expect(setup.locator('input')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('official-setup.png') });
  await page.unrouteAll({ behavior: 'wait' });
  await mockWhatsApp(page, false);
  await page.goto('/whatsapp');
  await expect(page.getByRole('button', { name: 'Connect WhatsApp' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Quick replies' })).toHaveCount(0);
});

test('connection is verified only with a healthy webhook; stale and error are not connected', async ({
  page,
}) => {
  for (const mode of ['connected', 'stale', 'error'] as const) {
    await page.unrouteAll({ behavior: 'wait' });
    await mockWhatsApp(page, true, mode);
    await page.goto('/whatsapp');
    if (mode === 'connected') {
      await expect(page.getByText('Connected', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Manage connection' })).toBeVisible();
    } else {
      await expect(page.getByText('Needs attention', { exact: true })).toBeVisible();
      await expect(page.getByText('Connected', { exact: true })).toHaveCount(0);
    }
  }
});

test('search, unread filter, and load more conversations without false empty results', async ({
  page,
}) => {
  await mockWhatsApp(page);
  await page.goto('/whatsapp');
  await expect(page.getByText('Customer with a very long safe display name')).toBeVisible();
  await page.getByRole('button', { name: 'Load more conversations' }).click();
  await expect(page.getByText('Nour', { exact: true })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search conversations' }).fill('Nour');
  await expect(page.getByText('Nour', { exact: true })).toBeVisible();
  await expect(page.getByText('Customer with a very long safe display name')).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Search conversations' }).fill('');
  await page.getByRole('button', { name: 'Unread', exact: true }).click();
  await expect(page.getByText('Customer with a very long safe display name')).toBeVisible();
  await expect(page.getByText('Nour', { exact: true })).toHaveCount(0);
});

test('mobile uses full-page detail then restores list; dark theme and legacy routes work', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 390, height: 844 });
  await mockWhatsApp(page, true, 'connected');
  for (const old of [
    'conversations',
    'templates',
    'quick-replies',
    'automatic-messages',
    'analytics',
    'channels',
    'health',
  ]) {
    await page.goto(`/whatsapp/${old}`);
    await expect(page).toHaveURL(/\/whatsapp$/);
  }
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: /Customer with a very long safe display name/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('complementary', { name: 'Conversation' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Conversations' })).toBeHidden();
  await expect(page.locator('[data-admin-mobile-nav]')).toBeHidden();
  await expect(page.getByText('Mona')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('mobile-conversation-dark.png') });
  await page.getByRole('link', { name: 'Back to conversations' }).click();
  await expect(page).toHaveURL(/\/whatsapp$/);
  await expect(page.getByRole('region', { name: 'Conversations' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('mobile-inbox-dark.png') });
});

test('quick replies allow correcting, removing and restoring the same versioned snippet', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockWhatsApp(page);
  const id = '88888888-8888-4888-8888-888888888888';
  let row = {
    id,
    shopId: SHOP,
    title: 'Greeting',
    body: 'Original reply',
    enabled: true,
    sortPosition: 7,
    version: 1,
  };
  const commands: Record<string, unknown>[] = [];
  let rejectEdit = true;
  await page.route('**/api/admin/whatsapp*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.searchParams.get('view') === 'quick-replies') {
      await route.fulfill({ json: { view: 'quick-replies', canManage: true, rows: [row] } });
      return;
    }
    if (request.method() === 'POST') {
      const command = request.postDataJSON() as Record<string, unknown>;
      expect(request.headers()['x-tux-admin-csrf']).toBe('a'.repeat(64));
      commands.push(command);
      if (command.type === 'quick-reply.upsert') {
        expect(command.expectedVersion).toBe(row.version);
        const payload = command.payload as Record<string, unknown>;
        expect(payload.id).toBe(id);
        expect(payload.sortPosition).toBe(7);
        if (rejectEdit) {
          rejectEdit = false;
          await route.fulfill({ status: 503, json: { error: 'admin_backend_unavailable' } });
          return;
        }
        row = {
          ...row,
          title: String(payload.title),
          body: String(payload.body),
          enabled: true,
          version: row.version + 1,
        };
      } else if (command.type === 'quick-reply.disable') {
        expect(command.payload).toEqual({ id });
        expect(command.expectedVersion).toBe(row.version);
        row = { ...row, enabled: false, version: row.version + 1 };
      }
      await route.fulfill({ json: { ok: true, code: 'updated', version: row.version } });
      return;
    }
    await route.fallback();
  });
  await page.goto('/whatsapp');
  await page.getByRole('button', { name: 'Quick replies', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Greeting' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit quick reply' });
  await editor.getByLabel('Body').fill('Corrected reply');
  await editor.getByRole('button', { name: 'Save quick reply' }).click();
  await expect(editor.getByRole('alert')).toBeVisible();
  await expect(editor.getByLabel('Body')).toHaveValue('Corrected reply');
  await editor.getByRole('button', { name: 'Save quick reply' }).click();
  await expect(page.getByText('Corrected reply', { exact: true })).toBeVisible();
  expect(commands[0]?.commandId).toBe(commands[1]?.commandId);
  await page.getByRole('button', { name: 'Remove Greeting' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Remove quick reply' });
  await expect(confirmation.getByText(/sent messages.*unchanged/i)).toBeVisible();
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  expect(commands).toHaveLength(2);
  await page.getByRole('button', { name: 'Remove Greeting' }).click();
  await confirmation.getByRole('button', { name: 'Remove quick reply' }).click();
  await expect(page.getByText('Corrected reply', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Removed quick replies' }).click();
  await expect(page.getByText('Corrected reply', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('removed-quick-reply.png') });
  await page.getByRole('button', { name: 'Restore Greeting' }).click();
  await page.getByRole('button', { name: 'Active quick replies' }).click();
  await expect(page.getByText('Corrected reply', { exact: true })).toBeVisible();
  expect(commands).toHaveLength(4);
  expect(row).toMatchObject({ id, enabled: true, version: 4 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
