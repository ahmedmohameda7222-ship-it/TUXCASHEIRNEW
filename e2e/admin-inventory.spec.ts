import { captureAdminSequence } from './adminViewportSequence';
import {
  capturePremiumScreenshot,
  premiumVisualViewports,
  captureTargetedAcceptance,
  verifyTargetedVisualLayout,
} from './premiumVisualEvidence';
import { expect, test, type Page, type Route } from '@playwright/test';
import { ADMIN_CORE_VIEWPORTS } from './adminViewports';

const shopId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherShopId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const itemId = '11111111-1111-4111-8111-111111111111';
const alphabeticalFirstItemId = '88888888-8888-4888-8888-888888888888';
const adjustmentReasonId = '22222222-2222-4222-8222-222222222222';
const wasteReasonId = '33333333-3333-4333-8333-333333333333';
const csrfToken = 'i'.repeat(64);

const ownerSession = {
  principal: {
    employeeId: '44444444-4444-4444-8444-444444444444',
    businessId: '55555555-5555-4555-8555-555555555555',
    role: 'OWNER',
    permissions: [
      'purchasing.view',
      'inventory.view',
      'inventory.adjust',
      'inventory.stocktake',
      'inventory.transfer',
      'inventory.override_negative',
      'purchasing.manage',
    ],
    shopIds: [shopId, otherShopId],
    shopSummaries: [
      { id: shopId, name: 'TUX Maadi', active: true, temporaryClosed: false },
      { id: otherShopId, name: 'TUX QA Shop B', active: false, temporaryClosed: true },
    ],
  },
  csrfToken,
};

type InventoryCommand = Record<string, unknown>;

async function mockInventory(
  page: Page,
  options: {
    failCommandType?: string;
    failureCode?: string;
    failureCodesByCommand?: Readonly<Record<string, string>>;
    itemActive?: boolean;
    includeAlphabeticalFirst?: boolean;
    includePurchaseConversion?: boolean;
    exactThresholdMicros?: number;
    includeSecondTrackedItem?: boolean;
    pendingAdjustment?: boolean;
    noReasonCodes?: boolean;
    role?: 'OWNER' | 'ADMIN';
    emptyStock?: boolean;
    openingStockEligible?: boolean;
    includeMovementHistory?: boolean;
    manyItems?: boolean;
    longIngredientName?: boolean;
  } = {},
) {
  const commands: InventoryCommand[] = [];
  const movementReads: string[] = [];
  let onHandMicros = options.emptyStock ? 0 : 3_200_000;
  const reservedMicros = options.emptyStock ? 0 : 1_100_000;
  let deleted = false;
  let openingStockEligible = options.openingStockEligible;
  let openingCost: number | null = openingStockEligible ? null : 12000;
  let definitionVersion = 1;

  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ...ownerSession,
        principal: { ...ownerSession.principal, role: options.role ?? 'OWNER' },
      }),
    });
  });

  await page.route('**/api/admin/purchasing**', async (route) => {
    await route.fulfill({
      status: 200,
      json: { shopId, suppliers: [], inventoryItems: [], purchases: [] },
    });
  });
  await page.route('**/api/admin/inventory**', async (route: Route) => {
    const request = route.request();
    if (request.method() === 'GET') {
      const url = new URL(request.url());
      expect(url.searchParams.get('shopId')).toBe(shopId);
      const view = url.searchParams.get('view');
      if (view === 'stocktake-eligibility') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ allowed: true, code: 'off_shift_allowed' }),
        });
        return;
      }
      if (view === 'stocktake-sessions') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, sessions: [] }),
        });
        return;
      }
      const requestedInventoryItemId = url.searchParams.get('inventoryItemId');
      if (requestedInventoryItemId !== null) {
        if (!options.includeMovementHistory)
          throw new Error('Movement history must be fetched only when explicitly selected');
        movementReads.push(requestedInventoryItemId);
        expect(requestedInventoryItemId).toBe(itemId);
        await route.fulfill({
          json: {
            inventoryItemId: itemId,
            history: [
              {
                id: 'movement-1',
                movementType: 'PURCHASE_RECEIPT',
                quantityDeltaMicros: 3200000,
                reservedDeltaMicros: 0,
                reasonLabel: 'Receipt',
                createdAt: '2026-12-26T10:00:00Z',
              },
              {
                id: 'movement-2',
                movementType: 'ORDER_RESERVED',
                quantityDeltaMicros: 0,
                reservedDeltaMicros: 1100000,
                reasonLabel: null,
                createdAt: '2026-12-26T11:00:00Z',
              },
            ],
          },
        });
        return;
      }
      const workspace = {
        shopId,
        shops: [
          { id: shopId, name: 'TUX Maadi' },
          { id: otherShopId, name: 'TUX Zamalek' },
        ],
        items: [
          {
            id: itemId,
            name: options.longIngredientName
              ? 'شرائح اللحم البقري الطازج بالتوابل الخاصة من المعادي'
              : 'Beef',
            unitLabel: 'kg',
            trackingMode: 'RECIPE_TRACKED',
            active: options.itemActive ?? true,
            onHandMicros,
            reservedMicros,
            availableMicros: onHandMicros - reservedMicros,
            weightedUnitCostMinor: openingCost,
            openingStockEligible,
            history: [],
            lowStockThresholdMicros: options.exactThresholdMicros ?? 1_000_000,
            definitionVersion,
            ...(options.includePurchaseConversion
              ? {
                  definitionVersion: 7,
                  conversions: [
                    {
                      id: '66666666-6666-4666-8666-666666666667',
                      inventoryItemId: itemId,
                      purchaseUnitLabel: 'case',
                      baseMicrosPerPurchaseUnit: 12_000_000,
                      active: true,
                      definitionVersion: 3,
                    },
                  ],
                }
              : {}),
          },
          ...(options.includeSecondTrackedItem
            ? [
                {
                  id: '99999999-9999-4999-8999-999999999998',
                  name: 'Rice',
                  unitLabel: 'g',
                  trackingMode: 'RECIPE_TRACKED',
                  active: true,
                  definitionVersion: 1,
                  onHandMicros: 1_000_000,
                  reservedMicros: 0,
                  availableMicros: 1_000_000,
                  weightedUnitCostMinor: 0,
                  history: [],
                },
              ]
            : []),
          ...(options.manyItems
            ? Array.from({ length: 15 }, (_, n) => ({
                id: `a1000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`,
                name: `Stock ingredient ${String(n + 1).padStart(2, '0')}`,
                unitLabel: 'kg',
                trackingMode: 'RECIPE_TRACKED',
                active: true,
                onHandMicros: 2200000,
                reservedMicros: 100000,
                availableMicros: 2100000,
                weightedUnitCostMinor: 12000,
                history: [],
                lowStockThresholdMicros: 1000000,
                definitionVersion: 1,
              }))
            : []),
          ...(options.includeAlphabeticalFirst
            ? [
                {
                  id: alphabeticalFirstItemId,
                  name: 'Apple',
                  unitLabel: 'kg',
                  trackingMode: 'RECIPE_TRACKED',
                  active: true,
                  onHandMicros: 2_000_000,
                  reservedMicros: 0,
                  availableMicros: 2_000_000,
                  weightedUnitCostMinor: 12000,
                  history: [],
                },
              ]
            : []),
        ],
        reasonCodes: options.noReasonCodes
          ? []
          : [
              {
                id: adjustmentReasonId,
                key: 'COUNT_CORRECTION',
                family: 'STOCK_ADJUSTMENT',
                label: 'Count correction',
              },
              {
                id: wasteReasonId,
                key: 'SPOILAGE',
                family: 'WASTE',
                label: 'Spoilage',
              },
            ],
        transfers: [
          {
            id: '77777777-7777-4777-8777-777777777777',
            sourceShopId: otherShopId,
            destinationShopId: shopId,
            status: 'SENT',
            sentAt: '2026-09-19T03:00:00.000Z',
            receivedAt: null,
            lines: [
              {
                inventoryItemId: itemId,
                itemName: 'Beef',
                unitLabel: 'kg',
                quantityMicros: 400_000,
              },
            ],
          },
        ],
        intelligence: {
          periodLabel: 'Last 30 days',
          reorderSuggestions: [
            {
              inventoryItemId: itemId,
              itemName: 'Beef',
              unitLabel: 'kg',
              availableMicros: onHandMicros - reservedMicros,
              incomingMicros: 0,
              parLevelMicros: 3_000_000,
              reorderPointMicros: 2_500_000,
              suggestedOrderMicros: 900_000,
              preferredSupplierId: null,
              preferredPurchaseUnit: 'case',
              leadTimeDays: 2,
              minimumOrderMicros: null,
              orderMultipleMicros: null,
              version: 4,
            },
          ],
          variances: [],
          marginAlerts: [],
        },
      };
      if (deleted) workspace.items = workspace.items.filter((item) => item.id !== itemId);
      await route.fulfill({
        status: 200,
        json:
          view === 'reorder'
            ? workspace.intelligence
            : view === 'directory'
              ? { shopId, items: workspace.items, reasonCodes: workspace.reasonCodes }
              : workspace,
      });
      return;
    }

    expect(request.method()).toBe('POST');
    expect(request.headers()['x-tux-admin-csrf']).toBe(csrfToken);
    const command = request.postDataJSON() as InventoryCommand;
    commands.push(command);

    const commandType = String(command.type);
    const commandFailure =
      options.failureCodesByCommand?.[commandType] ??
      (commandType === options.failCommandType
        ? (options.failureCode ?? 'inventory_conflict')
        : null);
    if (commandFailure) {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: commandFailure }),
      });
      return;
    }

    if (command.type === 'item.opening-stock') {
      if (!openingStockEligible) {
        await route.fulfill({ status: 409, json: { error: 'inventory_opening_stock_conflict' } });
        return;
      }
      const payload = command.payload as {
        openingQuantityMicros: number;
        openingUnitCostMinor: number | null;
      };
      onHandMicros = payload.openingQuantityMicros;
      openingCost = payload.openingUnitCostMinor;
      openingStockEligible = false;
      definitionVersion += 1;
      await route.fulfill({
        status: 200,
        json: { ok: true, entityId: itemId, version: definitionVersion },
      });
      return;
    }
    if (command.type === 'item.delete') {
      if (onHandMicros !== 0 || reservedMicros !== 0) {
        await route.fulfill({ status: 409, json: { error: 'inventory_delete_stock_conflict' } });
        return;
      }
      deleted = true;
      await route.fulfill({
        status: 200,
        json: { ok: true, entityId: itemId, version: 2, active: false },
      });
      return;
    }
    if (command.type === 'adjust' && options.pendingAdjustment) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, idempotentReplay: false, state: 'PENDING_APPROVAL' }),
      });
      return;
    }
    if (command.type === 'adjust') {
      onHandMicros += Number(command.quantityDeltaMicros);
    }
    if (command.type === 'waste') {
      onHandMicros -= Number(command.quantityMicros);
    }
    if (command.type === 'stocktake.begin') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          idempotentReplay: false,
          stocktakeId: '99999999-9999-4999-8999-999999999999',
          lines: [
            {
              inventoryItemId: itemId,
              snapshotOnHandMicros: onHandMicros,
              snapshotReservedMicros: reservedMicros,
              unitCostMinor: 12000,
            },
          ],
        }),
      });
      return;
    }
    if (command.type === 'stocktake.save') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, idempotentReplay: false, draftRevision: 1 }),
      });
      return;
    }
    if (command.type === 'stocktake.post') {
      const lines = command.lines as Array<{ actualCountMicros: number }>;
      onHandMicros = lines[0]?.actualCountMicros ?? onHandMicros;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, idempotentReplay: false }),
    });
  });

  return { commands, movementReads };
}

