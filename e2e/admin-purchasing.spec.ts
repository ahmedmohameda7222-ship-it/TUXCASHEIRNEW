import {
  capturePremiumScreenshot,
  premiumVisualViewports,
  captureTargetedAcceptance,
  verifyTargetedVisualLayout,
} from './premiumVisualEvidence';
import { expect, test, type Page, type Route } from '@playwright/test';
import type { AdminSupplier, AdminPurchasingInventoryItem } from '@tux/admin-contracts';
import { ADMIN_CORE_VIEWPORTS } from './adminViewports';

const shopId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const supplierId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const inactiveSupplierId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc';
const itemId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const secondItemId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccd';
const poId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const lineId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const csrfToken = 'p'.repeat(64);

const session = {
  principal: {
    employeeId: '11111111-1111-4111-8111-111111111111',
    businessId: '22222222-2222-4222-8222-222222222222',
    role: 'OWNER',
    permissions: ['purchasing.view', 'purchasing.manage', 'purchasing.receive', 'inventory.view'],
    shopIds: [shopId],
    shopSummaries: [{ id: shopId, name: 'TUX Maadi', active: true, temporaryClosed: false }],
  },
  csrfToken,
};

type Command = Record<string, unknown>;

async function mockPurchasing(
  page: Page,
  options: {
    startWithoutSuppliers?: boolean;
    initialSuppliers?: readonly AdminSupplier[];
    failCommandType?: string;
    failureCode?: string;
    failureCodesByCommand?: Readonly<Record<string, string>>;
    supplierCreateResponseLossOnce?: boolean;
    noReference?: boolean;
    expectedCostMinor?: number;
    extraInventoryItems?: () => AdminPurchasingInventoryItem[];
  } = {},
) {
  const commands: Command[] = [];
  let suppliers: AdminSupplier[] = options.startWithoutSuppliers
    ? []
    : options.initialSuppliers
      ? [...options.initialSuppliers]
      : [
          {
            id: supplierId,
            businessId: session.principal.businessId,
            name: 'Prime Foods',
            version: 1,
            contactName: 'Sara',
            phone: '01000000000',
            email: 'orders@prime.test',
            active: true,
          },
        ];
  let status: 'DRAFT' | 'ORDERED' | 'PARTIALLY_RECEIVED' | 'RECEIVED' = 'DRAFT';
  let version = 1;
  const baseMicrosPerPurchaseUnit = 2_000_000;
  let receivedPurchaseUnitsMicros = 0;
  let returnedPurchaseUnitsMicros = 0;
  let supplierCreateResponseLosses = 0;

  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(session),
    });
  });

  await page.route('**/api/admin/purchasing**', async (route: Route) => {
    const request = route.request();
    if (request.method() === 'GET') {
      const requestedOrder = new URL(request.url()).searchParams.get('purchaseOrderId');
      if (requestedOrder) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            shopId,
            purchaseOrderId: requestedOrder,
            truncated: false,
            events: [],
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          shopId,
          suppliers,
          inventoryItems: [
            {
              id: itemId,
              name: 'Beef',
              unitLabel: 'kg',
              purchaseUnits: [{ label: 'case', baseMicrosPerPurchaseUnit }],
            },
            {
              id: secondItemId,
              name: 'Chicken',
              unitLabel: 'kg',
              purchaseUnits: [{ label: 'case', baseMicrosPerPurchaseUnit }],
            },
            ...(options.extraInventoryItems?.() ?? []),
          ],
          purchaseOrders: [
            {
              id: poId,
              shopId,
              supplierId,
              supplierName: 'Prime Foods',
              status,
              reference: options.noReference ? null : 'PO-100',
              expectedDeliveryDate: '2026-09-20',
              version,
              orderedAt: status === 'DRAFT' ? null : '2026-09-19T06:00:00.000Z',
              createdAt: '2026-09-19T05:00:00.000Z',
              updatedAt: '2026-09-19T06:00:00.000Z',
              lines: [
                {
                  id: lineId,
                  inventoryItemId: itemId,
                  itemName: 'Beef',
                  unitLabel: 'kg',
                  purchaseUnitLabel: 'case',
                  baseMicrosPerPurchaseUnit,
                  orderedPurchaseUnitsMicros: 5_000_000,
                  receivedPurchaseUnitsMicros,
                  returnedPurchaseUnitsMicros,
                  orderedBaseMicros: 10_000_000,
                  receivedBaseMicros:
                    (receivedPurchaseUnitsMicros * baseMicrosPerPurchaseUnit) / 1_000_000,
                  returnedBaseMicros:
                    (returnedPurchaseUnitsMicros * baseMicrosPerPurchaseUnit) / 1_000_000,
                  remainingBaseMicros:
                    10_000_000 -
                    (receivedPurchaseUnitsMicros * baseMicrosPerPurchaseUnit) / 1_000_000,
                  expectedPurchaseUnitCostMinor: options.expectedCostMinor ?? 24000,
                  expectedUnitCostMinor: 12000,
                },
              ],
            },
          ],
        }),
      });
      return;
    }

    expect(request.method()).toBe('POST');
    expect(request.headers()['x-tux-admin-csrf']).toBe(csrfToken);
    const command = request.postDataJSON() as Command;
    commands.push(command);

    const commandType = String(command.type);
    const commandFailure =
      options.failureCodesByCommand?.[commandType] ??
      (commandType === options.failCommandType
        ? (options.failureCode ?? 'purchasing_conflict')
        : null);
    if (commandFailure) {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: commandFailure }),
      });
      return;
    }

    if (command.type === 'supplier.create') {
      suppliers = [
        {
          id: supplierId,
          businessId: session.principal.businessId,
          name: String(command.name),
          contactName: null,
          phone: null,
          email: null,
          active: true,
        },
      ];
      if (options.supplierCreateResponseLossOnce && supplierCreateResponseLosses === 0) {
        supplierCreateResponseLosses += 1;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'temporary_supplier_response_loss' }),
        });
        return;
      }
    }
    if (
      command.type === 'supplier.update' ||
      command.type === 'supplier.archive' ||
      command.type === 'supplier.restore'
    ) {
      const supplierIdToManage = String(command.supplierId);
      const action = command.type;
      const patch = command.payload as Partial<AdminSupplier>;
      suppliers = suppliers.map((supplier) => {
        if (supplier.id !== supplierIdToManage) return supplier;
        return {
          ...supplier,
          ...(action === 'supplier.update' ? patch : {}),
          active:
            action === 'supplier.archive'
              ? false
              : action === 'supplier.restore'
                ? true
                : supplier.active,
          version: (supplier.version ?? 1) + 1,
        };
      });
    }
    if (command.type === 'po.order') {
      status = 'ORDERED';
      version += 1;
    }
    if (command.type === 'po.receive') {
      receivedPurchaseUnitsMicros += Number(
        (command.lines as Array<{ receivedPurchaseUnitsMicros: number }>)[0]
          ?.receivedPurchaseUnitsMicros ?? 0,
      );
      status = receivedPurchaseUnitsMicros < 5_000_000 ? 'PARTIALLY_RECEIVED' : 'RECEIVED';
      version += 1;
    }
    if (command.type === 'po.return') {
      returnedPurchaseUnitsMicros += Number(
        (command.lines as Array<{ returnedPurchaseUnitsMicros: number }>)[0]
          ?.returnedPurchaseUnitsMicros ?? 0,
      );
      version += 1;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, purchaseOrderId: poId, status, version }),
    });
  });

  return { commands };
}

