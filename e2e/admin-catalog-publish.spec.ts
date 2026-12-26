import { expect, test, type Page, type Route } from '@playwright/test';
import { ADMIN_WIDE_TABLET_VIEWPORTS } from './adminViewports';

const shopId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const draftId = '55555555-5555-4555-8555-555555555555';
const scheduleId = '66666666-6666-4666-8666-666666666666';

const ownerSession = {
  principal: {
    employeeId: '33333333-3333-4333-8333-333333333333',
    businessId: '44444444-4444-4444-8444-444444444444',
    role: 'OWNER',
    permissions: [
      'catalog.view',
      'catalog.edit',
      'catalog.pricing',
      'catalog.publish',
      'inventory.view',
      'inventory.adjust',
    ],
    shopIds: [shopId],
    shopSummaries: [{ id: shopId, name: 'TUX Maadi', active: true, temporaryClosed: false }],
  },
  csrfToken: 'a'.repeat(64),
};

type Command = Record<string, unknown> & { type?: string };

async function mockPublishing(
  page: Page,
  {
    pendingPriceApproval = false,
    withMediaRecipeChanges = false,
  }: { pendingPriceApproval?: boolean; withMediaRecipeChanges?: boolean } = {},
) {
  let currentPublishVersion = 48;
  let pendingSchedule = true;
  const commands: Command[] = [];

  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(ownerSession),
    });
  });

  await page.route('**/api/admin/catalog**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (request.method() === 'GET' && url.searchParams.get('view') === 'publishing') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          shopId,
          currentPublishVersion,
          versions: [
            {
              shopId,
              publishVersion: currentPublishVersion,
              operationsConfigurationVersion: currentPublishVersion,
              sourceKind: currentPublishVersion === 48 ? 'DRAFT' : 'ROLLBACK',
              draftId: currentPublishVersion === 48 ? draftId : null,
              publishedByEmployeeId: ownerSession.principal.employeeId,
              restoredFromPublishVersion: currentPublishVersion === 48 ? null : 47,
              publishedAt: '2026-09-11T00:00:00.000Z',
            },
            {
              shopId,
              publishVersion: 47,
              operationsConfigurationVersion: 47,
              sourceKind: 'DRAFT',
              draftId: '77777777-7777-4777-8777-777777777777',
              publishedByEmployeeId: ownerSession.principal.employeeId,
              restoredFromPublishVersion: null,
              publishedAt: '2026-09-10T12:00:00.000Z',
            },
          ],
          draftPreviews: [
            {
              draftId,
              shopId,
              basePublishVersion: 48,
              currentPublishVersion,
              draftRevision: 2,
              stale: currentPublishVersion !== 48,
              changedProductIds: ['11111111-1111-4111-8111-111111111111'],
              priceChangedProductIds: ['11111111-1111-4111-8111-111111111111'],
              changedRelationCounts: {
                productModifierLinks: 0,
                comboBeverageOptions: 0,
                recipeLines: withMediaRecipeChanges ? 1 : 0,
              },
              changes: withMediaRecipeChanges
                ? [
                    {
                      kind: 'product',
                      id: '11111111-1111-4111-8111-111111111111',
                      status: 'modified',
                      before: { name: 'Classic Smash', imageKey: null },
                      after: {
                        name: 'Classic Smash',
                        imageKey: 'private/shop-a/images/new.png',
                      },
                      changedFields: ['imageKey'],
                    },
                  ]
                : undefined,
            },
          ],
          schedules: pendingSchedule
            ? [
                {
                  id: scheduleId,
                  shopId,
                  draftId,
                  expectedDraftRevision: 2,
                  status: 'PENDING',
                  timezone: 'Africa/Cairo',
                  localScheduledAt: '2099-09-11T08:00:00',
                  scheduledFor: '2099-09-11T05:00:00.000Z',
                  targetBasePublishVersion: 48,
                  attemptCount: 0,
                  lastError: null,
                },
              ]
            : [],
        }),
      });
      return;
    }

    if (request.method() === 'GET' && url.searchParams.get('view') === 'recurring-availability') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ shopId, products: [], rules: [] }),
      });
      return;
    }

    if (request.method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          shopId,
          currentPublishVersion,
          categories: [],
          products: [],
          drafts: [
            {
              id: draftId,
              shopId,
              title: 'Lunch price update',
              status: 'DRAFT',
              basePublishVersion: 48,
              draftRevision: 2,
              publishedVersion: null,
              updatedAt: '2026-09-11T00:00:00.000Z',
            },
          ],
        }),
      });
      return;
    }

    expect(request.headers()['x-tux-admin-csrf']).toBe(ownerSession.csrfToken);
    const body = request.postDataJSON() as Command;
    commands.push(body);

    if (body.type === 'schedule.cancel') {
      pendingSchedule = false;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          scheduleId,
          status: 'CANCELLED',
          idempotentReplay: false,
        }),
      });
      return;
    }
    if (body.type === 'draft.publish') {
      if (pendingPriceApproval) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            state: 'PENDING_APPROVAL',
            approvalRequestId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          }),
        });
        return;
      }
      currentPublishVersion += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          draftId,
          publishVersion: currentPublishVersion,
          operationsConfigurationVersion: currentPublishVersion,
        }),
      });
      return;
    }

    await route.fulfill({ status: 400, body: '{}' });
  });

  return { commands };
}