test('I1 desktop inventory starts with a full-width directory and approved action order', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 940 });
  await mockInventory(page);
  await page.goto('/inventory');
  await expect(page.getByRole('region', { name: 'Inventory items' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Inventory item detail' })).toBeHidden();
  await expect(page.locator('.admin-inventory-row.is-selected')).toHaveCount(0);

  const actions = await page
    .locator('.admin-inventory-page-actions')
    .evaluate((container) =>
      Array.from(container.children, (child) =>
        child.tagName === 'DETAILS'
          ? child.querySelector('summary')?.textContent?.trim()
          : child.textContent?.trim(),
      ),
    );
  expect(actions).toEqual(['Stock count', 'Add item']);
  await page.screenshot({ path: 'test-results/inventory-i1-desktop-1440.png' });
});

test('I1 desktop sorts the first displayed item without opening it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 940 });
  await mockInventory(page, { includeAlphabeticalFirst: true });
  await page.goto('/inventory');
  await expect(page.locator('.admin-inventory-row').first()).toContainText('Apple');
  await expect(page.locator('.admin-inventory-row.is-selected')).toHaveCount(0);
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Apple/ })
    .click();
  await expect(page.getByRole('complementary', { name: 'Inventory item detail' })).toContainText(
    'Apple',
  );
});

test('I1 mobile-first phone shows a complete first item above fixed navigation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockInventory(page);
  await page.goto('/inventory');

  const first = page
    .getByRole('region', { name: 'Inventory items' })
    .locator('.admin-inventory-row')
    .first();
  await expect(first).toContainText('Beef');
  await expect(first).toContainText('kg');
  await expect(first).toContainText('In stock');
  const rowBox = await first.boundingBox();
  expect(rowBox).not.toBeNull();
  expect(rowBox!.y + rowBox!.height).toBeLessThanOrEqual(844 - 72);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('I1 phone opens the inventory list without forcing an inspector route', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockInventory(page);
  await page.goto('/inventory');
  await expect(page.getByRole('region', { name: 'Inventory items' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Inventory item detail' })).toBeHidden();
  await page.screenshot({ path: 'test-results/inventory-i1-mobile-390.png' });
});

test('I1 mobile item detail replaces the directory header with a visible single-pane inspector', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockInventory(page);
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();

  const inspector = page.getByRole('complementary', { name: 'Inventory item detail' });
  const itemHeading = inspector.getByRole('heading', { name: 'Beef' });
  await expect(itemHeading).toBeVisible();
  await expect(page.getByRole('link', { name: /back to inventory items/i })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeHidden();
  const headingBox = await itemHeading.boundingBox();
  expect(headingBox).not.toBeNull();
  expect(headingBox!.y).toBeLessThan(240);
  await page.screenshot({ path: 'test-results/inventory-i1-item-detail-mobile-390.png' });
});

test('I1 360px inspector keeps available primary and secondary balances on one readable row', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await mockInventory(page);
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();

  const cards = page.locator('.inventory-balance-grid > div');
  await expect(cards).toHaveCount(3);
  const topEdges = await cards.evaluateAll((elements) =>
    elements.map((element) => element.getBoundingClientRect().top),
  );
  expect(topEdges[0]!).toBeLessThan(topEdges[1]!);
  expect(Math.abs(topEdges[1]! - topEdges[2]!)).toBeLessThanOrEqual(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: 'test-results/inventory-i1-item-detail-mobile-360.png' });
});

test('I2 mobile create and edit forms are focused above the directory and restore context', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockInventory(page);
  await page.goto('/inventory');

  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  const addEditor = page.getByRole('region', { name: 'Add inventory item' });
  await expect(addEditor.getByLabel('Item name')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeHidden();
  const addBox = await addEditor.getByLabel('Item name').boundingBox();
  expect(addBox).not.toBeNull();
  expect(addBox!.y).toBeLessThan(290);
  await page.screenshot({ path: 'test-results/inventory-i2-add-mobile-390.png' });
  await addEditor.getByRole('button', { name: 'Close' }).click();

  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible();
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await page.getByText('More actions', { exact: true }).click();
  await page.getByRole('button', { name: 'Edit item' }).click();

  const editEditor = page.getByRole('region', { name: 'Edit inventory item' });
  await expect(editEditor.getByLabel('Item name')).toHaveValue('Beef');
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeHidden();
  const editBox = await editEditor.getByLabel('Item name').boundingBox();
  expect(editBox).not.toBeNull();
  expect(editBox!.y).toBeLessThan(290);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: 'test-results/inventory-i2-edit-mobile-390.png' });
  await editEditor.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('complementary', { name: 'Inventory item detail' })).toBeVisible();
});

test('simple inventory edit removes packaging controls while retaining known unit choices for thresholds', async ({
  page,
}) => {
  const { commands } = await mockInventory(page, { includePurchaseConversion: true });
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await page.getByText('More actions', { exact: true }).click();
  await page.getByRole('button', { name: 'Edit item' }).click();
  const editor = page.getByRole('region', { name: 'Edit inventory item' });
  await expect(editor.getByRole('heading', { name: 'Automatic units' })).toHaveCount(0);
  await expect(editor.getByRole('heading', { name: 'Packaging' })).toHaveCount(0);
  await expect(editor.getByRole('button', { name: 'Add packaging' })).toHaveCount(0);
  await expect(editor.getByLabel('Threshold unit').locator('option[value="case"]')).toHaveCount(1);
  expect(commands).toHaveLength(0);
});

test('I2 preserves exact six-decimal threshold micros after edit form initialization', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockInventory(page, { exactThresholdMicros: Number.MAX_SAFE_INTEGER });
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await page.getByText('More actions', { exact: true }).click();
  await page.getByRole('button', { name: 'Edit item' }).click();

  await expect(
    page.getByRole('region', { name: 'Edit inventory item' }).getByLabel(/Low-stock limit/),
  ).toHaveValue('9007199254.740991');
});

test('I2 create submits accurate zero threshold and tracking selection without stock overwrite', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { commands } = await mockInventory(page);
  await page.goto('/inventory');
  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Add inventory item' });
  await editor.getByLabel('Item name').fill('Minced beef');
  await editor.getByLabel('Inventory unit', { exact: true }).selectOption('kg');
  await editor.getByLabel('Tracking mode').selectOption('BULK_MANUAL');
  await editor.getByLabel(/Low-stock limit/).fill('0');
  await editor.getByRole('button', { name: 'Create inventory item' }).click();

  await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({
    type: 'item.create',
    entityId: null,
    expectedVersion: null,
    payload: {
      name: 'Minced beef',
      unitLabel: 'kg',
      trackingMode: 'BULK_MANUAL',
      lowStockThresholdMicros: 0,
    },
  });
  expect(JSON.stringify(commands[0])).not.toContain('onHandMicros');
});