async function openPurchaseOrders(page: Page) {
  await page.getByRole('tab', { name: 'Purchase orders' }).click();
  await expect(page.getByRole('heading', { name: 'Purchase orders' })).toBeVisible();
}

async function selectPurchaseOrder(page: Page, reference = 'PO-100') {
  await openPurchaseOrders(page);
  await page.getByRole('button', { name: new RegExp(reference) }).click();
  await expect(page.getByRole('region', { name: 'Purchase order detail' })).toBeVisible();
}

async function openSuppliers(page: Page) {
  await page.getByRole('tab', { name: 'Suppliers' }).click();
  await expect(page.getByRole('heading', { name: 'Suppliers' })).toBeVisible();
}

async function openSupplierDialog(page: Page) {
  await openSuppliers(page);
  await page.getByRole('button', { name: 'Add supplier' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

// Approved design evidence: rendered Admin app, not the standalone HTML prototype.
// Network responses below are UI fixtures; transactional integration is exercised
// separately against disposable PostgreSQL.
for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1100, height: 850 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 360, height: 760 },
]) {
  test(`approved Purchasing list/detail/supplier layouts at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await mockPurchasing(page);
    await page.goto('/purchasing');

    const search = page.getByRole('searchbox', { name: 'Search purchase orders' });
    await expect(search).toBeVisible();
    await search.fill('not-in-workspace');
    await expect(page.getByText('No purchase orders match these filters.')).toBeVisible();
    await page.getByRole('button', { name: 'Reset filters' }).click();
    await expect(page.getByRole('button', { name: /PO-100/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `test-results/purchasing-approved-orders-${viewport.width}.png`,
      fullPage: true,
    });

    await selectPurchaseOrder(page);
    if (viewport.width <= 390) {
      const headerHeight = await page
        .locator('.admin-purchasing-order-header')
        .evaluate((element) => element.getBoundingClientRect().height);
      expect(headerHeight).toBeLessThan(110);
      const tabsFit = await page
        .locator('.admin-purchasing-inspector-tabs')
        .evaluate((element) => element.scrollWidth <= element.clientWidth + 1);
      expect(tabsFit).toBe(true);
    }
    await expect(page.getByRole('tab', { name: 'Overview', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: 'Items', exact: true }).click();
    await expect(
      page.locator('.admin-purchasing-line-item strong', { hasText: 'Beef' }),
    ).toBeVisible();
    await page.getByRole('tab', { name: 'History', exact: true }).click();
    await expect(page.getByText(/No receipt or return event history is available/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `test-results/purchasing-approved-detail-${viewport.width}.png`,
      fullPage: true,
    });

    if (viewport.width <= 480) {
      await page.getByRole('link', { name: /back to purchasing/i }).click();
    }
    await openSuppliers(page);
    await expect(page.getByRole('combobox', { name: 'Filter suppliers by status' })).toBeVisible();
    await page
      .getByRole('combobox', { name: 'Filter suppliers by status' })
      .selectOption('archived');
    await expect(page.getByText('No suppliers match these filters.')).toBeVisible();
    await page.getByRole('button', { name: 'Reset filters' }).click();
    await page.getByRole('button', { name: 'Prime Foods', exact: true }).click();
    await expect(
      page.getByRole('complementary', { name: 'Selected supplier detail' }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `test-results/purchasing-approved-suppliers-${viewport.width}.png`,
      fullPage: true,
    });
  });
}

test('P1 desktop selects first PO while phone opens directory', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockPurchasing(page);
  await page.goto('/purchasing');

  const detail = page.getByRole('region', { name: 'Purchase order detail' });
  await expect(detail).toBeVisible();
  await expect(detail).toContainText('PO-100');
  await expect(page.locator('.admin-purchasing-list-row.is-selected')).toHaveCount(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/purchasing');
  await expect(page.getByRole('heading', { name: 'Purchase orders' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  expect(overflow).toBe(false);
});

test('P1 mobile finds a PO using its displayed fallback reference', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockPurchasing(page, { noReference: true });
  await page.goto('/purchasing');

  const referenceLabel = page.locator('.admin-purchasing-row-reference strong');
  const reference = await referenceLabel.innerText();
  expect(reference).toMatch(/^PO-[0-9A-Z]{13}$/);

  const search = page.getByRole('searchbox', { name: 'Search purchase orders' });
  await search.fill(reference);
  await expect(page.locator('.admin-purchasing-list-row')).toHaveCount(1);
  const empty = page.getByText('No purchase orders match these filters.');
  await expect(empty).toHaveCount(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  expect(overflow).toBe(false);
});

test('P2 mobile item cost retains every persisted safe-integer EGP minor unit', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockPurchasing(page, { expectedCostMinor: Number.MAX_SAFE_INTEGER - 1 });
  await page.goto('/purchasing');
  await selectPurchaseOrder(page);
  await page.getByRole('tab', { name: 'Items', exact: true }).click();
  await expect(page.getByText('90071992547409.90 EGP')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test('purchasing renders suppliers and can order a draft PO through the trusted BFF', async ({
  page,
}) => {
  const fixture = await mockPurchasing(page);
  await page.goto('/purchasing');

  await expect(page.getByRole('heading', { name: 'Purchasing' })).toBeVisible();
  await expect(
    page.locator('.admin-purchasing-row-supplier', { hasText: 'Prime Foods' }),
  ).toBeVisible();
  await expect(page.getByText('PO-100').first()).toBeVisible();

  await selectPurchaseOrder(page);
  await page.getByRole('button', { name: 'Mark ordered' }).click();

  await expect.poll(() => fixture.commands.length).toBe(1);
  expect(fixture.commands[0]).toMatchObject({
    type: 'po.order',
    shopId,
    purchaseOrderId: poId,
    expectedVersion: 1,
  });
});

test('purchasing surfaces ordinary mutation conflicts to the operator', async ({ page }) => {
  await mockPurchasing(page, {
    failCommandType: 'po.order',
    failureCode: 'stale_purchase_order_version',
  });
  await page.goto('/purchasing');

  await selectPurchaseOrder(page);
  await page.getByRole('button', { name: 'Mark ordered' }).click();

  await expect(page.getByRole('alert')).toContainText(/purchase order changed/i);
});

test('purchasing replaces an older mutation error with the most recent failure', async ({
  page,
}) => {
  await mockPurchasing(page, {
    failureCodesByCommand: {
      'supplier.create': 'supplier_name_conflict',
      'po.order': 'stale_purchase_order_version',
    },
  });
  await page.goto('/purchasing');

  const dialog = await openSupplierDialog(page);
  await dialog.getByLabel('Supplier name').fill('Duplicate supplier');
  await dialog.getByRole('button', { name: 'Add supplier' }).click();
  await expect(page.getByRole('alert')).toContainText(
    /supplier with these details already exists/i,
  );

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await selectPurchaseOrder(page);
  await page.getByRole('button', { name: 'Mark ordered' }).click();
  await expect(page.getByRole('alert')).toContainText(/purchase order changed/i);
});

test('purchasing clears an older mutation error after a later action succeeds', async ({
  page,
}) => {
  await mockPurchasing(page, {
    failCommandType: 'supplier.create',
    failureCode: 'supplier_name_conflict',
  });
  await page.goto('/purchasing');

  const dialog = await openSupplierDialog(page);
  await dialog.getByLabel('Supplier name').fill('Duplicate supplier');
  await dialog.getByRole('button', { name: 'Add supplier' }).click();
  await expect(page.getByRole('alert')).toContainText(
    /supplier with these details already exists/i,
  );

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await selectPurchaseOrder(page);
  await page.getByRole('button', { name: 'Mark ordered' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('supplier creation retains its command id across a lost response retry', async ({ page }) => {
  const fixture = await mockPurchasing(page, {
    startWithoutSuppliers: true,
    supplierCreateResponseLossOnce: true,
  });
  await page.goto('/purchasing');

  const dialog = await openSupplierDialog(page);
  await dialog.getByLabel('Supplier name').fill('Prime Foods');
  await dialog.getByRole('button', { name: 'Add supplier' }).click();
  await expect(page.getByRole('alert')).toContainText(/purchasing action could not be completed/i);

  await dialog.getByRole('button', { name: 'Add supplier' }).click();
  await expect.poll(() => fixture.commands.length).toBe(2);

  const firstCommandId = fixture.commands[0]?.commandId;
  const secondCommandId = fixture.commands[1]?.commandId;
  expect(typeof firstCommandId).toBe('string');
  expect(firstCommandId).not.toBe('');
  expect(secondCommandId).toBe(firstCommandId);
});

test('purchase order creation excludes inactive suppliers from options and defaults', async ({
  page,
}) => {
  const fixture = await mockPurchasing(page, {
    initialSuppliers: [
      {
        id: inactiveSupplierId,
        businessId: session.principal.businessId,
        name: 'Archived Foods',
        contactName: null,
        phone: null,
        email: null,
        active: false,
      },
      {
        id: supplierId,
        businessId: session.principal.businessId,
        name: 'Prime Foods',
        contactName: null,
        phone: null,
        email: null,
        active: true,
      },
    ],
  });
  await page.goto('/purchasing');

  await openSuppliers(page);
  await expect(page.getByText('Archived Foods').first()).toBeVisible();
  await openPurchaseOrders(page);
  await page.getByRole('button', { name: 'New purchase order' }).click();
  const supplierSelect = page
    .getByRole('dialog', { name: 'New purchase order' })
    .getByRole('combobox', { name: 'Supplier' });
  await expect(supplierSelect.getByRole('option', { name: 'Archived Foods' })).toHaveCount(0);
  await expect(supplierSelect).toHaveValue(supplierId);

  await page.getByLabel('Quantity (purchase units)').fill('1');
  await page.getByLabel('Expected cost per purchase unit (EGP)').fill('240');
  await page.getByRole('button', { name: 'Create purchase order' }).click();

  await expect.poll(() => fixture.commands.length).toBe(1);
  expect(fixture.commands[0]).toMatchObject({
    type: 'po.create',
    supplierId,
  });
});

test('purchase order defaults adopt the first supplier created after an initially empty workspace', async ({
  page,
}) => {
  const fixture = await mockPurchasing(page, { startWithoutSuppliers: true });
  await page.goto('/purchasing');

  const dialog = await openSupplierDialog(page);
  await dialog.getByLabel('Supplier name').fill('Prime Foods');
  await dialog.getByRole('button', { name: 'Add supplier' }).click();
  await expect(page.getByRole('button', { name: 'Prime Foods', exact: true })).toBeVisible();

  await openPurchaseOrders(page);
  await page.getByRole('button', { name: 'New purchase order' }).click();
  await page.getByLabel('Quantity (purchase units)').fill('1');
  await page.getByLabel('Expected cost per purchase unit (EGP)').fill('240');
  await page.getByRole('button', { name: 'Create purchase order' }).click();

  await expect.poll(() => fixture.commands.length).toBe(2);
  expect(fixture.commands[0]).toMatchObject({
    type: 'supplier.create',
    shopId,
    name: 'Prime Foods',
  });
  expect(fixture.commands[1]).toMatchObject({
    type: 'po.create',
    shopId,
    supplierId,
    lines: [
      expect.objectContaining({
        inventoryItemId: itemId,
        orderedPurchaseUnitsMicros: 1_000_000,
      }),
    ],
  });
});

test('P3 mobile receipt and return sheets distinguish ordered, posted, and still allowable units', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await mockPurchasing(page);
  await page.goto('/purchasing');
  await selectPurchaseOrder(page);
  await page.getByRole('button', { name: 'Mark ordered' }).click();

  await page.getByRole('button', { name: 'Receive purchase' }).click();
  const receipt = page.getByRole('dialog', { name: 'Receive purchase' });
  await expect(receipt.getByText('Ordered: 5 case')).toBeVisible();
  await expect(receipt.getByText('Already received: 0 case')).toBeVisible();
  await expect(receipt.getByText('Maximum remaining: 5 case')).toBeVisible();
  await receipt.getByLabel('Receive Beef').fill('2');
  await receipt.getByLabel('Unit cost for Beef').fill('250');
  await receipt.getByRole('button', { name: 'Post receipt' }).click();
  await expect(page.locator('.admin-purchasing-order-header')).toContainText('Partially received');

  await page.getByRole('button', { name: 'Receive purchase' }).click();
  const secondReceipt = page.getByRole('dialog', { name: 'Receive purchase' });
  await expect(secondReceipt.getByText('Ordered: 5 case')).toBeVisible();
  await expect(secondReceipt.getByText('Already received: 2 case')).toBeVisible();
  await expect(secondReceipt.getByText('Maximum remaining: 3 case')).toBeVisible();
  await secondReceipt.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Return purchase' }).click();
  const returned = page.getByRole('dialog', { name: 'Return purchase' });
  await expect(returned.getByText('Already received: 2 case')).toBeVisible();
  await expect(returned.getByText('Already returned: 0 case')).toBeVisible();
  await expect(returned.getByText('Maximum returnable: 2 case')).toBeVisible();
  expect(fixture.commands.filter((command) => command.type === 'po.receive')).toHaveLength(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test('purchasing posts partial receiving and purchase returns without pretending the remainder arrived', async ({
  page,
}) => {
  const fixture = await mockPurchasing(page);
  await page.goto('/purchasing');

  await selectPurchaseOrder(page);
  await page.getByRole('button', { name: 'Mark ordered' }).click();
  await expect(page.locator('.admin-purchasing-order-header').getByText('Ordered')).toBeVisible();

  await page.getByRole('button', { name: 'Receive purchase' }).click();
  await page.getByLabel('Receive Beef').fill('2');
  await page.getByLabel('Unit cost for Beef').fill('250');
  await page.getByLabel('Supplier reference').fill('INV-100');
  await page.getByRole('button', { name: 'Post receipt' }).click();

  await expect(
    page.locator('.admin-purchasing-order-header').getByText('Partially received'),
  ).toBeVisible();
  await expect(page.getByText(/6 kg remaining/)).toBeVisible();

  await page.getByRole('button', { name: 'Return purchase' }).click();
  await page.getByLabel('Return Beef').fill('0.5');
  await page.getByLabel('Return reference').fill('CN-100');
  await page.getByRole('button', { name: 'Post return' }).click();

  expect(fixture.commands).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'po.receive',
        purchaseOrderId: poId,
        lines: [
          {
            lineId,
            receivedPurchaseUnitsMicros: 2_000_000,
            purchaseUnitCostMinor: 25000,
          },
        ],
      }),
      expect.objectContaining({
        type: 'po.return',
        purchaseOrderId: poId,
        lines: [{ lineId, returnedPurchaseUnitsMicros: 500_000 }],
      }),
    ]),
  );
});

for (const viewport of premiumVisualViewports(ADMIN_CORE_VIEWPORTS)) {
  test(`purchasing master-detail remains usable at ${viewport.name} width`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockPurchasing(page);
    await page.goto('/purchasing');

    const list = page.locator('.admin-master-detail__list');
    await list.getByRole('button', { name: /PO-100/ }).click();
    await expect(page.locator('.admin-master-detail__detail')).toBeVisible();
    const header = page.locator('.admin-purchasing-order-header');
    await expect(header).toBeVisible();
    expect(await header.evaluate((node) => getComputedStyle(node).display)).toBe('flex');
    expect(
      await header
        .locator('.admin-purchasing-order-header__identity')
        .evaluate((node) => getComputedStyle(node).flexDirection),
    ).toBe('column');
    const actions = page.locator('.admin-purchasing-page-actions').first();
    await expect(actions).toBeVisible();
    expect(await actions.evaluate((node) => getComputedStyle(node).display)).toBe('flex');

    if (viewport.width <= 480) {
      await expect(list).toBeHidden();
      await expect(page.getByRole('link', { name: /back to purchasing/i })).toBeVisible();
    } else {
      await expect(list).toBeVisible();
    }

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await capturePremiumScreenshot(page, 'purchasing');
  });
}

test('P4 mobile filter clears supplier inspector before different archive', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const otherId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbd';
  const fixture = await mockPurchasing(page, {
    initialSuppliers: [
      {
        id: supplierId,
        businessId: session.principal.businessId,
        name: 'Prime Foods',
        contactName: 'Sara',
        phone: '01000000000',
        email: 'orders@prime.test',
        active: true,
        version: 2,
      },
      {
        id: otherId,
        businessId: session.principal.businessId,
        name: 'Delta Produce',
        contactName: 'Dalia',
        phone: null,
        email: null,
        active: true,
        version: 3,
      },
    ],
  });
  await page.goto('/purchasing');
  await openSuppliers(page);
  const inspector = page.getByRole('complementary', { name: 'Selected supplier detail' });
  await page.getByRole('button', { name: 'Prime Foods' }).click();
  await expect(inspector).toBeVisible();
  await expect(inspector.getByRole('heading', { name: 'Prime Foods' })).toBeVisible();

  await page.getByRole('searchbox', { name: 'Search suppliers' }).fill('Delta');
  await expect(inspector).toBeHidden();
  expect(fixture.commands).toHaveLength(0);
  await page.getByRole('button', { name: 'Delta Produce' }).click();
  await expect(inspector.getByRole('heading', { name: 'Delta Produce' })).toBeVisible();
  await inspector.getByRole('button', { name: 'Archive Delta Produce' }).click();
  const confirm = page.getByRole('dialog', { name: 'Archive supplier?' });
  await expect(confirm).toContainText('Delta Produce');
  await confirm.getByRole('button', { name: 'Archive supplier' }).click();
  const archiveCommands = () => fixture.commands.filter((c) => c.type === 'supplier.archive');
  await expect.poll(() => archiveCommands().length).toBe(1);
  expect(archiveCommands()[0]).toMatchObject({
    supplierId: otherId,
    expectedVersion: 3,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test('P4 duplicate supplier error stays inside 360px sheet', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const fixture = await mockPurchasing(page, {
    failCommandType: 'supplier.create',
    failureCode: 'duplicate_supplier',
  });
  await page.goto('/purchasing');
  const dialog = await openSupplierDialog(page);
  await dialog.getByRole('textbox', { name: 'Supplier name' }).fill('Prime Foods');
  await dialog.getByRole('button', { name: 'Add supplier' }).click();
  await expect(dialog.getByRole('alert')).toContainText(
    'A supplier with these details already exists.',
  );
  await expect(dialog.getByRole('textbox', { name: 'Supplier name' })).toHaveValue('Prime Foods');
  await expect(dialog).toBeVisible();
  expect(fixture.commands.filter((c) => c.type === 'supplier.create')).toHaveLength(1);
});

test('P4 mobile restore and edit enable archived supplier for new PO', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const archivedId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbe';
  const fixture = await mockPurchasing(page, {
    initialSuppliers: [
      {
        id: supplierId,
        businessId: session.principal.businessId,
        name: 'Prime Foods',
        contactName: null,
        phone: null,
        email: null,
        active: true,
        version: 1,
      },
      {
        id: archivedId,
        businessId: session.principal.businessId,
        name: 'West Farms',
        contactName: null,
        phone: null,
        email: null,
        active: false,
        version: 4,
      },
    ],
  });
  await page.goto('/purchasing');
  await openPurchaseOrders(page);
  await page.getByRole('button', { name: 'New purchase order' }).click();
  let dialog = page.getByRole('dialog', { name: 'New purchase order' });
  await expect(dialog.getByLabel('Supplier').locator(`option[value="${archivedId}"]`)).toHaveCount(
    0,
  );
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await openSuppliers(page);
  await page.getByRole('button', { name: 'West Farms' }).click();
  const inspector = page.getByRole('complementary', { name: 'Selected supplier detail' });
  await expect(inspector.getByRole('button', { name: 'Restore West Farms' })).toBeVisible();
  await inspector.getByRole('button', { name: 'Restore West Farms' }).click();
  await expect(inspector).toContainText('Active');
  const restoreCommands = () => fixture.commands.filter((c) => c.type === 'supplier.restore');
  await expect.poll(() => restoreCommands().length).toBe(1);
  expect(restoreCommands()[0]).toMatchObject({
    supplierId: archivedId,
    expectedVersion: 4,
    shopId,
  });

  await inspector.getByRole('button', { name: 'Edit West Farms' }).click();
  dialog = page.getByRole('dialog', { name: 'Edit supplier' });
  await expect(dialog.getByLabel('Supplier name')).toHaveValue('West Farms');
  await dialog.getByLabel('Email').fill('orders@west.test');
  await dialog.getByRole('button', { name: 'Save supplier' }).click();
  await expect(dialog).toBeHidden();
  await expect(inspector).toContainText('orders@west.test');
  expect(fixture.commands.find((c) => c.type === 'supplier.update')).toMatchObject({
    supplierId: archivedId,
    expectedVersion: 5,
    payload: expect.objectContaining({ email: 'orders@west.test' }),
  });

  await openPurchaseOrders(page);
  await page.getByRole('button', { name: 'New purchase order' }).click();
  dialog = page.getByRole('dialog', { name: 'New purchase order' });
  await expect(dialog.getByLabel('Supplier').locator(`option[value="${archivedId}"]`)).toHaveCount(
    1,
  );
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('PO-100').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test('selected supplier details appear adjacent to compact directory on desktop', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockPurchasing(page);
  await page.goto('/purchasing');
  await openSuppliers(page);
  const directory = page.locator('.admin-supplier-directory');
  const inspector = page.getByRole('complementary', { name: 'Selected supplier detail' });
  await expect(inspector).toBeVisible();
  await expect(inspector.getByRole('heading', { name: 'Prime Foods' })).toBeVisible();
  const listBounds = await directory.boundingBox();
  const detailBounds = await inspector.boundingBox();
  expect(listBounds).not.toBeNull();
  expect(detailBounds).not.toBeNull();
  expect(detailBounds!.x).toBeGreaterThan(listBounds!.x + listBounds!.width - 3);
  expect(detailBounds!.y).toBeLessThanOrEqual(listBounds!.y + 40);
  expect(listBounds!.y - detailBounds!.y).toBeLessThan(180);
});

test('supplier and new PO sheets anchor to the bottom safe area on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockPurchasing(page);
  await page.goto('/purchasing');
  const supplier = await openSupplierDialog(page);
  const supplierRect = await supplier.boundingBox();
  expect(supplierRect).not.toBeNull();
  expect(Math.abs(844 - (supplierRect!.y + supplierRect!.height))).toBeLessThanOrEqual(16);
  await page.keyboard.press('Escape');
  await expect(supplier).toBeHidden();

  await openPurchaseOrders(page);
  await page.getByRole('button', { name: 'New purchase order' }).click();
  const po = page.getByRole('dialog', { name: 'New purchase order' });
  const poRect = await po.boundingBox();
  expect(poRect).not.toBeNull();
  expect(Math.abs(844 - (poRect!.y + poRect!.height))).toBeLessThanOrEqual(16);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('supplier form exposes linked field guidance and restores focus after Escape', async ({
  page,
}) => {
  await mockPurchasing(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/purchasing');
  const dialog = await openSupplierDialog(page);
  const phone = dialog.getByRole('textbox', { name: 'Phone' });
  await expect(phone).toHaveAttribute('aria-describedby', 'supplier-phone-hint');
  await expect(dialog.locator('#supplier-phone-hint')).toContainText('Optional contact number');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Add supplier' })).toBeFocused();
});

for (const viewport of [
  { name: 'small-phone', width: 320, height: 720 },
  { name: 'narrow-phone', width: 375, height: 844 },
  { name: 'phone', width: 390, height: 844 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop-1280', width: 1280, height: 800 },
  { name: 'desktop', width: 1440, height: 900 },
]) {
  test(`captures supplier and wide PO task surfaces at ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockPurchasing(page);
    await page.goto('/purchasing');
    const supplier = await openSupplierDialog(page);
    await expect(supplier.getByLabel('Supplier name')).toBeVisible();
    const supplierBounds = await supplier.boundingBox();
    expect(supplierBounds).not.toBeNull();
    expect(
      Math.abs(supplierBounds!.x + supplierBounds!.width / 2 - viewport.width / 2),
    ).toBeLessThan(4);
    expect(supplierBounds!.y).toBeGreaterThanOrEqual(8);
    expect(supplierBounds!.y + supplierBounds!.height).toBeLessThanOrEqual(viewport.height - 8);
    if (viewport.width >= 768 && supplierBounds!.height < viewport.height * 0.8) {
      expect(
        Math.abs(supplierBounds!.y + supplierBounds!.height / 2 - viewport.height / 2),
      ).toBeLessThan(8);
    }
    await page.screenshot({
      path: `test-results/admin-stage1-supplier-${viewport.name}.png`,
      fullPage: true,
    });
    await capturePremiumScreenshot(page, 'supplier-dialog');
    await page.keyboard.press('Escape');
    await expect(supplier).toBeHidden();
    await openPurchaseOrders(page);
    await page.getByRole('button', { name: 'New purchase order' }).click();
    const po = page.getByRole('dialog', { name: 'New purchase order' });
    await expect(po.getByLabel('Quantity (purchase units)')).toBeVisible();
    const bounds = await po.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.width).toBeLessThanOrEqual(viewport.width);
    expect(Math.abs(bounds!.x + bounds!.width / 2 - viewport.width / 2)).toBeLessThan(4);
    expect(bounds!.y).toBeGreaterThanOrEqual(8);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height - 8);
    if (viewport.width >= 768) expect(bounds!.width).toBeGreaterThan(700);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
    ).toBe(false);
    await page.screenshot({
      path: `test-results/admin-stage1-purchase-order-${viewport.name}.png`,
      fullPage: true,
    });
    await capturePremiumScreenshot(page, 'po-dialog');
  });
}