test('C5 publication review displays photo and recipe changes before version-fenced release', async ({
  page,
}) => {
  const fixture = await mockPublishing(page, { withMediaRecipeChanges: true });
  await page.goto('/catalog/products/publishing');
  await expect(page.getByRole('heading', { name: 'Before → After review' })).toBeVisible();
  await expect(page.getByText('Classic Smash')).toBeVisible();
  await expect(page.getByText('Product image')).toBeVisible();
  await expect(page.getByText('Photo added')).toBeVisible();
  await expect(page.getByText('1 recipe line changed')).toBeVisible();
  await expect(page.getByText('private/shop-a/images/new.png')).toHaveCount(0);
  expect(fixture.commands).toEqual([]);

  await page
    .getByRole('checkbox', {
      name: 'I reviewed the changes and confirm publication for this shop.',
    })
    .check();
  await page.getByRole('button', { name: 'Publish now' }).click();
  await expect(page.getByText('Catalog published.')).toBeVisible();
  expect(fixture.commands).toEqual([
    expect.objectContaining({
      type: 'draft.publish',
      draftId,
      shopId,
      expectedDraftRevision: 2,
      expectedVersion: 48,
    }),
  ]);
});

test('publish review shows version-fenced draft diff and prevents unverified scheduling', async ({
  page,
}) => {
  const fixture = await mockPublishing(page);
  await page.goto('/catalog/products/publishing');

  await expect(page.getByRole('heading', { name: 'Review & publish' })).toBeVisible();
  await expect(page.getByText('Shop scoped')).toBeVisible();
  await expect(page.getByText('1 product changed')).toBeVisible();
  await expect(page.getByText('1 price change')).toBeVisible();
  await expect(page.getByText('Automatic scheduling is unavailable')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Restore version 47' })).toHaveCount(0);
  await expect(page.getByLabel('Activation time (Cairo)')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Schedule publish' })).toHaveCount(0);
  expect(fixture.commands).toEqual([]);
});

test('catalog price approval remains pending without falsely publishing prices', async ({
  page,
}) => {
  const fixture = await mockPublishing(page, { pendingPriceApproval: true });
  await page.goto('/catalog/products/publishing');

  await page
    .getByRole('checkbox', {
      name: 'I reviewed the changes and confirm publication for this shop.',
    })
    .check();
  await page.getByRole('button', { name: 'Publish now' }).click();
  await expect(
    page.getByText('Catalog was not published. The server requires its workflow update.'),
  ).toBeVisible();
  await expect(page.getByText('Catalog published.')).toHaveCount(0);
  expect(fixture.commands.at(-1)).toMatchObject({
    type: 'draft.publish',
    draftId,
    shopId,
    expectedDraftRevision: 2,
    expectedVersion: 48,
  });
  await page.reload();
  await expect(page.getByText('Live catalog · publish version 48')).toBeVisible();
});

test('old schedules can be cancelled but copy and version restore are retired', async ({
  page,
}) => {
  const fixture = await mockPublishing(page);
  await page.goto('/catalog/products/publishing');
  await expect(page.getByRole('button', { name: /Restore version/ })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Selective catalog copy' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel scheduled publish' }).click();
  await expect(page.getByText('Scheduled publish cancelled.')).toBeVisible();
  expect(fixture.commands.at(-1)).toMatchObject({
    type: 'schedule.cancel',
    scheduleId,
  });
});

for (const viewport of ADMIN_WIDE_TABLET_VIEWPORTS) {
  test(`publish review remains usable on ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockPublishing(page);
    await page.goto('/catalog/products/publishing');

    await expect(page.getByRole('heading', { name: 'Review & publish' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Publish now' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Restore version 47' })).toHaveCount(0);
    await expect(page.getByText('Automatic scheduling is unavailable')).toHaveCount(0);
    await expect(page.getByLabel('Activation time (Cairo)')).toHaveCount(0);
  });
}

if (process.env['P02_CAPTURE'] === '1') {
  const widths = [
    { width: 1440, height: 900 },
    { width: 1280, height: 800 },
    { width: 768, height: 1024 },
    { width: 390, height: 844 },
    { width: 375, height: 844 },
    { width: 320, height: 720 },
  ] as const;
  for (const viewport of widths) {
    test(`P02 screenshots: legacy catalog recovery ${viewport.width}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await mockPublishing(page);
      await page.goto('/catalog/products/publishing');
      await expect(page.getByRole('heading', { name: 'Review & publish' })).toBeVisible();
      await page.screenshot({
        path: `artifacts/p02/catalog-publish-${viewport.width}-light.png`,
        fullPage: true,
      });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.screenshot({
        path: `artifacts/p02/catalog-publish-${viewport.width}-dark.png`,
        fullPage: true,
      });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    });
  }
}