test('restaurant unit picker supports bundles, packaging and custom units with an exact piece-based threshold', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { commands } = await mockInventory(page);
  await page.goto('/inventory');
  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Add inventory item' });
  const select = editor.getByLabel('Inventory unit', { exact: true });
  for (const unit of [
    'dozen',
    'half dozen',
    'bag',
    'can',
    'sheet',
    'box',
    'carton',
    'sachet',
    'portion',
    'patty',
    '__custom',
  ])
    await expect(select.locator(`option[value="${unit}"]`)).toHaveCount(1);
  await select.selectOption('__custom');
  await expect(editor.getByLabel('Custom unit name')).toHaveValue('');
  await select.selectOption('dozen');
  await expect(editor.getByText('Stock is counted in pieces', { exact: false })).toBeVisible();
  await editor.getByLabel('Item name').fill('Eggs');
  await expect(editor.getByLabel('Low-stock limit (dozen)')).toHaveValue('');
  await editor.getByLabel('Low-stock limit (dozen)').pressSequentially('2');
  await editor.getByRole('button', { name: 'Create inventory item' }).click();
  await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({
    type: 'item.create',
    payload: { name: 'Eggs', unitLabel: 'piece', lowStockThresholdMicros: 24_000_000 },
  });
});

test('I2 edit retains item version without changing historical conversions or exposing archive controls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { commands } = await mockInventory(page, { includePurchaseConversion: true });
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await page.getByText('More actions', { exact: true }).click();
  await page.getByRole('button', { name: 'Edit item' }).click();

  const editor = page.getByRole('region', { name: 'Edit inventory item' });
  await editor.getByLabel(/Low-stock limit/).fill('0.000001');
  await editor.getByRole('button', { name: 'Save item' }).click();
  await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({
    type: 'item.update',
    entityId: itemId,
    expectedVersion: 7,
    payload: { lowStockThresholdMicros: 1, unitLabel: 'kg', trackingMode: 'RECIPE_TRACKED' },
  });

  await expect(editor.getByRole('button', { name: 'Add packaging' })).toHaveCount(0);
  await expect(
    editor.getByRole('button', { name: /archive inventory item|restore inventory item/i }),
  ).toHaveCount(0);
  expect(commands).toHaveLength(1);
});

test('inventory renders overview, purchase history, and stock action entry points', async ({
  page,
}) => {
  await mockInventory(page);
  await page.goto('/inventory');

  await expect(page.getByRole('heading', { name: 'Inventory' })).toBeVisible();
  await page.getByRole('button', { name: /Beef/ }).click();

  const inspector = page.getByRole('complementary', { name: 'Inventory item detail' });
  await expect(inspector.getByText('On hand', { exact: true })).toBeVisible();
  await expect(page.getByRole('definition').filter({ hasText: /^3\.2 kg$/ })).toBeVisible();
  await expect(inspector.getByText('Reserved', { exact: true })).toBeVisible();
  await expect(page.getByRole('definition').filter({ hasText: /^1\.1 kg$/ })).toBeVisible();
  await expect(inspector.getByText('Available', { exact: true })).toBeVisible();
  await expect(page.getByRole('definition').filter({ hasText: /^2\.1 kg$/ })).toBeVisible();
  await expect(
    inspector.getByRole('tablist', { name: 'Inventory item information' }).getByRole('tab'),
  ).toHaveCount(3);
  await expect(inspector.getByRole('tab', { name: 'Stock & movements' })).toHaveCount(0);
  await expect(inspector.getByRole('tab', { name: 'Overview' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(inspector.getByRole('tab', { name: 'Purchase history' })).toBeVisible();

  await expect(page.getByRole('button', { name: 'Adjust stock' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Record waste' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stock count' })).toBeVisible();
  await expect(page.getByText('More actions', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Transfer stock' })).toHaveCount(0);
});

test('inventory keeps inactive item history read-only without adjustment actions', async ({
  page,
}) => {
  await mockInventory(page, { itemActive: false });
  await page.goto('/inventory');

  await page.getByRole('button', { name: /Beef/ }).click();
  await expect(page.getByRole('tab', { name: 'Stock & movements' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Purchase history' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Adjust stock' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Record waste' })).toHaveCount(0);
});

test('mobile modal locks the underlying page, fits a reduced keyboard viewport and restores focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { commands } = await mockInventory(page);
  await page.goto('/inventory');
  await page.getByRole('button', { name: /Beef/ }).click();
  const trigger = page.getByRole('button', { name: 'Adjust stock' });
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Adjust stock' })).toBeFocused();
  const locked = await page.evaluate(() => ({
    root: document.documentElement.style.overflow,
    body: document.body.style.position,
    offset: document.body.style.top,
  }));
  expect(locked.root).toBe('hidden');
  expect(locked.body).toBe('fixed');
  await dialog.getByLabel('Quantity change').focus();
  await page.setViewportSize({ width: 390, height: 450 });
  await expect(dialog.getByLabel('Quantity change')).toBeFocused();
  await dialog.getByLabel('Quantity change').pressSequentially('2');
  const bounds = await dialog.boundingBox();
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(451);
  await page.mouse.move(2, 2);
  await page.mouse.wheel(0, 1000);
  expect(await page.evaluate(() => document.body.style.top)).toBe(locked.offset);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => document.body.style.position)).not.toBe('fixed');
  expect(commands).toHaveLength(0);
});

test('inventory surfaces ordinary mutation conflicts to the operator', async ({ page }) => {
  await mockInventory(page, {
    failCommandType: 'adjust',
    failureCode: 'insufficient_stock',
  });
  await page.goto('/inventory');
  await page.getByRole('button', { name: /Beef/ }).click();

  await page.getByRole('button', { name: 'Adjust stock' }).click();
  await page.getByLabel('Quantity change').fill('-1');
  await page.getByLabel('Adjustment reason').fill('Count correction');
  await page.getByRole('button', { name: 'Post adjustment' }).click();

  await expect(page.getByRole('alert')).toContainText(/not enough available stock/i);
});

test('inventory replaces an older mutation error with the most recent failure', async ({
  page,
}) => {
  await mockInventory(page, {
    failureCodesByCommand: {
      adjust: 'insufficient_stock',
      waste: 'waste_conflict',
    },
  });
  await page.goto('/inventory');
  await page.getByRole('button', { name: /Beef/ }).click();

  await page.getByRole('button', { name: 'Adjust stock' }).click();
  await page.getByLabel('Quantity change').fill('-1');
  await page.getByLabel('Adjustment reason').fill('Count correction');
  await page.getByRole('button', { name: 'Post adjustment' }).click();
  await expect(page.getByRole('alert')).toContainText(/not enough available stock/i);

  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Record waste' }).click();
  await page.getByLabel('Waste quantity').fill('0.25');
  await page.getByLabel('Waste reason').fill('Spoilage');
  await page.getByRole('button', { name: 'Post waste' }).click();
  await expect(page.getByRole('alert')).toContainText(/inventory changed/i);
});

test('inventory clears an older mutation error after a later action succeeds', async ({ page }) => {
  await mockInventory(page, {
    failCommandType: 'adjust',
    failureCode: 'insufficient_stock',
  });
  await page.goto('/inventory');
  await page.getByRole('button', { name: /Beef/ }).click();

  await page.getByRole('button', { name: 'Adjust stock' }).click();
  await page.getByLabel('Quantity change').fill('-1');
  await page.getByLabel('Adjustment reason').fill('Count correction');
  await page.getByRole('button', { name: 'Post adjustment' }).click();
  await expect(page.getByRole('alert')).toContainText(/not enough available stock/i);

  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Record waste' }).click();
  await page.getByLabel('Waste quantity').fill('0.25');
  await page.getByLabel('Waste reason').fill('Spoilage');
  await page.getByRole('button', { name: 'Post waste' }).click();

  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('inventory adjustment and waste use typed reasons even with no configured reasons through the trusted BFF', async ({
  page,
}) => {
  const fixture = await mockInventory(page, { noReasonCodes: true });
  await page.goto('/inventory');
  await page.getByRole('button', { name: /Beef/ }).click();

  await page.getByRole('button', { name: 'Adjust stock' }).click();
  await page.getByLabel('Quantity unit').selectOption('g');
  await page.getByLabel('Quantity change').fill('500');
  await expect(page.getByRole('button', { name: 'Post adjustment' })).toBeDisabled();
  await page.getByLabel('Adjustment reason').fill('Count correction');
  await page.getByLabel('Note').fill('Separate context');
  await page.getByRole('button', { name: 'Post adjustment' }).click();

  await page.getByRole('button', { name: 'Record waste' }).click();
  await page.getByLabel('Quantity unit').selectOption('g');
  await page.getByLabel('Waste quantity').fill('250');
  await expect(page.getByRole('button', { name: 'Post waste' })).toBeDisabled();
  await page.getByLabel('Waste reason').fill('Spoilage');
  await page.getByRole('button', { name: 'Post waste' }).click();

  await expect.poll(() => fixture.commands.length).toBe(2);
  expect(fixture.commands[0]).toMatchObject({
    type: 'adjust',
    shopId,
    inventoryItemId: itemId,
    quantityDeltaMicros: 500_000,
    reason: 'Count correction',
    note: 'Separate context',
    emergencyNegativeOverride: false,
  });
  expect(fixture.commands[1]).toMatchObject({
    type: 'waste',
    shopId,
    inventoryItemId: itemId,
    quantityMicros: 250_000,
    reason: 'Spoilage',
    note: null,
    emergencyNegativeOverride: false,
  });
});

test('I3 mobile Adjust and Waste sheets show the current available stock before posting', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockInventory(page);
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();

  await page.getByRole('button', { name: 'Adjust stock' }).click();
  const adjust = page.getByRole('dialog', { name: 'Adjust stock' });
  await expect(adjust).toContainText('Beef');
  await expect(adjust.getByLabel('Available stock preview')).toContainText('Current2.1 kg');
  await expect(adjust.getByRole('button', { name: 'Post adjustment' })).toBeDisabled();
  await adjust.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Record waste' }).click();
  const waste = page.getByRole('dialog', { name: /Record waste/i });
  await expect(waste).toContainText('Beef');
  await expect(waste.getByLabel('Available stock preview')).toContainText('Current2.1 kg');
  await expect(waste.getByRole('button', { name: 'Post waste' })).toBeDisabled();
});

test('I3 adjust and waste reject fractional micros instead of rounding a stock movement', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { commands } = await mockInventory(page);
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();

  await page.getByRole('button', { name: 'Adjust stock' }).click();
  const adjustment = page.getByLabel('Quantity change');
  await page.getByLabel('Adjustment reason').fill('Count correction');
  await adjustment.fill('0.0000005');
  await expect(page.getByRole('button', { name: 'Post adjustment' })).toBeDisabled();
  await adjustment.fill('-0.0000005');
  await expect(page.getByRole('button', { name: 'Post adjustment' })).toBeDisabled();
  await adjustment.fill('-0.000001');
  await expect(page.getByRole('button', { name: 'Post adjustment' })).toBeEnabled();
  await page.getByRole('button', { name: 'Post adjustment' }).click();
  await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({
    type: 'adjust',
    quantityDeltaMicros: -1,
    inventoryItemId: itemId,
    reason: 'Count correction',
  });

  await page.getByRole('button', { name: 'Record waste' }).click();
  const waste = page.getByLabel('Waste quantity');
  await page.getByLabel('Waste reason').fill('Spoilage');
  await waste.fill('0.0000005');
  await expect(page.getByRole('button', { name: 'Post waste' })).toBeDisabled();
  await waste.fill('0.0000001');
  await expect(page.getByRole('button', { name: 'Post waste' })).toBeDisabled();
  await waste.fill('0.000001');
  await expect(page.getByRole('button', { name: 'Post waste' })).toBeEnabled();
  await page.getByRole('button', { name: 'Post waste' }).click();
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[1]).toMatchObject({
    type: 'waste',
    quantityMicros: 1,
    inventoryItemId: itemId,
    reason: 'Spoilage',
  });
});

test('I3 mobile adjustment pending approval does not post stock or change shown balance', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { commands } = await mockInventory(page, { pendingAdjustment: true });
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await page.getByRole('button', { name: 'Adjust stock' }).click();

  await expect(page.getByRole('dialog', { name: 'Adjust stock' })).toBeVisible();
  await page.screenshot({ path: 'test-results/inventory-i3-adjust-mobile-390.png' });
  await page.getByLabel('Quantity change').fill('0.25');
  await page.getByLabel('Adjustment reason').fill('Count correction');
  await page.getByRole('button', { name: 'Post adjustment' }).click();

  await expect(
    page.getByText(/Server workflow update required. No stock adjustment was posted/),
  ).toBeVisible();
  await expect(
    page.getByRole('complementary', { name: 'Inventory item detail' }).getByText('3.2 kg'),
  ).toBeVisible();
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    type: 'adjust',
    quantityDeltaMicros: 250_000,
    reason: 'Count correction',
  });
});

test('I3 rejected adjustment retains command ID for exact retry but changes it for new intent', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { commands } = await mockInventory(page, {
    failCommandType: 'adjust',
    failureCode: 'inventory_conflict',
  });
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await page.getByRole('button', { name: 'Adjust stock' }).click();
  await page.getByLabel('Quantity change').fill('0.5');
  await page.getByLabel('Adjustment reason').fill('Count correction');
  const submit = page.getByRole('button', { name: 'Post adjustment' });
  await submit.click();
  await expect.poll(() => commands.length).toBe(1);
  await submit.click();
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[0]?.commandId).toBe(commands[1]?.commandId);
  await page.getByLabel('Adjustment reason').fill('New reason');
  await submit.click();
  await expect.poll(() => commands.length).toBe(3);
  expect(commands[2]?.commandId).not.toBe(commands[1]?.commandId);
  await expect(
    page.getByRole('complementary', { name: 'Inventory item detail' }).getByText('3.2 kg'),
  ).toBeVisible();
});