for (const width of [320, 390]) {
  test(`mobile PO task exposes every action after scrolling at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 720 : 844 });
    const fixture = await mockPurchasing(page);
    await page.goto('/purchasing');
    await openPurchaseOrders(page);
    await page.getByRole('button', { name: 'New purchase order' }).click();

    const dialog = page.getByRole('dialog', { name: 'New purchase order' });
    const body = dialog.locator('.admin-dialog__body');
    await expect(dialog.getByLabel('Expected delivery')).toBeVisible();
    await dialog.getByRole('button', { name: 'Add line' }).click();
    await expect(dialog.locator('fieldset')).toHaveCount(2);
    await dialog.locator('fieldset').nth(1).getByLabel('Inventory item').selectOption(secondItemId);
    for (const fieldset of await dialog.locator('fieldset').all()) {
      await fieldset.getByLabel('Quantity (purchase units)').fill('2');
      await fieldset.getByLabel('Expected cost per purchase unit (EGP)').fill('240');
    }
    await body.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    const submit = dialog.getByRole('button', { name: 'Create purchase order' });
    await expect(submit).toBeInViewport();
    await expect(submit).toBeEnabled();
    await page.screenshot({
      path: `test-results/admin-stage1-po-final-actions-${width}.png`,
    });
    await submit.focus();
    await expect(submit).toBeFocused();
    await submit.press('Enter');
    await expect.poll(() => fixture.commands.length).toBe(1);
    expect(fixture.commands[0]).toMatchObject({
      type: 'po.create',
      lines: [
        expect.objectContaining({ inventoryItemId: itemId, orderedPurchaseUnitsMicros: 2_000_000 }),
        expect.objectContaining({
          inventoryItemId: secondItemId,
          orderedPurchaseUnitsMicros: 2_000_000,
        }),
      ],
    });
  });
}

for (const width of [320, 390]) {
  test(`mobile PO validation and cancellation remain accessible at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 320 ? 720 : 844 });
    const fixture = await mockPurchasing(page);
    await page.goto('/purchasing');
    await openPurchaseOrders(page);
    const trigger = page.getByRole('button', { name: 'New purchase order' });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'New purchase order' });
    await dialog.getByLabel('Quantity (purchase units)').fill('0');
    await dialog.getByLabel('Expected cost per purchase unit (EGP)').fill('240');
    await dialog.getByRole('button', { name: 'Create purchase order' }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    expect(fixture.commands).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();

    await trigger.click();
    await dialog.getByLabel('Quantity (purchase units)').fill('2');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(fixture.commands).toHaveLength(0);
  });
}