const shop = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherShop = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const firstDraft = '55555555-5555-4555-8555-555555555555';
const secondDraft = '66666666-6666-4666-8666-666666666666';
const product = '11111111-1111-4111-8111-111111111111';
const csrfToken = 'a'.repeat(64);

type Draft = { draftId: string; draftRevision: number; changedName: string };
async function publishingFixture(page: Page) {
  let drafts: Draft[] = [
    { draftId: firstDraft, draftRevision: 1, changedName: 'Original change' },
    { draftId: secondDraft, draftRevision: 1, changedName: 'Other change' },
  ];
  let publishVersion = 48;
  let reads = 0;
  let pendingSchedule = true;
  const publishes: Record<string, unknown>[] = [];
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        csrfToken,
        principal: {
          employeeId: '33333333-3333-4333-8333-333333333333',
          businessId: '44444444-4444-4444-8444-444444444444',
          role: 'OWNER',
          permissions: ['catalog.view', 'catalog.edit', 'catalog.publish', 'catalog.pricing'],
          shopIds: [shop, otherShop],
          shopSummaries: [
            { id: shop, name: 'Maadi', active: true, temporaryClosed: false },
            { id: otherShop, name: 'Zamalek', active: true, temporaryClosed: false },
          ],
        },
      }),
    });
  });
  await page.route('**/api/admin/catalog**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const requestedShop = url.searchParams.get('shopId') ?? shop;
    if (request.method() === 'GET' && url.searchParams.get('view') === 'publishing') {
      reads += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          shopId: requestedShop,
          currentPublishVersion: publishVersion,
          versions: [],
          schedules: pendingSchedule
            ? [
                {
                  id: '77777777-7777-4777-8777-777777777777',
                  shopId: requestedShop,
                  draftId: firstDraft,
                  expectedDraftRevision: 1,
                  status: 'PENDING',
                  timezone: 'Africa/Cairo',
                  localScheduledAt: '2099-09-11T08:00:00',
                  scheduledFor: '2099-09-11T05:00:00.000Z',
                  targetBasePublishVersion: 48,
                  attemptCount: 0,
                  lastError: null,
                },
              ]
            : [],
          draftPreviews:
            requestedShop === shop
              ? drafts.map((draft) => ({
                  shopId: shop,
                  draftId: draft.draftId,
                  draftRevision: draft.draftRevision,
                  basePublishVersion: 48,
                  currentPublishVersion: publishVersion,
                  stale: false,
                  changedProductIds: [product],
                  priceChangedProductIds: [],
                  changedRelationCounts: {
                    productModifierLinks: 0,
                    comboBeverageOptions: 0,
                    recipeLines: 0,
                  },
                  changes: [
                    {
                      kind: 'product',
                      id: product,
                      status: 'modified',
                      changedFields: ['name'],
                      before: { name: 'Original' },
                      after: { name: draft.changedName },
                    },
                  ],
                }))
              : [],
        }),
      });
      return;
    }
    if (request.method() === 'POST') {
      expect(request.headers()['x-tux-admin-csrf']).toBe(csrfToken);
      const body = request.postDataJSON() as Record<string, unknown>;
      if (body['type'] === 'schedule.cancel') {
        pendingSchedule = false;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, status: 'CANCELLED' }),
        });
        return;
      }
      publishes.push(body);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          draftId: body['draftId'],
          publishVersion: ++publishVersion,
          operationsConfigurationVersion: publishVersion,
        }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  return {
    publishes,
    get reads() {
      return reads;
    },
    setDrafts(next: Draft[]) {
      drafts = next;
    },
    setVersion(next: number) {
      publishVersion = next;
    },
  };
}