test('I3 390px adjustment and waste dialogs keep labeled inputs and action footers accessible', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockInventory(page);
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();

  for (const [openLabel, title, selectLabel, submitLabel, filename] of [
    ['Adjust stock', 'Adjust stock', 'Adjustment reason', 'Post adjustment', 'adjust'],
    ['Record waste', 'Record waste', 'Waste reason', 'Post waste', 'waste'],
  ] as const) {
    await page.getByRole('button', { name: openLabel }).click();
    const dialog = page.getByRole('dialog', { name: title });
    await expect(dialog).toBeVisible();
    const reasonInput = dialog.getByLabel(selectLabel);
    const reasonText = reasonInput.locator('..').locator('span').first();
    await expect(reasonText).toContainText(selectLabel);
    const labelBox = await reasonText.boundingBox();
    const inputBox = await reasonInput.boundingBox();
    expect(labelBox).not.toBeNull();
    expect(inputBox).not.toBeNull();
    expect(inputBox!.y).toBeGreaterThanOrEqual(labelBox!.y + labelBox!.height + 4);

    const footer = dialog.locator('.admin-dialog__footer');
    await expect(footer.getByRole('button', { name: submitLabel })).toBeVisible();
    await expect(footer.getByRole('button', { name: 'Cancel' })).toBeVisible();
    const dialogBox = await dialog.boundingBox();
    const footerBox = await footer.boundingBox();
    expect(dialogBox).not.toBeNull();
    expect(footerBox).not.toBeNull();
    expect(footerBox!.y + footerBox!.height).toBeLessThanOrEqual(
      dialogBox!.y + dialogBox!.height + 1,
    );
    await page.screenshot({
      path: 'test-results/inventory-i3-' + filename + '-sheet-mobile-390.png',
    });
    await footer.getByRole('button', { name: 'Cancel' }).click();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('inventory stocktake shows business quantities and preserves count authority', async ({
  page,
}) => {
  const fixture = await mockInventory(page);
  await page.goto('/inventory');
  await page.getByRole('button', { name: 'Stock count' }).click();
  await page.getByRole('button', { name: 'Start count' }).click();

  await expect(page.getByText('Expected stock')).toBeVisible();
  await expect(page.getByText('Captured when this count started')).toBeVisible();
  await expect(page.getByText('0 / 1 counted')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Post stock count' })).toBeDisabled();

  await page.getByLabel('Count unit for Beef').selectOption('g');
  await page.getByLabel('Actual count for Beef').fill('3000');
  await expect(page.getByText('1 / 1 counted')).toBeVisible();
  await page.getByLabel('Count unit for Beef').selectOption('kg');
  await expect(page.getByLabel('Actual count for Beef')).toHaveValue('3');
  await expect(page.getByText('-0.2 kg')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Post stock count' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save draft' })).toHaveCount(0);
  await expect.poll(() => fixture.commands.length).toBe(2);
  await expect(page.getByRole('button', { name: 'Post stock count' })).toBeEnabled();
  await page.screenshot({ path: 'test-results/inventory-stocktake-confirm.png' });
  await page.getByRole('button', { name: 'Post stock count' }).click();

  await expect.poll(() => fixture.commands.length).toBe(3);
  expect(fixture.commands[0]).toMatchObject({
    type: 'stocktake.begin',
    shopId,
    inventoryItemIds: [itemId],
  });
  expect(fixture.commands[1]).toMatchObject({
    type: 'stocktake.save',
    shopId,
    stocktakeId: '99999999-9999-4999-8999-999999999999',
    expectedRevision: 0,
    lines: [{ inventoryItemId: itemId, actualCountMicros: 3_000_000 }],
  });
  expect(fixture.commands[2]).toMatchObject({
    type: 'stocktake.post',
    shopId,
    stocktakeId: '99999999-9999-4999-8999-999999999999',
    lines: [{ inventoryItemId: itemId, actualCountMicros: 3_000_000 }],
  });
});

test('single-shop inventory has no transfer or manual master management controls even for owner', async ({
  page,
}) => {
  const fixture = await mockInventory(page);
  await page.goto('/inventory');
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Transfer stock' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Manage recipe master bindings' })).toHaveCount(0);
  expect(fixture.commands).toHaveLength(0);
});