test('shared Supplier and PO surfaces use dark theme tokens', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 390, height: 844 });
  await mockPurchasing(page);
  await page.goto('/purchasing');
  const supplier = await openSupplierDialog(page);
  await page.screenshot({ path: 'test-results/admin-stage1-supplier-dark-phone.png' });
  await page.keyboard.press('Escape');
  await expect(supplier).toBeHidden();
  await openPurchaseOrders(page);
  await page.getByRole('button', { name: 'New purchase order' }).click();
  await expect(page.getByRole('dialog', { name: 'New purchase order' })).toBeVisible();
  await page.screenshot({ path: 'test-results/admin-stage1-purchase-order-dark-phone.png' });
});

for (const viewport of premiumVisualViewports([{ name: 'desktop', width: 1440, height: 900 }])) {
  test(
    'supplier archive requires named confirmation at ' + viewport.width + 'px',
    async ({ page }) => {
      await page.setViewportSize(viewport);
      const fixture = await mockPurchasing(page);
      await page.goto('/purchasing');
      await openSuppliers(page);
      // On phones/tablets the list-first design requires explicitly selecting the supplier.
      await page.getByRole('button', { name: 'Prime Foods', exact: true }).click();
      await expect(
        page.getByRole('complementary', { name: 'Selected supplier detail' }),
      ).toBeVisible();
      await page.getByRole('button', { name: 'Archive Prime Foods' }).click();
      const dialog = page.getByRole('dialog', { name: 'Archive supplier?' });
      await expect(dialog).toContainText('Prime Foods');
      await capturePremiumScreenshot(page, 'supplier-archive');
      expect(
        fixture.commands.filter((command) => command.type === 'supplier.archive'),
      ).toHaveLength(0);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      expect(
        fixture.commands.filter((command) => command.type === 'supplier.archive'),
      ).toHaveLength(0);
      await page.getByRole('button', { name: 'Archive Prime Foods' }).click();
      await dialog.getByRole('button', { name: 'Archive supplier' }).click();
      await expect
        .poll(
          () => fixture.commands.filter((command) => command.type === 'supplier.archive').length,
        )
        .toBe(1);
    },
  );
}