const publishButton = (page: Page) =>
  page.getByRole('button', { name: 'Publish now', exact: true });
const consent = (page: Page) =>
  page.getByRole('checkbox', {
    name: 'I reviewed the changes and confirm publication for this shop.',
  });
async function refreshPublishing(page: Page, fixture: { readonly reads: number }) {
  const prior = fixture.reads;
  // Cancelling a preserved schedule invalidates the publishing query and forces
  // a server refresh without waiting for the query's 15-second stale timeout.
  await page.getByRole('button', { name: 'Cancel scheduled publish' }).click();
  await expect.poll(() => fixture.reads).toBeGreaterThan(prior);
}

test('new server revision and changed preview invalidate checked publication before POST', async ({
  page,
}) => {
  const fixture = await publishingFixture(page);
  await page.goto('/catalog/products/publishing');
  await expect(consent(page)).toBeVisible();
  await consent(page).check();
  await expect(publishButton(page)).toBeEnabled();

  fixture.setDrafts([
    { draftId: firstDraft, draftRevision: 2, changedName: 'Changed in another session' },
    { draftId: secondDraft, draftRevision: 1, changedName: 'Other change' },
  ]);
  await refreshPublishing(page, fixture);
  await expect(consent(page)).not.toBeChecked();
  await expect(publishButton(page)).toBeDisabled();
  expect(fixture.publishes).toHaveLength(0);

  await consent(page).check();
  await publishButton(page).click();
  await expect(page.getByText('Catalog published.')).toBeVisible();
  expect(fixture.publishes).toHaveLength(1);
  expect(fixture.publishes[0]).toMatchObject({
    type: 'draft.publish',
    shopId: shop,
    draftId: firstDraft,
    expectedDraftRevision: 2,
    expectedVersion: 48,
  });
});

test('preview content change without revision invalidates confirmation', async ({ page }) => {
  const fixture = await publishingFixture(page);
  await page.goto('/catalog/products/publishing');
  await consent(page).check();
  fixture.setDrafts([
    { draftId: firstDraft, draftRevision: 1, changedName: 'Different preview' },
    { draftId: secondDraft, draftRevision: 1, changedName: 'Other change' },
  ]);
  await refreshPublishing(page, fixture);
  await expect(consent(page)).not.toBeChecked();
  await expect(publishButton(page)).toBeDisabled();
  expect(fixture.publishes).toEqual([]);
});

test('selected draft disappearing never falls back to publishing a different draft', async ({
  page,
}) => {
  const fixture = await publishingFixture(page);
  await page.goto('/catalog/products/publishing');
  await page.getByLabel('Changes to review').selectOption(secondDraft);
  await consent(page).check();
  fixture.setDrafts([{ draftId: firstDraft, draftRevision: 1, changedName: 'Original change' }]);
  await refreshPublishing(page, fixture);
  await expect(page.getByText('No saved changes to review')).toBeVisible();
  await expect(page.getByLabel('Changes to review')).toHaveValue('');
  await expect(publishButton(page)).toHaveCount(0);
  expect(fixture.publishes).toEqual([]);
});

test('selection and shop switch clear confirmation without obsolete requester PIN', async ({
  page,
}) => {
  await publishingFixture(page);
  await page.goto('/catalog/products/publishing');
  const pin = page.getByLabel('Requester PIN (when required by approval policy)');
  await consent(page).check();
  await page.getByLabel('Changes to review').selectOption(secondDraft);
  await expect(consent(page)).not.toBeChecked();
  await expect(pin).toHaveCount(0);
  await consent(page).check();
  await page.locator('.shop-switcher select').selectOption(otherShop);
  await expect(page.getByText('No saved changes to review')).toBeVisible();
  await page.locator('.shop-switcher select').selectOption(shop);
  await expect(pin).toHaveCount(0);
  await expect(consent(page)).not.toBeChecked();
});

test('changed between confirmation and preflight fetch fails closed without POST', async ({
  page,
}) => {
  const fixture = await publishingFixture(page);
  await page.goto('/catalog/products/publishing');
  await consent(page).check();
  fixture.setDrafts([
    { draftId: firstDraft, draftRevision: 2, changedName: 'Concurrent edit' },
    { draftId: secondDraft, draftRevision: 1, changedName: 'Other change' },
  ]);
  await publishButton(page).click();
  await expect(page.getByRole('alert')).toContainText('reviewed draft changed');
  expect(fixture.publishes).toEqual([]);
});