test('I2 existing inactive definition preserves history without archive or restore affordances', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { commands } = await mockInventory(page, {
    itemActive: false,
    includePurchaseConversion: true,
  });
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await expect(page.getByRole('complementary', { name: 'Inventory item detail' })).toContainText(
    'Unavailable',
  );
  await page.getByText('More actions', { exact: true }).click();
  await page.getByRole('button', { name: 'Edit item' }).click();
  await expect(
    page
      .getByRole('region', { name: 'Edit inventory item' })
      .getByRole('button', { name: /archive|restore/i }),
  ).toHaveCount(0);
  expect(commands).toHaveLength(0);
});

test('manager cannot discover retired manual master binding or transfer controls', async ({
  page,
}) => {
  const fixture = await mockInventory(page);
  await page.route('**/api/admin/session', async (route) =>
    route.fulfill({
      status: 200,
      json: { ...ownerSession, principal: { ...ownerSession.principal, role: 'MANAGER' } },
    }),
  );
  await page.goto('/inventory');
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Manage recipe master bindings' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Transfer stock' })).toHaveCount(0);
  expect(fixture.commands).toHaveLength(0);
});

test('I2 stale item detail link cannot expose a foreign inventory record or edit actions', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockInventory(page);
  await page.goto('/inventory/ffffffff-ffff-4fff-8fff-ffffffffffff');
  const detail = page.getByRole('complementary', { name: 'Inventory item detail' });
  await expect(detail).toContainText('Inventory item unavailable');
  await expect(detail.getByRole('button', { name: 'Edit item' })).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Adjust stock' })).toHaveCount(0);
});

for (const viewport of premiumVisualViewports(ADMIN_CORE_VIEWPORTS)) {
  test(`inventory master-detail remains usable at ${viewport.name} width`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockInventory(page);
    await page.goto('/inventory');
    await expect(page.locator('.shop-switcher select')).toHaveCount(0);

    const list = page.getByRole('region', { name: 'Inventory items' });
    await list.getByRole('button', { name: /Beef/ }).click();
    await expect(page.getByRole('complementary', { name: 'Inventory item detail' })).toBeVisible();

    if (
      (await page.locator('.admin-inventory-master-detail').getAttribute('data-panel-mode')) ===
      'compact'
    ) {
      await expect(list).toBeHidden();
      await expect(page.getByRole('link', { name: /back to inventory/i })).toBeVisible();
    } else {
      await expect(list).toBeVisible();
    }

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await capturePremiumScreenshot(page, 'inventory');
  });
}