if (process.env['P04_P07_TARGETED_CAPTURE'] === '1') {
  for (const width of [390, 1440] as const) {
    for (const theme of ['light', 'dark'] as const) {
      for (const entry of ['cold', 'warm'] as const) {
        test(`targeted P04 purchasing ${theme} ${entry} ${width}px`, async ({ page }) => {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          await mockPurchasing(page);
          await verifyTargetedVisualLayout(page, {
            route: '/purchasing',
            heading: 'Purchasing',
            theme,
            entry,
          });
          await captureTargetedAcceptance(page, 'p04', 'purchasing', theme, entry);
        });
      }
    }
  }
}

test('purchasing creates a canonical ingredient and packaging unit without losing purchase draft', async ({
  page,
}) => {
  const newId = 'bbbbbbbb-bbbb-4bbb-8bbb-cccccccccccc';
  const conversionId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  let created = false;
  let converted = false;
  const inventoryCommands: Record<string, unknown>[] = [];
  const fixture = await mockPurchasing(page, {
    extraInventoryItems: () =>
      created
        ? [
            {
              id: newId,
              name: 'Garlic Sauce',
              unitLabel: 'g',
              purchaseUnits: [
                { label: 'g', baseMicrosPerPurchaseUnit: 1_000_000 },
                ...(converted
                  ? [{ label: 'Bottle', baseMicrosPerPurchaseUnit: 1_000_000_000 }]
                  : []),
              ],
            },
          ]
        : [],
  });
  await page.route('**/api/admin/inventory**', async (route) => {
    if (route.request().method() === 'POST') {
      const input = route.request().postDataJSON();
      inventoryCommands.push(input);
      if (input.type === 'item.create') created = true;
      if (input.type === 'conversion.create') converted = true;
      await route.fulfill({
        status: 200,
        json: {
          ok: true,
          code: 'ok',
          entityId: input.type === 'item.create' ? newId : conversionId,
        },
      });
    } else {
      await route.fulfill({
        status: 200,
        json: {
          shopId,
          reasonCodes: [],
          items: created
            ? [
                {
                  id: newId,
                  name: 'Garlic Sauce',
                  unitLabel: 'g',
                  trackingMode: 'RECIPE_TRACKED',
                  active: true,
                  definitionVersion: 1,
                  lowStockThresholdMicros: 500_000_000,
                  onHandMicros: 0,
                  reservedMicros: 0,
                  availableMicros: 0,
                  weightedUnitCostMinor: 0,
                  history: [],
                  conversions: converted
                    ? [
                        {
                          id: conversionId,
                          inventoryItemId: newId,
                          purchaseUnitLabel: 'Bottle',
                          baseMicrosPerPurchaseUnit: 1_000_000_000,
                          active: true,
                          definitionVersion: 1,
                        },
                      ]
                    : [],
                },
              ]
            : [],
        },
      });
    }
  });
  await page.goto('/purchasing');
  await page.getByRole('button', { name: 'New purchase order' }).click();
  const po = page.getByRole('dialog', { name: 'New purchase order' });
  await po.getByLabel('Reference').fill('Sauce delivery');
  await po.getByRole('button', { name: 'Add item', exact: true }).click();
  await po.getByLabel('Item name').fill('Garlic Sauce');
  await po.getByLabel('Base unit', { exact: true }).fill('g');
  await po.getByLabel(/Low-stock limit/).fill('500');
  await page.screenshot({ path: 'test-results/inventory-purchase-create-item.png' });
  await po.getByRole('button', { name: 'Create inventory item' }).click();
  await po.getByRole('button', { name: 'Add purchase unit' }).click();
  await po.getByLabel('Purchase unit label').fill('Bottle');
  await po.getByLabel('Base units per purchase unit').fill('1000');
  await page.screenshot({ path: 'test-results/inventory-purchase-unit-conversion.png' });
  await po.getByRole('button', { name: 'Save purchase unit' }).click();
  await po.getByRole('button', { name: 'Use item' }).click();
  await expect(po.getByLabel('Reference')).toHaveValue('Sauce delivery');
  const selectedItemControl = po.getByRole('combobox', { name: 'Inventory item', exact: true });
  await expect(selectedItemControl).toHaveValue(newId);
  expect((await selectedItemControl.boundingBox())!.height).toBeGreaterThanOrEqual(40);
  await po.getByRole('combobox', { name: 'Purchase unit', exact: true }).selectOption('Bottle');
  await po.getByLabel('Quantity (purchase units)').fill('3');
  await po.getByLabel('Expected cost per purchase unit (EGP)').fill('100');
  await page.screenshot({ path: 'test-results/inventory-purchase-canonical-line.png' });
  await po.getByRole('button', { name: 'Create purchase order' }).click();
  await expect.poll(() => fixture.commands.length).toBe(1);
  expect(fixture.commands[0]).toMatchObject({
    type: 'po.create',
    reference: 'Sauce delivery',
    lines: [
      {
        inventoryItemId: newId,
        purchaseUnitLabel: 'Bottle',
        orderedPurchaseUnitsMicros: 3_000_000,
        expectedPurchaseUnitCostMinor: 10_000,
      },
    ],
  });
  expect(inventoryCommands).toMatchObject([
    {
      type: 'item.create',
      payload: { name: 'Garlic Sauce', unitLabel: 'g', lowStockThresholdMicros: 500_000_000 },
    },
    {
      type: 'conversion.create',
      payload: {
        inventoryItemId: newId,
        purchaseUnitLabel: 'Bottle',
        baseMicrosPerPurchaseUnit: 1_000_000_000,
      },
    },
  ]);
});