test('inventory phone has two visible primary actions, no overflowing disclosure', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockInventory(page);
  await page.goto('/inventory');
  await expect(page.getByRole('button', { name: 'Add item', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stock count', exact: true })).toBeVisible();
  await expect(page.getByText('More actions', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

if (process.env['P04_P07_TARGETED_CAPTURE'] === '1') {
  for (const width of [390, 1440] as const) {
    for (const theme of ['light', 'dark'] as const) {
      for (const entry of ['cold', 'warm'] as const) {
        test(`targeted P04 inventory ${theme} ${entry} ${width}px`, async ({ page }) => {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          await mockInventory(page);
          await verifyTargetedVisualLayout(page, {
            route: '/inventory',
            heading: 'Inventory',
            theme,
            entry,
          });
          await captureTargetedAcceptance(page, 'p04', 'inventory', theme, entry);
        });
      }
    }
  }
}

for (const width of [360, 1100] as const) {
  test(`inventory preserves approved single-pane navigation and no overflow at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 360 ? 800 : 940 });
    await mockInventory(page);
    await page.goto('/inventory');
    await expect(page.getByRole('heading', { name: 'Inventory' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Stock count' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export CSV' })).toHaveCount(0);

    const list = page.getByRole('region', { name: 'Inventory items' });
    await expect(list).toBeVisible();
    await list.getByRole('button', { name: /Beef/ }).click();
    await expect(list).toBeHidden();
    const inspector = page.getByRole('complementary', { name: 'Inventory item detail' });
    await expect(inspector).toBeVisible();
    await expect(inspector.getByRole('link', { name: /back to inventory items/i })).toBeVisible();
    await expect(
      inspector.getByRole('tablist', { name: 'Inventory item information' }).getByRole('tab'),
    ).toHaveCount(3);
    await expect(inspector.getByRole('tab', { name: 'Stock & movements' })).toHaveCount(0);
    await expect(inspector.getByRole('tab', { name: 'Purchase history' })).toBeVisible();
    await expect(inspector.getByText('Low-stock threshold', { exact: true })).toBeVisible();
    await expect(inspector.getByRole('tab', { name: 'Settings', exact: true })).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await inspector.getByRole('link', { name: /back to inventory items/i }).click();
    await expect(list).toBeVisible();
  });
}

test('single-restaurant inventory shows three actionable metrics and opens the inspector only from selection', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 940 });
  await mockInventory(page);
  await page.goto('/inventory');
  const metrics = page.getByLabel('Inventory summary');
  await expect(metrics.getByRole('button', { name: 'All items' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(metrics.getByRole('button')).toHaveCount(3);
  await expect(page.getByRole('complementary', { name: 'Inventory item detail' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Add item', exact: true })).toBeVisible();
  await expect(page.getByText('More actions', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Export CSV' })).toHaveCount(0);
  await metrics.getByRole('button', { name: 'Out of stock' }).click();
  await expect(metrics.getByRole('button', { name: 'Out of stock' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await metrics.getByRole('button', { name: 'All items' }).click();
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await expect(page.getByRole('separator', { name: 'Resize inventory item detail' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Settings', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Beef', exact: true })).toBeVisible();
});

test('stock count autosave failure retains the value and retries before stock is posted', async ({
  page,
}) => {
  const fixture = await mockInventory(page);
  let failed = false;
  await page.route('**/api/admin/inventory**', async (route) => {
    if (
      route.request().method() === 'POST' &&
      route.request().postDataJSON().type === 'stocktake.save' &&
      !failed
    ) {
      failed = true;
      await route.fulfill({ status: 502, json: { error: 'admin_backend_unavailable' } });
    } else await route.fallback();
  });
  await page.goto('/inventory');
  await page.getByRole('button', { name: 'Stock count', exact: true }).click();
  await page.getByRole('button', { name: 'Start count' }).click();
  await page.getByLabel('Actual count for Beef').fill('2.75');
  await expect(page.getByText('Count could not be saved.', { exact: false })).toBeVisible();
  await expect(page.getByLabel('Actual count for Beef')).toHaveValue('2.75');
  await expect(page.getByRole('button', { name: 'Post stock count' })).toBeDisabled();
  await page.getByRole('button', { name: 'Retry saving' }).click();
  await expect(page.getByRole('button', { name: 'Post stock count' })).toBeEnabled();
  expect(fixture.commands.map((c) => c.type)).toEqual(['stocktake.begin', 'stocktake.save']);
  await page.getByRole('button', { name: 'Post stock count' }).click();
  await expect
    .poll(() => fixture.commands.map((c) => c.type))
    .toEqual(['stocktake.begin', 'stocktake.save', 'stocktake.post']);
});

test('inventory lazy directory and draggable inspector retain multiple selected items', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 940 });
  await mockInventory(page, { includeAlphabeticalFirst: true });
  const reads: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'GET' && req.url().includes('/api/admin/inventory'))
      reads.push(new URL(req.url()).searchParams.get('view') ?? 'history');
  });
  await page.goto('/inventory');
  const list = page.getByRole('region', { name: 'Inventory items' });
  await expect(list.getByRole('button', { name: /Apple/ })).toBeVisible();
  expect(reads).toEqual(['directory']);
  await list.getByRole('button', { name: /Apple/ }).click();
  await list.getByRole('button', { name: /Beef/ }).click();
  const tabs = page.getByRole('tablist', { name: 'Open inventory items tabs' });
  await expect(tabs.getByRole('tab')).toHaveCount(2);
  await tabs.getByRole('tab', { name: 'Apple' }).click();
  const panel = page.getByRole('complementary', { name: 'Inventory item detail' });
  await expect(panel.getByRole('heading', { name: 'Apple', exact: true })).toBeVisible();
  const splitter = page.getByRole('separator', { name: 'Resize inventory item detail' });
  const before = (await panel.boundingBox())!.width;
  await splitter.focus();
  await splitter.press('ArrowLeft');
  await expect.poll(async () => (await panel.boundingBox())!.width).toBeGreaterThan(before);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement)?.blur();
    window.scrollTo(0, 0);
  });
  await page.screenshot({ path: 'test-results/inventory-i1-panel-desktop-1600.png' });
  const resized = (await panel.boundingBox())!.width;
  await panel.getByRole('button', { name: 'Collapse inventory item detail' }).click();
  await expect(tabs.getByRole('tab')).toHaveCount(2);
  await expect(panel.getByRole('heading', { name: 'Apple', exact: true })).toBeHidden();
  await expect.poll(async () => (await panel.boundingBox())!.width).toBeLessThan(80);
  await page.screenshot({ path: 'test-results/inventory-i1-panel-collapsed-1600.png' });
  await panel.getByRole('button', { name: 'Reopen inventory item detail' }).click();
  await expect.poll(async () => (await panel.boundingBox())!.width).toBe(resized);
  await expect(panel.getByRole('heading', { name: 'Apple', exact: true })).toBeVisible();
  await tabs.getByRole('button', { name: 'Close Apple tab' }).click();
  await expect(panel.getByRole('heading', { name: 'Beef', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Close inventory item detail' }).click();
  await expect(panel).toBeHidden();
  expect(reads).not.toContain('reorder');
  expect(reads).not.toContain('variance');
});

test('dirty physical count cannot be lost by accidentally navigating through the sidebar', async ({
  page,
}) => {
  await mockInventory(page);
  await page.goto('/inventory');
  await page.getByRole('button', { name: 'Stock count', exact: true }).click();
  await page.getByRole('button', { name: 'Start count' }).click();
  await page.getByLabel('Actual count for Beef').fill('0.0000005');
  await expect(page.getByText('A count must be nonnegative', { exact: false })).toBeVisible();
  let prompted = false;
  page.once('dialog', async (dialog) => {
    prompted = true;
    await dialog.dismiss();
  });
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(page.getByLabel('Actual count for Beef')).toHaveValue('0.0000005', {
    timeout: 3000,
  });
  expect(prompted).toBe(true);
});

test('stock alert deep links select the matching inventory filter', async ({ page }) => {
  await mockInventory(page);
  await page.goto('/inventory?stock=low');
  await expect(page.getByRole('button', { name: /Low stock/ }).first()).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.goto('/inventory?stock=out');
  await expect(page.getByRole('button', { name: /Out of stock/ }).first()).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('stock limit is editable in the original item and visible in the add form', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await mockInventory(page);
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await page.getByText('More actions', { exact: true }).click();
  await page.getByRole('button', { name: 'Edit item' }).click();
  const edit = page.getByRole('region', { name: 'Edit inventory item' });
  await expect(edit.getByLabel(/Low-stock limit \(kg\)/)).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath('stock-threshold-edit.png'),
    animations: 'disabled',
  });
  await edit.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  const add = page.getByRole('region', { name: 'Add inventory item' });
  await add.getByLabel('Item name').fill('Garlic Sauce');
  await add.getByLabel('Inventory unit', { exact: true }).selectOption('g');
  await add.getByLabel(/Low-stock limit \(g\)/).fill('500');
  await page.screenshot({
    path: testInfo.outputPath('stock-threshold-add.png'),
    animations: 'disabled',
  });
});

test('unit selector applies grams to KG low-stock thresholds without rewriting the base', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  const { commands } = await mockInventory(page);
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await page.getByText('More actions', { exact: true }).click();
  await page.getByRole('button', { name: 'Edit item' }).click();
  const editor = page.getByRole('region', { name: 'Edit inventory item' });
  await expect(page.getByRole('region', { name: 'Inventory items' })).toBeVisible();
  await editor.getByLabel('Threshold unit').selectOption('g');
  await editor.getByLabel(/Low-stock limit/).fill('500');
  await editor.getByRole('button', { name: 'Save item' }).click();
  await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({
    type: 'item.update',
    payload: { unitLabel: 'kg', lowStockThresholdMicros: 500000 },
  });
  await expect(editor.getByRole('button', { name: 'Add packaging' })).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath('inventory-simple-unit-editor.png'),
    animations: 'disabled',
  });
  expect(commands).toHaveLength(1);
});

test('dirty item editor stays safe when collapsed or navigating away, and closing a new tab restores the last record', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await mockInventory(page);
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Add inventory item' });
  await editor.getByLabel('Item name').fill('Unsaved sauce');
  const panel = page.getByRole('complementary', { name: 'Inventory item detail' });
  await panel.getByRole('button', { name: 'Collapse inventory item detail' }).click();
  await panel.getByRole('button', { name: 'Reopen inventory item detail' }).click();
  await expect(editor.getByLabel('Item name')).toHaveValue('Unsaved sauce');
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('Discard unsaved inventory changes');
    await dialog.dismiss();
  });
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(editor.getByLabel('Item name')).toHaveValue('Unsaved sauce');
  page.once('dialog', async (dialog) => {
    await dialog.accept();
  });
  await editor.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(panel.getByRole('heading', { name: 'Beef', exact: true })).toBeVisible();
});

test('owner cannot adjust or waste more than available stock, including converted quantities', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await mockInventory(page);
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await page.getByRole('button', { name: 'Adjust stock' }).click();
  const adjust = page.getByRole('dialog', { name: 'Adjust stock' });
  await expect(adjust.getByText('Allow stock to go below zero')).toHaveCount(0);
  await adjust.getByLabel('Quantity unit').selectOption('g');
  await adjust.getByLabel('Quantity change').fill('-2101');
  await adjust.getByLabel('Adjustment reason').fill('Count correction');
  await expect(adjust.getByRole('alert')).toContainText('Not enough available stock');
  await expect(adjust.getByRole('button', { name: 'Post adjustment' })).toBeDisabled();
  await page.screenshot({
    path: testInfo.outputPath('adjust-no-negative-mobile.png'),
    animations: 'disabled',
  });
  await adjust.getByLabel('Quantity unit').selectOption('kg');
  await adjust.getByLabel('Quantity change').fill('9007199254.740991');
  await expect(adjust.getByRole('alert')).toContainText(
    'Resulting stock exceeds the supported exact quantity range',
  );
  await expect(adjust.getByRole('button', { name: 'Post adjustment' })).toBeDisabled();
  await adjust.getByLabel('Quantity unit').selectOption('g');
  await adjust.getByLabel('Quantity change').fill('-2100');
  await expect(adjust.locator('[aria-label="Available stock preview"]')).toContainText(
    'Result0 kg',
  );
  await expect(adjust.getByRole('button', { name: 'Post adjustment' })).toBeEnabled();
  await adjust.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Record waste' }).click();
  const waste = page.getByRole('dialog', { name: 'Record waste' });
  await expect(waste.getByText('Allow stock to go below zero')).toHaveCount(0);
  await waste.getByLabel('Quantity unit').selectOption('g');
  await waste.getByLabel('Waste quantity').fill('2101');
  await waste.getByLabel('Waste reason').fill('Spoilage');
  await expect(waste.getByText('Stock removed: 2.101 kg')).toBeVisible();
  await expect(waste.getByRole('alert')).toContainText('Not enough available stock');
  await expect(waste.getByRole('button', { name: 'Post waste' })).toBeDisabled();
  await page.screenshot({
    path: testInfo.outputPath('waste-no-negative-mobile.png'),
    animations: 'disabled',
  });
  expect(fixture.commands).toHaveLength(0);
  await waste.getByLabel('Waste quantity').fill('2100');
  await expect(waste.locator('[aria-label="Available stock preview"]')).toContainText('Result0 kg');
  await expect(waste.getByRole('button', { name: 'Post waste' })).toBeEnabled();
  await waste.getByRole('button', { name: 'Post waste' }).click();
  await expect.poll(() => fixture.commands.length).toBe(1);
  expect(fixture.commands[0]).toMatchObject({
    type: 'waste',
    quantityMicros: 2100000,
    emergencyNegativeOverride: false,
  });
});

test('inventory item purchase history uses the same canonical filtered purchase endpoint', async ({
  page,
}, info) => {
  await mockInventory(page);
  const seen: string[] = [];
  await page.route('**/api/admin/purchasing?**', async (r) => {
    const params = new URL(r.request().url()).searchParams;
    expect(params.get('view')).toBe('direct');
    expect(params.get('inventoryItemId')).toBe(itemId);
    seen.push(params.get('inventoryItemId')!);
    const record = (id: string, date: string, cost: number) => ({
      id,
      shopId,
      supplierId: null,
      supplierName: 'Prime Foods',
      actorId: 'staff',
      actorName: 'Ahmed Owner',
      actorKind: 'ADMIN',
      createdAt: date,
      reference: 'PUR-' + id,
      note: null,
      status: 'RECORDED',
      totalMinor: cost,
      paidMinor: cost,
      outstandingMinor: 0,
      cancelledAt: null,
      cancelledByName: null,
      cancelReason: null,
      payments: [],
      lines: [
        {
          id: id + '-line',
          inventoryItemId: itemId,
          itemName: 'Beef',
          unitLabel: 'kg',
          purchaseUnitLabel: 'kg',
          baseMicrosPerPurchaseUnit: 1000000,
          quantityMicros: 1000000,
          baseQuantityMicros: 1000000,
          unitCostMinor: cost,
          baseUnitCostMinor: cost,
          totalMinor: cost,
        },
      ],
    });
    await r.fulfill({
      json: {
        shopId,
        suppliers: [],
        inventoryItems: [],
        purchases: [
          record('recent', '2026-12-26T10:00:00Z', 33000),
          record('prior', '2026-12-25T10:00:00Z', 30000),
        ],
        nextOffset: null,
        truncated: false,
      },
    });
  });
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  expect(seen).toHaveLength(0);
  await page.getByRole('tab', { name: 'Purchase history' }).click();
  const history = page.getByRole('region', { name: 'Purchase history' });
  await expect(history.getByText('+10%', { exact: true })).toBeVisible();
  await expect(history.getByText('Prime Foods · Ahmed Owner').first()).toBeVisible();
  expect(seen).toEqual([itemId]);
  await page.screenshot({ path: info.outputPath('inventory-item-purchase-history.png') });
});

test('owner can cancel a deletion then confirm removal of an empty inventory item', async ({
  page,
}) => {
  const { commands } = await mockInventory(page, { emptyStock: true });
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  const panel = page.getByRole('complementary', { name: 'Inventory item detail' });
  await panel.getByText('More actions', { exact: true }).click();
  await panel.getByRole('button', { name: 'Delete item' }).click();
  await page
    .getByRole('dialog', { name: 'Delete Beef?' })
    .getByRole('button', { name: 'Cancel' })
    .click();
  expect(commands).toHaveLength(0);
  await panel.getByText('More actions', { exact: true }).click();
  await panel.getByRole('button', { name: 'Delete item' }).click();
  await page
    .getByRole('dialog', { name: 'Delete Beef?' })
    .getByRole('button', { name: 'Delete item' })
    .click();
  await expect(
    page.getByRole('region', { name: 'Inventory items' }).getByRole('button', { name: /Beef/ }),
  ).toHaveCount(0);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    type: 'item.delete',
    entityId: itemId,
    expectedVersion: 1,
    payload: {},
  });
});
test('Inventory delete is owner-only and refuses stock-bearing items', async ({ page }) => {
  const f = await mockInventory(page);
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await page.getByText('More actions', { exact: true }).click();
  await page.getByRole('button', { name: 'Delete item' }).click();
  await page
    .getByRole('dialog', { name: 'Delete Beef?' })
    .getByRole('button', { name: 'Delete item' })
    .click();
  await expect(page.getByRole('alert')).toContainText('Bring both balances to zero');
  expect(f.commands).toHaveLength(1);
  await expect(
    page.getByRole('region', { name: 'Inventory items' }).getByRole('button', { name: /Beef/ }),
  ).toBeVisible();
});
test('admin with purchasing permission cannot access Inventory delete', async ({ page }) => {
  await mockInventory(page, { role: 'ADMIN', emptyStock: true });
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await page.getByText('More actions', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit item' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete item' })).toHaveCount(0);
});

for (const width of [390, 1440]) {
  test(`create opening stock with exact quantity and known cost at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    const { commands } = await mockInventory(page);
    await page.goto('/inventory');
    await page.getByRole('button', { name: 'Add item', exact: true }).click();
    const editor = page.getByRole('region', { name: 'Add inventory item' });
    await editor.getByLabel('Item name').fill('Opening beef');
    await editor.getByLabel('Inventory unit', { exact: true }).selectOption('kg');
    await expect(editor.getByLabel(/Opening quantity/)).toHaveValue('');
    await expect(editor.getByLabel(/Opening unit cost/)).toHaveValue('');
    await editor.getByLabel('Opening stock unit', { exact: true }).selectOption('g');
    await editor.getByLabel(/Opening quantity/).fill('1250');
    await editor.getByLabel(/Opening unit cost/).fill('120.50');
    await expect(
      editor.getByText('Opening stock is not a purchase and does not create a cash expense.'),
    ).toBeVisible();
    await page.screenshot({
      path: info.outputPath(`opening-stock-create-${width}.png`),
      animations: 'disabled',
      fullPage: true,
    });
    await expect(editor.getByRole('button', { name: 'Create inventory item' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await editor.getByRole('button', { name: 'Create inventory item' }).click();
    await expect.poll(() => commands.length).toBe(1);
    expect(commands[0]).toMatchObject({
      type: 'item.create',
      payload: { openingQuantityMicros: 1_250_000, openingUnitCostMinor: 12050 },
    });
  });
  test(`existing eligible opening stock records once on the same item at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    const { commands } = await mockInventory(page, {
      emptyStock: true,
      openingStockEligible: true,
    });
    await page.goto('/inventory');
    await page.getByRole('button', { name: /Beef/ }).click();
    await page.getByRole('button', { name: 'Opening stock', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Opening stock' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel(/Opening quantity/)).toHaveValue('');
    await expect(dialog.getByLabel(/Opening unit cost/)).toHaveValue('');
    await dialog.getByRole('button', { name: 'Record opening stock' }).click();
    await expect(dialog.getByRole('alert')).toContainText('positive opening quantity');
    expect(commands).toHaveLength(0);
    await dialog.getByLabel('Opening stock unit').selectOption('g');
    await dialog.getByLabel(/Opening quantity/).fill('2500');
    await dialog.getByLabel(/Opening unit cost/).fill('0');
    await page.screenshot({
      path: info.outputPath(`opening-stock-existing-${width}.png`),
      animations: 'disabled',
    });
    await dialog.getByRole('button', { name: 'Record opening stock' }).click();
    await expect.poll(() => commands.length).toBe(1);
    expect(commands[0]).toMatchObject({
      type: 'item.opening-stock',
      entityId: itemId,
      expectedVersion: 1,
      payload: { openingQuantityMicros: 2_500_000, openingUnitCostMinor: 0 },
    });
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Opening stock', exact: true })).toHaveCount(0);
    const detail = page.getByRole('complementary', { name: 'Inventory item detail' });
    await expect(detail.getByText('2.5 kg', { exact: true }).first()).toBeVisible();
    await expect(detail.getByText(/EGP\s*0(?:\.00)?/)).toBeVisible();
    await page.screenshot({
      path: info.outputPath(`opening-stock-recorded-${width}.png`),
      animations: 'disabled',
    });
  });
}

for (const role of ['OWNER', 'ADMIN'] as const) {
  test(`opening stock eligibility and optional omission follow ${role} authority`, async ({
    page,
  }) => {
    const { commands } = await mockInventory(page, {
      role,
      emptyStock: true,
      openingStockEligible: role === 'ADMIN',
    });
    await page.goto('/inventory');
    await page.getByRole('button', { name: /Beef/ }).click();
    await expect(page.getByRole('button', { name: 'Opening stock', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Add item', exact: true }).click();
    const editor = page.getByRole('region', { name: 'Add inventory item' });
    await editor.getByLabel('Item name').fill('Opening omitted');
    await editor.getByLabel('Inventory unit', { exact: true }).selectOption('kg');
    await expect(editor.getByLabel(/Opening quantity/)).toHaveCount(role === 'OWNER' ? 1 : 0);
    await editor.getByRole('button', { name: 'Create inventory item' }).click();
    await expect.poll(() => commands.length).toBe(1);
    expect(commands[0]?.payload).not.toHaveProperty('openingQuantityMicros');
    expect(commands[0]?.payload).not.toHaveProperty('openingUnitCostMinor');
  });
}

test('opening stock handles exact bundles, blank unknown cost and zero cost distinctly', async ({
  page,
}) => {
  const { commands } = await mockInventory(page);
  await page.goto('/inventory');
  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Add inventory item' });
  await editor.getByLabel('Item name').fill('Opening eggs');
  await editor.getByLabel('Inventory unit', { exact: true }).selectOption('dozen');
  await editor.getByLabel(/Opening quantity/).fill('2');
  await expect(editor.getByLabel(/Opening unit cost/)).toHaveValue('');
  await editor.getByRole('button', { name: 'Create inventory item' }).click();
  await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({
    type: 'item.create',
    payload: { unitLabel: 'piece', openingQuantityMicros: 24_000_000, openingUnitCostMinor: null },
  });
  await editor.getByLabel(/Opening unit cost/).fill('0');
  await editor.getByRole('button', { name: 'Create inventory item' }).click();
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[1]).toMatchObject({
    type: 'item.create',
    payload: { openingQuantityMicros: 24_000_000, openingUnitCostMinor: 0 },
  });
});

test('opening stock rejects negative or fractional micros and sub-minor costs, or known cost with zero quantity', async ({
  page,
}) => {
  const { commands } = await mockInventory(page);
  await page.goto('/inventory');
  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Add inventory item' });
  await editor.getByLabel('Item name').fill('Opening chicken');
  await editor.getByLabel('Inventory unit', { exact: true }).selectOption('kg');
  const qty = editor.getByLabel(/Opening quantity/);
  const cost = editor.getByLabel(/Opening unit cost/);
  const save = editor.getByRole('button', { name: 'Create inventory item' });
  await qty.fill('-1');
  await save.click();
  await expect(editor.getByRole('alert')).toContainText('opening quantity');
  await qty.fill('0.0000001');
  await save.click();
  await expect(editor.getByRole('alert')).toContainText('opening quantity');
  await qty.fill('0');
  await cost.fill('1');
  await save.click();
  await expect(editor.getByRole('alert')).toContainText('positive opening quantity');
  await qty.fill('1');
  await cost.fill('0.001');
  await save.click();
  await expect(editor.getByRole('alert')).toContainText('unit cost');
  expect(commands).toHaveLength(0);
  await cost.fill('');
  await qty.fill('0');
  await save.click();
  await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({
    type: 'item.create',
    payload: { openingQuantityMicros: 0, openingUnitCostMinor: null },
  });
});

// Focused design evidence: synthetic data, native viewport screenshot (not full-page stitching).
test('visual redesign audit 390x844', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockInventory(page);
  await page.goto('/inventory');
  const row = page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ });
  await expect(row).toBeVisible();
  await captureAdminSequence(page, info, 'inventory');
  await row.click();
  await expect(page.getByRole('button', { name: 'Adjust stock' })).toBeVisible();
  await captureAdminSequence(page, info, 'inventory-detail');
  await page.getByRole('button', { name: 'Adjust stock' }).click();
  const dialog = page.getByRole('dialog', { name: 'Adjust stock' });
  await dialog.getByLabel('Quantity change').fill('-0.5');
  await dialog.getByLabel('Adjustment reason').fill('Count correction');
  await captureAdminSequence(page, info, 'inventory-adjust');
});

test('refinement inventory overview leads with available stock and relegates management actions', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const f = await mockInventory(page, { includeMovementHistory: true });
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  const detail = page.getByRole('complementary', { name: 'Inventory item detail' });
  await expect(detail.getByRole('heading', { name: 'Beef' })).toBeVisible();
  await captureAdminSequence(page, info, 'inventory-detail-order');
  const available = detail.getByRole('definition').filter({ hasText: /^2\.1 kg$/ });
  const onHand = detail.getByRole('definition').filter({ hasText: /^3\.2 kg$/ });
  const threshold = detail.getByText('Low-stock threshold', { exact: true });
  const adjust = detail.getByRole('button', { name: 'Adjust stock', exact: true });
  const waste = detail.getByRole('button', { name: 'Record waste', exact: true });
  expect((await available.boundingBox())!.y).toBeLessThan((await onHand.boundingBox())!.y);
  expect((await threshold.boundingBox())!.y).toBeLessThan((await adjust.boundingBox())!.y);
  expect((await adjust.boundingBox())!.width).toBeGreaterThan(280);
  expect((await waste.boundingBox())!.width).toBeGreaterThan(280);
  await expect(detail.getByText('In stock', { exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Delete item', exact: true })).toBeHidden();
  await detail.getByText('More actions', { exact: true }).click();
  await expect(detail.getByRole('button', { name: 'Edit item', exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Delete item', exact: true })).toBeVisible();
  expect(f.commands).toHaveLength(0);
});
test('refinement movement history reads only after deliberate item history selection', async ({
  page,
}, info) => {
  const f = await mockInventory(page, { includeMovementHistory: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  expect(f.movementReads).toHaveLength(0);
  await page.getByRole('tab', { name: 'Stock movements', exact: true }).click({ timeout: 1500 });
  await expect(page.getByText('Receipt', { exact: true })).toBeVisible();
  await expect(page.getByText('+3.2 kg', { exact: true })).toBeVisible();
  expect(f.movementReads).toEqual([itemId]);
  await captureAdminSequence(page, info, 'inventory-movements');
  expect(f.commands).toHaveLength(0);
});
test('refinement inventory filters are compact and search and sort share normal-phone row', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockInventory(page);
  await page.goto('/inventory');
  await expect(page.getByRole('button', { name: /All items/ })).toBeVisible();
  await captureAdminSequence(page, info, 'inventory-compact');
  const all = page.getByRole('button', { name: /All items/ });
  expect((await all.boundingBox())!.height).toBeLessThanOrEqual(48);
  const search = page.getByRole('searchbox', { name: 'Search inventory items' }),
    sort = page.getByRole('combobox', { name: 'Sort inventory' });
  expect(Math.abs((await search.boundingBox())!.y - (await sort.boundingBox())!.y)).toBeLessThan(3);
  await page.getByRole('button', { name: /Out of stock/ }).click();
  await expect(page.getByText('No matching items')).toBeVisible();
  await all.click();
  await expect(page.getByRole('button', { name: /Beef/ })).toBeVisible();
});
test('refinement stock quantity validation is linked to its exact input', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockInventory(page);
  await page.goto('/inventory');
  await page.getByRole('button', { name: /Beef/ }).click();
  await page.getByRole('button', { name: 'Adjust stock' }).click();
  const dialog = page.getByRole('dialog', { name: 'Adjust stock' });
  const input = dialog.getByLabel('Quantity change');
  await input.fill('-3');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveAccessibleDescription(/Not enough available stock/);
  await expect(dialog.getByRole('button', { name: 'Post adjustment' })).toBeDisabled();
});

if (process.env['TUX_REFINEMENT_MATRIX'] === '1') {
  const profiles = [
    ...[320, 360, 375, 390, 430, 768, 1024, 1280, 1440].map((width) => ({
      width,
      height: width <= 430 ? 844 : 900,
      theme: 'light' as const,
      large: false,
    })),
    { width: 390, height: 844, theme: 'dark' as const, large: false },
    { width: 1440, height: 900, theme: 'dark' as const, large: false },
    { width: 390, height: 844, theme: 'light' as const, large: true },
    { width: 844, height: 390, theme: 'light' as const, large: false },
  ];
  for (const profile of profiles)
    test(`refinement viewport matrix inventory ${profile.width}x${profile.height} ${profile.theme} ${profile.large ? 'large' : 'normal'}`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width: profile.width, height: profile.height });
      await page.emulateMedia({ colorScheme: profile.theme });
      await mockInventory(page, { manyItems: true, longIngredientName: profile.large });
      await page.goto('/inventory');
      const rows = page.locator('.admin-inventory-row');
      await expect(rows).toHaveCount(16);
      if (profile.large) await page.addStyleTag({ content: 'html {font-size:200% !important}' });
      await captureAdminSequence(page, info, 'inventory-list');
      const last = rows.last();
      await last.evaluate((el) => el.scrollIntoView({ block: 'end' }));
      const nav = page.locator('[data-admin-mobile-nav]');
      if (await nav.isVisible()) {
        const b = (await last.boundingBox())!,
          n = (await nav.boundingBox())!;
        expect(b.y + b.height).toBeLessThanOrEqual(n.y + 1);
      }
      await page
        .getByRole('region', { name: 'Inventory items' })
        .getByRole('button', { name: profile.large ? /شرائح اللحم/ : /Beef/ })
        .click();
      await expect(page.getByRole('button', { name: 'Adjust stock' })).toBeVisible();
      await captureAdminSequence(page, info, 'inventory-detail');
      await page.getByRole('button', { name: 'Adjust stock' }).click();
      const dialog = page.getByRole('dialog', { name: 'Adjust stock' });
      await dialog.getByLabel('Quantity change').fill('-0.5');
      await dialog.getByLabel('Adjustment reason').fill('Count correction');
      await captureAdminSequence(page, info, 'inventory-adjust');
    });
}

test('safe-area protects loaded Inventory list, Beef detail and adjustment sheet', async ({
  page,
}, info) => {
  const { emulateSafeArea, expectSafeSurface } = await import('./mobileSafeArea');
  await page.setViewportSize({ width: 390, height: 844 });
  const verify = await emulateSafeArea(page, 59);
  const fixture = await mockInventory(page, { manyItems: true });
  await page.goto('/inventory');
  await verify();
  const row = page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ });
  await expect(row).toBeVisible();
  const title = page.getByRole('heading', { name: 'Inventory', exact: true });
  expect((await title.boundingBox())!.y).toBeGreaterThanOrEqual(63);
  await expectSafeSurface(page, 59);
  await page.screenshot({
    path: info.outputPath('inventory-list-390-safe59.png'),
    animations: 'disabled',
  });
  await row.click();
  const back = page.getByRole('link', { name: /Back to inventory items/i });
  await expect(back).toBeVisible();
  expect((await back.boundingBox())!.y).toBeGreaterThanOrEqual(63);
  await page.screenshot({
    path: info.outputPath('inventory-detail-390-safe59.png'),
    animations: 'disabled',
  });
  await page.getByRole('button', { name: 'Adjust stock' }).click();
  const sheet = page.getByRole('dialog', { name: 'Adjust stock' });
  await expect(sheet).toBeVisible();
  expect((await sheet.boundingBox())!.y).toBeGreaterThanOrEqual(59);
  await page.screenshot({
    path: info.outputPath('inventory-adjust-390-safe59.png'),
    animations: 'disabled',
  });
  expect(fixture.commands).toHaveLength(0);
});

test('visual polish keeps ordinary inventory costs intact at 150% text size', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockInventory(page);
  await page.goto('/inventory');
  await page
    .getByRole('region', { name: 'Inventory items' })
    .getByRole('button', { name: /Beef/ })
    .click();
  await page.addStyleTag({ content: 'html { font-size: 150% !important; }' });
  const price = page.locator('.admin-inventory-definition-overview dd').last();
  await expect(price).toContainText('120.00');
  const lines = await price.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return new Set(Array.from(range.getClientRects(), (rect) => rect.y)).size;
  });
  expect(lines).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
