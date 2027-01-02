import { captureAdminSequence } from './adminViewportSequence';
import { expect, test, type Page, type Locator } from '@playwright/test';
import type {
  DirectPurchase,
  DirectPurchaseLine,
  AdminSupplier,
  AdminPurchasingInventoryItem,
} from '@tux/admin-contracts';

const shopId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const businessId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ownerId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const supplierId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const beefId = '11111111-1111-4111-8111-111111111111';
const sauceId = '22222222-2222-4222-8222-222222222222';
const p1 = '33333333-3333-4333-8333-333333333333',
  p2 = '44444444-4444-4444-8444-444444444444',
  legacyId = '55555555-5555-4555-8555-555555555555';
const inventoryItems: AdminPurchasingInventoryItem[] = [
  {
    id: beefId,
    name: 'Beef',
    unitLabel: 'kg',
    purchaseUnits: [
      { label: 'kg', baseMicrosPerPurchaseUnit: 1000000 },
      { label: 'g', baseMicrosPerPurchaseUnit: 1000 },
    ],
  },
  {
    id: sauceId,
    name: 'Garlic sauce',
    unitLabel: 'L',
    purchaseUnits: [
      { label: 'L', baseMicrosPerPurchaseUnit: 1000000 },
      { label: 'ml', baseMicrosPerPurchaseUnit: 1000 },
    ],
  },
];
const supplier: AdminSupplier = {
  id: supplierId,
  businessId,
  name: 'Prime Foods',
  contactName: 'Omar',
  phone: '01012345678',
  email: null,
  active: true,
  version: 1,
};
function line(id: string, baseUnitCostMinor: number, qty = 1000000): DirectPurchaseLine {
  return {
    id: id + '-line',
    inventoryItemId: beefId,
    itemName: 'Beef',
    unitLabel: 'kg',
    purchaseUnitLabel: 'kg',
    baseMicrosPerPurchaseUnit: 1000000,
    quantityMicros: qty,
    baseQuantityMicros: qty,
    unitCostMinor: baseUnitCostMinor,
    baseUnitCostMinor,
    totalMinor: Math.round((baseUnitCostMinor * qty) / 1000000),
  };
}
function purchase(
  id: string,
  ref: string,
  createdAt: string,
  cost: number,
  paid: number | null,
  legacy = false,
): DirectPurchase {
  return {
    id,
    shopId,
    supplierId,
    supplierName: 'Prime Foods',
    actorId: ownerId,
    actorName: 'Ahmed Owner',
    actorKind: 'ADMIN',
    createdAt,
    reference: ref,
    note: null,
    status: 'RECORDED',
    totalMinor: cost,
    paidMinor: paid,
    outstandingMinor: paid === null ? null : cost - paid,
    cancelledAt: null,
    cancelledByName: null,
    cancelReason: null,
    legacy,
    paymentKnown: !legacy,
    lines: [line(id, cost)],
    payments: paid
      ? [
          {
            id: id + '-payment',
            amountMinor: paid,
            paidFrom: 'OTHER',
            actorName: 'Ahmed Owner',
            createdAt,
          },
        ]
      : [],
  };
}
type Command = Record<string, unknown>;
async function mockDirect(
  page: Page,
  opts: {
    role?: 'OWNER' | 'ADMIN';
    loseFirstCreate?: boolean;
    cancelConflict?: boolean;
    paginate?: boolean;
    representative?: boolean;
    longAmounts?: boolean;
    longChoices?: boolean;
  } = {},
) {
  const commands: Command[] = [];
  const inventoryEntries = [...inventoryItems];
  let suppliers = [supplier];
  if (opts.longChoices)
    for (let n = 1; n <= 20; n++) {
      suppliers.push({
        ...supplier,
        id: `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
        name: `Supplier option ${n}`,
      });
      inventoryEntries.push({
        ...inventoryItems[0]!,
        id: `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
        name: `Ingredient option ${n}`,
      });
    }
  let purchases = [
    purchase(p1, 'PUR-100', '2026-12-26T10:00:00Z', 33000, 10000),
    purchase(p2, 'PUR-099', '2026-12-25T10:00:00Z', 30000, 30000),
    purchase(legacyId, 'OLD-001', '2026-12-24T10:00:00Z', 27000, null, true),
  ];
  if (opts.representative) {
    purchases = [
      ...purchases,
      {
        ...purchase(
          'a0000000-0000-4000-8000-000000000001',
          'PUR-098',
          '2026-12-23T09:00:00Z',
          18000,
          18000,
        ),
        supplierName: 'Maadi Produce',
      },
      {
        ...purchase(
          'a0000000-0000-4000-8000-000000000002',
          'PUR-097',
          '2026-12-22T13:00:00Z',
          26000,
          0,
        ),
        supplierName: 'Daily Bakery',
        actorName: 'Hassan Worker',
        actorKind: 'OPERATIONS',
      },
      {
        ...purchase(
          'a0000000-0000-4000-8000-000000000003',
          'PUR-096',
          '2026-12-21T11:00:00Z',
          7500,
          7500,
        ),
        supplierName: 'Packing Store',
      },
      {
        ...purchase(
          'a0000000-0000-4000-8000-000000000004',
          'PUR-095',
          '2026-12-20T08:00:00Z',
          12000,
          0,
        ),
        supplierName: 'Cancelled source',
        status: 'CANCELLED',
        cancelledAt: '2026-12-20T09:00:00Z',
        cancelledByName: 'Ahmed Owner',
        cancelReason: 'Duplicate fixture receipt',
      },
    ];
  }
  if (opts.longAmounts)
    purchases[0] = {
      ...purchase(p1, 'PUR-100', '2026-12-26T10:00:00Z', 2147483647, 0),
      supplierName: 'شركة توريدات الأغذية والمستلزمات الطويلة في المعادي',
    };
  const results = new Map<string, Record<string, unknown>>();
  let lost = false;
  await page.route('**/api/admin/session', (r) =>
    r.fulfill({
      json: {
        principal: {
          employeeId: ownerId,
          displayName: 'Ahmed Owner',
          businessId,
          role: opts.role ?? 'OWNER',
          permissions: [
            'purchasing.view',
            'purchasing.manage',
            'purchasing.receive',
            'inventory.view',
            'inventory.adjust',
          ],
          shopIds: [shopId],
          shopSummaries: [{ id: shopId, name: 'TUX Maadi', active: true, temporaryClosed: false }],
        },
        csrfToken: 'x'.repeat(64),
      },
    }),
  );
  await page.route('**/api/admin/purchasing?**', async (r) => {
    const params = new URL(r.request().url()).searchParams;
    expect(params.get('shopId')).toBe(shopId);
    expect(params.get('view')).toBe('direct');
    const id = params.get('purchaseId'),
      item = params.get('inventoryItemId'),
      offset = Number(params.get('offset') ?? 0);
    const all = purchases.filter(
      (p) => (!id || p.id === id) && (!item || p.lines.some((l) => l.inventoryItemId === item)),
    );
    const n = opts.paginate && !id ? 1 : 500;
    await r.fulfill({
      json: {
        shopId,
        suppliers: suppliers.filter((s) => s.active),
        inventoryItems: inventoryEntries,
        purchases: all.slice(offset, offset + n),
        nextOffset: offset + n < all.length ? offset + n : null,
        truncated: offset + n < all.length,
        supplierBalances: suppliers.map((s) => ({
          supplierId: s.id,
          outstandingMinor: purchases.reduce(
            (v, p) =>
              v +
              (p.status === 'RECORDED' && p.supplierId === s.id ? (p.outstandingMinor ?? 0) : 0),
            0,
          ),
        })),
      },
    });
  });
  await page.route('**/api/admin/purchasing', async (r) => {
    const body = r.request().postDataJSON() as Command;
    commands.push(body);
    const key = String(body.commandId);
    if (results.has(key)) {
      await r.fulfill({ json: { ...results.get(key), idempotentReplay: true } });
      return;
    }
    let result: Record<string, unknown> = { ok: true };
    if (body.type === 'purchase.create') {
      const id = '66666666-6666-4666-8666-666666666666';
      const lines = (
        body.lines as Array<{
          inventoryItemId: string;
          purchaseUnitLabel: string;
          quantityMicros: number;
          unitCostMinor: number;
          totalCostMinor?: number;
        }>
      ).map((l, i) => {
        const item = inventoryEntries.find((x) => x.id === l.inventoryItemId)!;
        const factor = item.purchaseUnits.find(
          (u) => u.label === l.purchaseUnitLabel,
        )!.baseMicrosPerPurchaseUnit;
        return {
          id: id + '-' + i,
          inventoryItemId: l.inventoryItemId,
          itemName: item.name,
          unitLabel: item.unitLabel,
          purchaseUnitLabel: l.purchaseUnitLabel,
          baseMicrosPerPurchaseUnit: factor,
          quantityMicros: l.quantityMicros,
          baseQuantityMicros: (l.quantityMicros * factor) / 1000000,
          unitCostMinor: l.unitCostMinor,
          baseUnitCostMinor:
            l.totalCostMinor === undefined
              ? (l.unitCostMinor * 1000000) / factor
              : (l.totalCostMinor * 1000000 * 1000000) / (l.quantityMicros * factor),
          totalMinor:
            l.totalCostMinor ?? Math.round((l.quantityMicros * l.unitCostMinor) / 1000000),
        };
      });
      const total = lines.reduce((v, l) => v + l.totalMinor, 0),
        paid = Number(body.paidAmountMinor);
      purchases = [
        {
          ...purchase(id, 'PUR-101', '2026-12-27T10:00:00Z', total, paid),
          lines,
          totalMinor: total,
          supplierId: body.supplierId as string | null,
          supplierName: suppliers.find((s) => s.id === body.supplierId)?.name ?? null,
          paidMinor: paid,
          outstandingMinor: total - paid,
          note: body.note as string | null,
        },
        ...purchases,
      ];
      result = { ok: true, purchaseId: id };
      results.set(key, result);
      if (opts.loseFirstCreate && !lost) {
        lost = true;
        await r.abort('failed');
        return;
      }
    } else if (body.type === 'purchase.pay') {
      purchases = purchases.map((p) =>
        p.id === body.purchaseId
          ? {
              ...p,
              paidMinor: (p.paidMinor ?? 0) + Number(body.amountMinor),
              outstandingMinor: (p.outstandingMinor ?? 0) - Number(body.amountMinor),
              payments: [
                ...p.payments,
                {
                  id: 'payment2',
                  amountMinor: Number(body.amountMinor),
                  paidFrom: body.paidFrom as 'CASH' | 'OTHER',
                  actorName: 'Ahmed Owner',
                  createdAt: '2026-12-26T11:00:00Z',
                },
              ],
            }
          : p,
      );
      result = { ok: true, purchaseId: body.purchaseId };
    } else if (body.type === 'purchase.return') {
      purchases = purchases.map((p) => {
        if (p.id !== body.purchaseId) return p;
        const quantities = body.lines as Array<{ lineId: string; quantityMicros: number }>;
        const rows = quantities.map((q) => {
          const l = p.lines.find((line) => line.id === q.lineId)!;
          return {
            ...q,
            totalMinor:
              Math.round(
                (((l.returnedQuantityMicros ?? 0) + q.quantityMicros) * l.unitCostMinor) / 1000000,
              ) - Math.round(((l.returnedQuantityMicros ?? 0) * l.unitCostMinor) / 1000000),
          };
        });
        const totalMinor = rows.reduce((sum, row) => sum + row.totalMinor, 0);
        const refundMinor = Math.max(0, totalMinor - (p.outstandingMinor ?? 0));
        return {
          ...p,
          returnedMinor: (p.returnedMinor ?? 0) + totalMinor,
          paidMinor: (p.paidMinor ?? 0) - refundMinor,
          outstandingMinor: Math.max(0, (p.outstandingMinor ?? 0) - totalMinor),
          lines: p.lines.map((l) => ({
            ...l,
            returnedQuantityMicros:
              (l.returnedQuantityMicros ?? 0) +
              (quantities.find((q) => q.lineId === l.id)?.quantityMicros ?? 0),
          })),
          returns: [
            ...(p.returns ?? []),
            {
              id: 'return1',
              createdAt: '2026-12-26T11:00:00Z',
              actorName: 'Ahmed Owner',
              reason: String(body.reason),
              totalMinor,
              refundMinor,
              refundFrom: body.refundFrom as 'CASH' | 'OTHER' | null,
              lines: rows,
            },
          ],
        };
      });
      result = { ok: true, purchaseId: body.purchaseId };
    } else if (body.type === 'purchase.cancel') {
      if (opts.cancelConflict) {
        await r.fulfill({ status: 409, json: { ok: false, code: 'insufficient_stock' } });
        return;
      }
      purchases = purchases.map((p) =>
        p.id === body.purchaseId
          ? {
              ...p,
              status: 'CANCELLED',
              outstandingMinor: 0,
              cancelledAt: '2026-12-26T11:30:00Z',
              cancelledByName: 'Ahmed Owner',
              cancelReason: String(body.reason),
            }
          : p,
      );
      result = { ok: true, purchaseId: body.purchaseId };
    } else if (body.type === 'supplier.create') {
      const id = '77777777-7777-4777-8777-777777777777';
      suppliers = [
        ...suppliers,
        {
          id,
          businessId,
          name: String(body.name),
          contactName: body.contactName as string | null,
          phone: body.phone as string | null,
          email: null,
          active: true,
          version: 1,
        },
      ];
      result = { ok: true, supplierId: id };
    } else if (body.type === 'supplier.update') {
      suppliers = suppliers.map((s) =>
        s.id === body.supplierId
          ? { ...s, ...(body.payload as object), version: (s.version ?? 0) + 1 }
          : s,
      );
    } else if (body.type === 'supplier.archive') {
      suppliers = suppliers.map((s) => (s.id === body.supplierId ? { ...s, active: false } : s));
    } else throw Error('Obsolete purchasing command sent: ' + body.type);
    results.set(key, result);
    await r.fulfill({ json: result });
  });
  return { commands, inventoryEntries };
}
async function openPurchase(page: Page, ref = 'PUR-100') {
  await page.goto('/purchasing');
  await page.getByRole('button', { name: new RegExp(ref) }).click();
  await expect(page.getByRole('region', { name: 'Purchase detail' })).toBeVisible();
}
async function choosePurchaseField(page: Page, form: Locator, name: string, choice: string) {
  await form.getByRole('button', { name, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Choose ${name.toLowerCase()}`, exact: true });
  await dialog.getByRole('button', { name: choice, exact: true }).click();
}
async function fillPurchase(page: Page) {
  await page.goto('/purchasing');
  await page.getByRole('button', { name: 'Record purchase', exact: true }).click();
  const form = page.getByRole('region', { name: 'Record purchase' });
  await choosePurchaseField(page, form, 'Inventory item 1', 'Beef');
  await form.getByLabel('Unit 1', { exact: true }).selectOption('g');
  await form.getByLabel('Quantity 1').fill('500');
  await form.getByLabel('Unit price 1').fill('0.30');
  await form.getByRole('button', { name: 'Add another item' }).click();
  await choosePurchaseField(page, form, 'Inventory item 2', 'Garlic sauce');
  await form.getByLabel('Quantity 2').fill('1');
  await form.getByLabel('Unit price 2').fill('80');
  await form.getByRole('button', { name: 'Cash from till' }).click();
  return form;
}

test('new inventory item from a purchase returns directly to the purchase with its canonical unit, without packaging', async ({
  page,
}) => {
  const { commands, inventoryEntries } = await mockDirect(page);
  const createdId = '77777777-1111-4111-8111-777777777777';
  const inventoryCommands: Command[] = [];
  await page.route('**/api/admin/inventory**', async (route) => {
    if (route.request().method() === 'POST') {
      const command = route.request().postDataJSON() as Command;
      expect(command.type).toBe('item.create');
      inventoryCommands.push(command);
      inventoryEntries.push({
        id: createdId,
        name: 'Paper sheets',
        unitLabel: 'sheet',
        purchaseUnits: [{ label: 'sheet', baseMicrosPerPurchaseUnit: 1000000 }],
      });
      await route.fulfill({ json: { ok: true, entityId: createdId, version: 1 } });
      return;
    }
    await route.fulfill({
      json: {
        shopId,
        reasonCodes: [],
        items: inventoryEntries.map((item) => ({
          id: item.id,
          name: item.name,
          unitLabel: item.unitLabel,
          trackingMode: 'BULK_MANUAL',
          active: true,
          onHandMicros: 0,
          reservedMicros: 0,
          availableMicros: 0,
          weightedUnitCostMinor: 0,
          definitionVersion: 1,
          lowStockThresholdMicros: null,
          conversions: [],
        })),
      },
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/purchasing');
  await page.getByRole('button', { name: 'Record purchase', exact: true }).click();
  await page.getByRole('button', { name: 'New inventory item' }).click();
  const editor = page.getByRole('region', { name: 'Add inventory item' });
  await editor.getByLabel('Item name').fill('Paper sheets');
  await editor.getByLabel('Inventory unit', { exact: true }).selectOption('sheet');
  await editor.getByRole('button', { name: 'Create inventory item' }).click();
  const form = page.getByRole('region', { name: 'Record purchase' });
  await expect(form.getByRole('button', { name: 'Inventory item 1', exact: true })).toContainText(
    'Paper sheets',
  );
  await expect(form.getByLabel('Unit 1', { exact: true })).toHaveValue('sheet');
  await expect(form.getByLabel('Quantity 1')).toHaveValue('');
  await expect(form.getByLabel('Unit price 1')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Add packaging' })).toHaveCount(0);
  expect(inventoryCommands).toHaveLength(1);
  expect(commands).toHaveLength(0);
});

test('direct purchase posts multi-line exact units once, no PO steps', async ({ page }, info) => {
  const fixture = await mockDirect(page);
  const form = await fillPurchase(page);
  await expect(form.locator('.direct-purchase-total')).toContainText('EGP 230.00');
  await expect(page.getByText('Mark ordered', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Expected delivery', { exact: true })).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath('purchase-record-desktop.png'),
    animations: 'disabled',
  });
  await form.getByRole('button', { name: 'Save purchase' }).click();
  await expect(
    page.getByRole('region', { name: 'Purchase detail' }).getByText('PUR-101', { exact: true }),
  ).toBeVisible();
  expect(fixture.commands).toHaveLength(1);
  expect(fixture.commands[0]).toMatchObject({
    type: 'purchase.create',
    supplierId: null,
    paidAmountMinor: 23000,
    paidFrom: 'CASH',
    lines: [
      {
        inventoryItemId: beefId,
        purchaseUnitLabel: 'g',
        quantityMicros: 500000000,
        unitCostMinor: 30,
      },
      {
        inventoryItemId: sauceId,
        purchaseUnitLabel: 'L',
        quantityMicros: 1000000,
        unitCostMinor: 8000,
      },
    ],
  });
});

test('editable price and total preserve the last edited basis and exact purchase cost', async ({
  page,
}) => {
  const fixture = await mockDirect(page);
  await page.goto('/purchasing');
  await page.getByRole('button', { name: 'Record purchase', exact: true }).click();
  const form = page.getByRole('region', { name: 'Record purchase' });
  await choosePurchaseField(page, form, 'Inventory item 1', 'Beef');
  const quantity = form.getByLabel('Quantity 1');
  const unit = form.getByLabel('Unit price 1');
  const total = form.getByLabel('Total cost 1 (EGP)');
  await quantity.fill('3');
  await total.fill('100');
  await expect(unit).toHaveValue('33.33');
  await quantity.fill('4');
  await expect(unit).toHaveValue('25.00');
  await expect(total).toHaveValue('100');
  await unit.fill('26.25');
  await expect(total).toHaveValue('105.00');
  await quantity.fill('3');
  await expect(total).toHaveValue('78.75');
  await total.fill('100');
  await expect(unit).toHaveValue('33.33');
  await form.getByRole('button', { name: 'Cash from till' }).click();
  await form.getByRole('button', { name: 'Save purchase' }).click();
  await expect(
    page.getByRole('region', { name: 'Purchase detail' }).getByText('PUR-101', { exact: true }),
  ).toBeVisible();
  expect(fixture.commands[0]).toMatchObject({
    type: 'purchase.create',
    lines: [{ quantityMicros: 3000000, unitCostMinor: 3333, totalCostMinor: 10000 }],
    paidAmountMinor: 10000,
  });
});

test('owner can use credit only with supplier then pay part or all without adding stock', async ({
  page,
}) => {
  const fixture = await mockDirect(page);
  await page.goto('/purchasing');
  await page.getByRole('button', { name: 'Record purchase', exact: true }).click();
  const form = page.getByRole('region', { name: 'Record purchase' });
  await choosePurchaseField(page, form, 'Inventory item 1', 'Beef');
  await form.getByLabel('Quantity 1').fill('1');
  await form.getByLabel('Unit price 1').fill('1000');
  await form.getByRole('button', { name: 'Partial payment' }).click();
  await form.getByLabel('Paid now (EGP)').fill('400');
  await form.getByRole('button', { name: 'Other / outside till' }).click();
  await form.getByRole('button', { name: 'Save purchase' }).click();
  await expect(form.getByRole('alert')).toContainText('Select a supplier');
  expect(fixture.commands).toHaveLength(0);
  await choosePurchaseField(page, form, 'Supplier', 'Prime Foods');
  await form.getByRole('button', { name: 'Save purchase' }).click();
  await expect(
    page.getByRole('region', { name: 'Purchase detail' }).getByText('PUR-101', { exact: true }),
  ).toBeVisible();
  expect(fixture.commands[0]).toMatchObject({
    type: 'purchase.create',
    paidAmountMinor: 40000,
    supplierId,
  });
  await page.getByRole('button', { name: 'Record payment' }).click();
  const dialog = page.getByRole('dialog', { name: 'Record payment' });
  await expect(dialog.getByLabel('Amount (EGP)')).toHaveValue('600.00');
  await dialog.getByLabel('Amount (EGP)').fill('200');
  await dialog.getByRole('button', { name: 'Other / outside till' }).click();
  await dialog.getByRole('button', { name: 'Save payment' }).click();
  await expect(dialog).toBeHidden();
  expect(fixture.commands[1]).toMatchObject({
    type: 'purchase.pay',
    purchaseId: '66666666-6666-4666-8666-666666666666',
    amountMinor: 20000,
    paidFrom: 'OTHER',
  });
  expect(fixture.commands[1]).not.toHaveProperty('lines');
});

test('cancel reverses through dedicated command and keeps the record with actor, reason and date', async ({
  page,
}, info) => {
  const f = await mockDirect(page);
  await openPurchase(page);
  await page.getByRole('button', { name: 'Cancel purchase' }).click();
  const dialog = page.getByRole('dialog', { name: 'Cancel purchase' });
  await expect(dialog.getByRole('button', { name: 'Confirm cancellation' })).toBeDisabled();
  await dialog.getByLabel('Cancellation reason').fill('Wrong entry');
  await dialog.getByRole('button', { name: 'Confirm cancellation' }).click();
  await expect(dialog).toBeHidden();
  const detail = page.getByRole('region', { name: 'Purchase detail' });
  await expect(detail.getByRole('status')).toContainText('Wrong entry');
  await expect(detail.getByRole('status')).toContainText('Ahmed Owner');
  await expect(detail.getByRole('button', { name: 'Record payment' })).toHaveCount(0);
  await expect(page.locator('.direct-purchase-row').filter({ hasText: 'PUR-100' })).toContainText(
    'Cancelled',
  );
  expect(f.commands[0]).toMatchObject({
    type: 'purchase.cancel',
    purchaseId: p1,
    reason: 'Wrong entry',
  });
  await page.screenshot({ path: info.outputPath('purchase-cancelled-history.png') });
});

test('cancellation conflict preserves record and reason', async ({ page }) => {
  await mockDirect(page, { cancelConflict: true });
  await openPurchase(page);
  await page.getByRole('button', { name: 'Cancel purchase' }).click();
  const dialog = page.getByRole('dialog', { name: 'Cancel purchase' });
  await dialog.getByLabel('Cancellation reason').fill('Wrong entry');
  await dialog.getByRole('button', { name: 'Confirm cancellation' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Cannot cancel');
  await expect(dialog.getByLabel('Cancellation reason')).toHaveValue('Wrong entry');
});

test('lost purchase response preserves typed input and same command ID', async ({ page }) => {
  const f = await mockDirect(page, { loseFirstCreate: true });
  const form = await fillPurchase(page);
  await form.getByRole('button', { name: 'Save purchase' }).click();
  await expect(form.getByRole('alert')).toContainText('not confirmed');
  await expect(form.getByLabel('Quantity 1')).toHaveValue('500');
  await form.getByRole('button', { name: 'Save purchase' }).click();
  await expect(
    page.getByRole('region', { name: 'Purchase detail' }).getByText('PUR-101', { exact: true }),
  ).toBeVisible();
  expect(f.commands).toHaveLength(2);
  expect(f.commands[0]?.commandId).toBe(f.commands[1]?.commandId);
});

test('clicking item reveals normalized item price and legacy receipts', async ({ page }, info) => {
  await mockDirect(page);
  await openPurchase(page);
  await page.getByRole('button', { name: /Beef.*Purchase history/ }).click();
  const history = page.getByRole('region', { name: 'Purchase history' });
  await expect(history.getByText('+10%', { exact: true })).toBeVisible();
  await expect(history.getByText('Legacy receipt')).toBeVisible();
  await page.screenshot({ path: info.outputPath('purchase-item-price-history.png') });
});

test('legacy history is read-only and payment remains unknown', async ({ page }) => {
  await mockDirect(page);
  await openPurchase(page, 'OLD-001');
  const detail = page.getByRole('region', { name: 'Purchase detail' });
  await expect(detail.getByText('Payment unknown')).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Record payment' })).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Cancel purchase' })).toHaveCount(0);
});

test('non-owner cannot create on credit, settle or cancel', async ({ page }) => {
  await mockDirect(page, { role: 'ADMIN' });
  await openPurchase(page);
  await expect(page.getByRole('button', { name: 'Record payment' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancel purchase' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Record purchase', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Partial payment' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Unpaid' })).toHaveCount(0);
});

test('contacts add/edit/delete keep meaningful outstanding and do not expose archive', async ({
  page,
}, info) => {
  const f = await mockDirect(page);
  await page.goto('/purchasing');
  await page.getByRole('tab', { name: 'Contacts' }).click();
  await expect(page.getByRole('button', { name: /Prime Foods/ })).toContainText('EGP 230.00');
  await page.screenshot({ path: info.outputPath('purchase-contacts-directory.png') });
  await page.getByRole('button', { name: /Prime Foods/ }).click();
  const contactPanel = page.getByRole('complementary', { name: 'Contact details' });
  await expect(contactPanel).toBeVisible();
  const topbar = (await page.locator('.admin-topbar').boundingBox())!;
  const contactBounds = (await contactPanel.boundingBox())!;
  expect(contactBounds.y).toBeCloseTo(topbar.y + topbar.height, 0);
  expect(contactBounds.y + contactBounds.height).toBeCloseTo(page.viewportSize()!.height, 0);
  await page.screenshot({ path: info.outputPath('purchase-contacts-fullheight.png') });

  await page.getByRole('button', { name: 'Add contact' }).click();
  await page.getByLabel('Shop name').fill('Local Market');
  await page.getByLabel('Contact name').fill('Nour');
  await page.getByLabel('Phone').fill('01000000000');
  await page.getByRole('button', { name: 'Save contact' }).click();
  await page.getByRole('button', { name: /Local Market/ }).click();
  await page.getByRole('button', { name: 'Edit contact' }).click();
  await page.getByLabel('Phone').fill('01100000000');
  await page.getByRole('button', { name: 'Save contact' }).click();
  await expect(page.getByText('01100000000', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Delete contact' }).click();
  await page
    .getByRole('dialog', { name: 'Delete contact?' })
    .getByRole('button', { name: 'Delete contact' })
    .click();
  await expect(page.getByRole('button', { name: /Local Market/ })).toHaveCount(0);
  expect(f.commands.map((c) => c.type)).toEqual([
    'supplier.create',
    'supplier.update',
    'supplier.archive',
  ]);
  await expect(page.getByText('Archive supplier')).toHaveCount(0);
});

test('pagination loads older records and direct-link opens exact older purchase', async ({
  page,
}) => {
  await mockDirect(page, { paginate: true });
  await page.goto('/purchasing');
  await expect(page.getByRole('button', { name: /PUR-100/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /PUR-099/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Load earlier purchases' }).click();
  await expect(page.getByRole('button', { name: /PUR-099/ })).toBeVisible();
  await page.goto('/purchasing/' + legacyId);
  await expect(
    page.getByRole('region', { name: 'Purchase detail' }).getByText('OLD-001', { exact: true }),
  ).toBeVisible();
});

for (const width of [360, 390, 768, 1440]) {
  test(`direct purchasing rendered layout at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 960 });
    await mockDirect(page);
    await page.goto('/purchasing');
    await expect(page.getByRole('heading', { name: 'Purchasing' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: info.outputPath(`purchase-list-${width}.png`) });
    await page.getByRole('button', { name: /PUR-100/ }).click();
    await expect(page.getByRole('region', { name: 'Purchase detail' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: info.outputPath(`purchase-detail-${width}.png`) });
  });
}

test('desktop collapse retains purchase tabs and restores the open detail', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await mockDirect(page);
  await openPurchase(page);
  const list = page.getByRole('region', { name: 'Purchases', exact: true });
  await list.getByRole('button', { name: /PUR-099/ }).click();
  const panel = page.getByRole('complementary', { name: 'Purchase details' });
  await expect(panel.getByRole('tab', { name: 'PUR-100' })).toBeVisible();
  await panel.getByRole('button', { name: 'Collapse purchase details' }).click();
  await expect(panel.getByRole('tab', { name: 'PUR-099' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('purchases-collapsed.png') });
  await panel.getByRole('button', { name: 'Reopen purchase details' }).click();
  await expect(
    panel.getByRole('region', { name: 'Purchase detail' }).getByText('PUR-099', { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath('purchases-reopened.png') });
});

test('owner records a real partial supplier return, debt first, refund second, no cancellation afterwards', async ({
  page,
}, info) => {
  const fixture = await mockDirect(page);
  await openPurchase(page);
  await page.getByRole('button', { name: 'Return items' }).click();
  const dialog = page.getByRole('dialog', { name: 'Return items' });
  await dialog.getByLabel('Return quantity for Beef').fill('1.01');
  await dialog.getByLabel('Reason').fill('Supplier took back damaged item');
  await expect(dialog.getByRole('button', { name: 'Record return' })).toBeDisabled();
  await dialog.getByLabel('Return quantity for Beef').fill('0.8');
  await expect(dialog.getByText('EGP 264.00')).toBeVisible();
  await expect(dialog.getByText('EGP 34.00')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Record return' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Other / outside till' }).click();
  await page.screenshot({ path: info.outputPath('purchase-return-preview.png') });
  await dialog.getByRole('button', { name: 'Record return' }).click();
  await expect(dialog).toBeHidden();
  const detail = page.getByRole('region', { name: 'Purchase detail' });
  await expect(detail.getByRole('region', { name: 'Return history' })).toContainText(
    'Supplier took back damaged item',
  );
  await expect(detail.getByText('Returned 0.8 kg')).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Cancel purchase' })).toHaveCount(0);
  expect(fixture.commands[0]).toMatchObject({
    type: 'purchase.return',
    purchaseId: p1,
    lines: [{ lineId: p1 + '-line', quantityMicros: 800000 }],
    refundFrom: 'OTHER',
  });
});

test('removing an unsaved purchase line can be undone without any server writes', async ({
  page,
}) => {
  const f = await mockDirect(page);
  const form = await fillPurchase(page);
  await form.getByRole('button', { name: 'Remove item 2' }).click();
  await expect(form.locator('.direct-purchase-total')).toContainText('EGP 150.00');
  await form.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(form.getByRole('button', { name: 'Inventory item 2', exact: true })).toContainText(
    'Garlic sauce',
  );
  await expect(form.getByLabel('Unit price 2')).toHaveValue('80');
  await expect(form.locator('.direct-purchase-total')).toContainText('EGP 230.00');
  expect(f.commands).toHaveLength(0);
});

test('unsaved supplier contact cannot disappear when switching tabs without confirmation', async ({
  page,
}) => {
  const f = await mockDirect(page);
  await page.goto('/purchasing');
  await page.getByRole('tab', { name: 'Contacts' }).click();
  await page.getByRole('button', { name: 'Add contact' }).click();
  await page.getByLabel('Shop name').fill('Unsaved market');
  page.once('dialog', (dialog) => void dialog.dismiss());
  await page.getByRole('tab', { name: 'Purchases' }).click();
  await expect(page.getByLabel('Shop name')).toHaveValue('Unsaved market');
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('tab', { name: 'Purchases' }).click();
  await expect(page.getByRole('tab', { name: 'Purchases' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(f.commands).toHaveLength(0);
});

test('earlier history fetch failure preserves loaded purchase rows and supports retry', async ({
  page,
}) => {
  await mockDirect(page, { paginate: true });
  let failEarlier = true;
  await page.route('**/api/admin/purchasing?**', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (failEarlier && Number(params.get('offset')) > 0) {
      return route.fulfill({ status: 503, json: { code: 'temporarily_unavailable' } });
    }
    return route.fallback();
  });
  await page.goto('/purchasing');
  await expect(page.getByRole('button', { name: /PUR-100/ })).toBeVisible();
  await page.getByRole('button', { name: 'Load earlier purchases' }).click();
  await expect(page.getByRole('alert')).toContainText('Earlier purchases could not load');
  await expect(page.getByRole('button', { name: /PUR-100/ })).toBeVisible();
  failEarlier = false;
  await page.getByRole('button', { name: 'Load earlier purchases' }).click();
  await expect(page.getByRole('button', { name: /PUR-099/ })).toBeVisible();
});

test('Purchasing uses shared actionable KPI cards with stable totals and exact matching records', async ({
  page,
}) => {
  await mockDirect(page);
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 360, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto('/purchasing');
    const metrics = page.getByLabel('Purchasing summary');
    await expect(metrics).toBeVisible();
    const recorded = metrics.getByRole('button', { name: /Recorded purchases/ });
    const value = metrics.getByRole('button', { name: /Purchase value/ });
    const outstanding = metrics.getByRole('button', { name: /Outstanding/i });
    await expect(metrics).toContainText('EGP 900.00');
    await expect(metrics).toContainText('EGP 230.00');
    const dueCard = outstanding.locator('../..');
    const dueAmount = await dueCard.locator('dd').boundingBox();
    expect(dueAmount).not.toBeNull();
    await page.mouse.click(
      dueAmount!.x + dueAmount!.width / 2,
      dueAmount!.y + dueAmount!.height / 2,
    );
    await expect(outstanding).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: /PUR-100/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /PUR-099/ })).toHaveCount(0);
    await expect(metrics).toContainText('EGP 900.00');
    await recorded.click();
    await expect(recorded).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: /PUR-099/ })).toBeVisible();
    await value.click();
    const detail = page.getByRole('complementary', { name: 'Purchase details' });
    await expect(detail.getByRole('heading', { name: 'Purchase value' })).toBeVisible();
    await expect(detail).toContainText('EGP 900.00');
    await expect(detail.getByText('Net purchase value', { exact: true })).toBeVisible();
    await expect(detail.getByText('Supplier returns', { exact: true })).toBeVisible();
    await expect(
      page.getByText('Record purchases, track prices and settle supplier balances.', {
        exact: true,
      }),
    ).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
});

test('Purchase value inspector can be reopened directly without requesting a pretend receipt ID', async ({
  page,
}) => {
  await mockDirect(page);
  const invalidDetailReads: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/admin/purchasing?')) {
      const id = new URL(request.url()).searchParams.get('purchaseId');
      if (id === 'purchase-value') invalidDetailReads.push(id);
    }
  });
  await page.goto('/purchasing/purchase-value');
  const detail = page.getByRole('complementary', { name: 'Purchase details' });
  await expect(detail.getByRole('heading', { name: 'Purchase value' })).toBeVisible();
  await expect(detail.getByText('Net purchase value', { exact: true })).toBeVisible();
  expect(invalidDetailReads).toHaveLength(0);
  await detail.getByRole('button', { name: 'View recorded purchases' }).click();
  await expect(
    page.getByLabel('Purchasing summary').getByRole('button', { name: /Recorded purchases/ }),
  ).toHaveAttribute('aria-pressed', 'true');
});

test('mobile purchase directory keeps search and records visible with counted advanced filter disclosure', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 360, height: 844 });
  await mockDirect(page);
  await page.goto('/purchasing');
  const search = page.getByRole('searchbox', { name: 'Search purchases' });
  const filter = page.getByRole('button', { name: 'Filters', exact: true });
  await expect(search).toBeVisible();
  await expect(filter).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('combobox', { name: 'Payment status', exact: true })).toBeHidden();
  const first = page.locator('.direct-purchase-row').first();
  await expect(first).toBeInViewport({ ratio: 0.25 });
  const firstMetric = page.locator('.direct-purchase-metrics dd').first();
  expect(
    await firstMetric.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
  ).toBeGreaterThanOrEqual(18);
  await page.screenshot({ path: info.outputPath('purchase-mobile-priority.png') });
  await filter.click();
  await expect(page.getByRole('combobox', { name: 'Payment status', exact: true })).toBeVisible();
  const dialog = page.getByRole('dialog', { name: 'Purchase filters' });
  const fields = await dialog.locator('label.admin-field').all();
  for (let index = 1; index < fields.length; index++) {
    const previous = (await fields[index - 1]!.boundingBox())!;
    const current = (await fields[index]!.boundingBox())!;
    expect(current.y - (previous.y + previous.height)).toBeGreaterThanOrEqual(12);
  }
  await page.screenshot({ path: info.outputPath('purchase-mobile-filters.png') });
  await page.setViewportSize({ width: 360, height: 430 });
  const apply = (await dialog.getByRole('button', { name: 'Apply filters' }).boundingBox())!;
  expect(apply.y + apply.height).toBeLessThanOrEqual(430);
  await page.screenshot({ path: info.outputPath('purchase-mobile-filters-short.png') });
  await page.setViewportSize({ width: 360, height: 844 });
  await page.getByRole('combobox', { name: 'Payment status', exact: true }).selectOption('due');
  await page.getByLabel('From', { exact: true }).fill('2026-01-01');
  await page.getByLabel('To', { exact: true }).fill('2026-12-31');
  const counted = page.getByRole('button', { name: 'Filters (2)', exact: true });
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(counted).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('combobox', { name: 'Payment status', exact: true })).toBeHidden();
  await expect(counted).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByRole('button', { name: 'Filters', exact: true })).toBeVisible();
  await search.fill('PUR-100');
  await expect(page.getByRole('button', { name: /PUR-100/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /PUR-099/ })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test('purchase editor has one primary task and visible save footer with strong form boundaries', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockDirect(page);
  await page.goto('/purchasing');
  await page.getByRole('button', { name: 'Record purchase', exact: true }).click();
  const form = page.getByRole('region', { name: 'Record purchase' });
  await expect(form).toBeVisible();
  await expect(
    page.locator('.admin-page__primary-action .direct-record-button.admin-primary-button'),
  ).toHaveCount(0);
  const select = form.getByRole('button', { name: 'Inventory item 1', exact: true });
  const borders = await select.evaluate((el) => {
    const input = getComputedStyle(el);
    const ref = document.createElement('span');
    ref.style.borderColor = 'var(--tux-border-strong)';
    el.parentElement!.append(ref);
    const expected = getComputedStyle(ref).borderColor;
    ref.remove();
    return { actual: input.borderColor, expected };
  });
  expect(borders.actual).toBe(borders.expected);
  await expect(form.getByRole('button', { name: 'Save purchase' })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('purchase-editor-persistent-footer.png') });
});

test('a dirty purchase draft survives moving the same inspector between desktop, rail and mobile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const f = await mockDirect(page);
  const form = await fillPurchase(page);
  const panel = page.getByRole('complementary', { name: 'Purchase details' });
  await expect(panel).toBeVisible();
  expect(await panel.evaluate((node) => !!node.closest('.admin-shell__dock'))).toBe(true);
  await panel.getByRole('button', { name: 'Collapse purchase details' }).click();
  await panel.getByRole('button', { name: 'Reopen purchase details' }).click();
  await expect(form.getByLabel('Quantity 1')).toHaveValue('500');
  const field = form.getByLabel('Unit price 2');
  await field.fill('81');
  await field.focus();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(form).toBeVisible();
  await expect(field).toHaveValue('81');
  expect(await panel.evaluate((node) => !!node.closest('.admin-shell__dock'))).toBe(false);
  await expect(form.getByRole('button', { name: 'Inventory item 2', exact: true })).toContainText(
    'Garlic sauce',
  );
  await expect(field).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(panel.getByRole('button', { name: 'Collapse purchase details' })).toBeVisible();
  await expect(field).toHaveValue('81');
  await expect(form.getByLabel('Quantity 1')).toHaveValue('500');
  expect(f.commands).toHaveLength(0);
});

test('desktop purchase detail decision bar stays at the bottom of the full-height inspector in both themes', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockDirect(page);
  await openPurchase(page);
  const panel = page.getByRole('complementary', { name: 'Purchase details' });
  const actions = page.locator('.direct-detail-actions');
  await expect(actions).toBeVisible();
  expect((await actions.boundingBox())!.y + (await actions.boundingBox())!.height).toBeCloseTo(
    (await panel.boundingBox())!.y + (await panel.boundingBox())!.height,
    0,
  );
  await page.screenshot({ path: info.outputPath('purchase-fullheight-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(actions).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('purchase-fullheight-dark.png') });
});

// Matched historical data across baseline and redesign. Identical route and normal viewport.
for (const width of [360, 390]) {
  test(`mobile purchasing anchor evidence at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await mockDirect(page, { representative: true });
    const started = Date.now();
    await page.goto('/purchasing');
    const rows = page.locator('.direct-purchase-row');
    await expect(rows).toHaveCount(7);
    const usefulMs = Date.now() - started;
    await page.getByRole('heading', { name: 'Purchasing' }).scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollTo(0, 0));
    const actual = await rows.evaluateAll((elements) => {
      const nav = document.querySelector('.admin-mobile-tabs')?.getBoundingClientRect();
      const bottom = nav?.top ?? innerHeight;
      return {
        complete: elements.filter((e) => {
          const r = e.getBoundingClientRect();
          return r.top >= 0 && r.bottom <= bottom;
        }).length,
        firstTop: elements[0]?.getBoundingClientRect().top,
        bottom,
        scrollWidth: document.documentElement.scrollWidth,
      };
    });
    console.log(JSON.stringify({ width, usefulMs, ...actual }));
    expect(actual.scrollWidth).toBeLessThanOrEqual(width);
    expect(actual.complete).toBeGreaterThanOrEqual(3);
    await expect(page.getByText(/7 matching records.*1 cancelled/)).toBeVisible();
    await page.screenshot({
      path: info.outputPath(`purchasing-${width}-top.png`),
      animations: 'disabled',
    });
    await rows.nth(3).evaluate((node) => node.scrollIntoView({ block: 'center' }));
    await page.screenshot({
      path: info.outputPath(`purchasing-${width}-middle.png`),
      animations: 'disabled',
    });
    await rows.last().evaluate((node) => node.scrollIntoView({ block: 'end' }));
    await page.screenshot({
      path: info.outputPath(`purchasing-${width}-bottom.png`),
      animations: 'disabled',
    });
  });
}

// Focused design evidence: synthetic data, native viewport screenshot (not full-page stitching).
test('visual redesign audit 390x844', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockDirect(page, { representative: true });
  await page.goto('/purchasing');
  await expect(page.getByRole('button', { name: /PUR-100/ })).toBeVisible();
  await captureAdminSequence(page, info, 'purchase-list');
  await page.getByRole('button', { name: /PUR-100/ }).click();
  await expect(page.getByRole('region', { name: 'Purchase detail' })).toBeVisible();
  await captureAdminSequence(page, info, 'purchase-detail');
  await page.goto('/purchasing');
  await page.getByRole('tab', { name: 'Contacts', exact: true }).click();
  await expect(page.getByText('Prime Foods', { exact: true })).toBeVisible();
  await captureAdminSequence(page, info, 'contacts');
  await page.goto('/purchasing');
  await page.getByRole('button', { name: 'Record purchase', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save purchase' })).toBeVisible();
  await captureAdminSequence(page, info, 'purchase-form');
});

for (const viewport of [
  { width: 320, height: 640 },
  { width: 390, height: 844 },
]) {
  test(`purchasing title action reflow and intact large amounts at ${viewport.width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize(viewport);
    await mockDirect(page, { longAmounts: true });
    await page.goto('/purchasing');
    await expect(page.getByRole('heading', { name: 'Purchasing' })).toBeVisible();
    if (viewport.width === 390)
      await page.addStyleTag({ content: 'html {font-size:200% !important}' });
    const title = await page.getByRole('heading', { name: 'Purchasing' }).boundingBox();
    const action = await page
      .getByRole('button', { name: 'Record purchase', exact: true })
      .boundingBox();
    expect(title && action).toBeTruthy();
    expect(
      title!.x + title!.width <= action!.x + 1 || title!.y + title!.height <= action!.y + 1,
    ).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      viewport.width,
    );
    const tabs = page.getByRole('tablist', { name: 'Purchasing sections' });
    const tabBounds = (await tabs.boundingBox())!;
    for (const tab of await tabs.getByRole('tab').all()) {
      const bounds = (await tab.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(tabBounds.x - 1);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(
        Math.min(tabBounds.x + tabBounds.width, viewport.width) + 1,
      );
      expect(bounds.height).toBeGreaterThanOrEqual(44);
    }
    const feature = page.locator('.admin-metric-strip__tile[data-featured="true"] dd');
    await expect(feature).toContainText('EGP 21,475,406.47');
    const digits = await feature.evaluate((node) => {
      const text = node.firstChild!;
      const range = document.createRange();
      const start = text.textContent!.indexOf('21,475');
      range.setStart(text, start);
      range.setEnd(text, text.textContent!.length);
      return Array.from(range.getClientRects()).map((r) => r.y);
    });
    expect(new Set(digits).size).toBe(1);
    const record = page.locator('.direct-purchase-row__record').first();
    expect((await record.boundingBox())!.width).toBeGreaterThanOrEqual(200);
    await captureAdminSequence(page, info, 'purchase-reflow');
  });
}

test('mobile searchable purchase choices preserve exact IDs and existing draft through no matches', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await mockDirect(page, { longChoices: true });
  await page.goto('/purchasing');
  await page.getByRole('button', { name: 'Record purchase', exact: true }).click();
  const form = page.getByRole('region', { name: 'Record purchase' });
  await form.getByRole('button', { name: 'Supplier', exact: true }).click();
  const supplier = page.getByRole('dialog', { name: 'Choose supplier', exact: true });
  const supplierSearch = supplier.getByRole('searchbox');
  await expect(supplierSearch).toBeFocused();
  await supplierSearch.fill('not found');
  await expect(
    supplier.getByText('No matching choices. The current selection is unchanged.'),
  ).toBeVisible();
  await supplierSearch.fill('Supplier option 17');
  await supplier.getByRole('button', { name: 'Supplier option 17', exact: true }).click();
  await expect(form.getByRole('button', { name: 'Supplier', exact: true })).toContainText(
    'Supplier option 17',
  );
  await form.getByRole('button', { name: 'Inventory item 1', exact: true }).click();
  const items = page.getByRole('dialog', { name: 'Choose inventory item 1', exact: true });
  const search = items.getByRole('searchbox');
  await expect(search).toBeFocused();
  await page.setViewportSize({ width: 390, height: 430 });
  await search.fill('Ingredient option 19');
  await search.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: info.outputPath('purchase-search-keyboard-viewport.png'),
    animations: 'disabled',
  });
  await items.getByRole('button', { name: 'Ingredient option 19', exact: true }).click();
  await expect(form.getByRole('button', { name: 'Inventory item 1', exact: true })).toContainText(
    'Ingredient option 19',
  );
  await form.getByLabel('Quantity 1').fill('2');
  await form.getByLabel('Unit price 1').fill('15');
  await form.getByRole('button', { name: 'Inventory item 1', exact: true }).click();
  await search.fill('no result');
  await expect(
    items.getByText('No matching choices. The current selection is unchanged.'),
  ).toBeVisible();
  await items.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(form.getByLabel('Quantity 1')).toHaveValue('2');
  await expect(form.getByLabel('Unit price 1')).toHaveValue('15');
  await expect(form.getByRole('button', { name: 'Supplier', exact: true })).toContainText(
    'Supplier option 17',
  );
  await form.getByRole('button', { name: 'Cash from till' }).click();
  await form.getByRole('button', { name: 'Save purchase' }).click();
  await expect.poll(() => fixture.commands.length).toBe(1);
  expect(fixture.commands[0]).toMatchObject({
    supplierId: 'b0000000-0000-4000-8000-000000000017',
    lines: [
      {
        inventoryItemId: 'c0000000-0000-4000-8000-000000000019',
        quantityMicros: 2000000,
        unitCostMinor: 1500,
      },
    ],
  });
});

test('refinement purchasing narrow rows place full identity above amount then metadata', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await mockDirect(page, { longAmounts: true });
  await page.goto('/purchasing');
  const row = page.locator('.direct-purchase-row').first();
  await expect(row).toBeVisible();
  await captureAdminSequence(page, info, 'purchase-narrow');
  const name = row.locator('strong').first();
  const amount = row.locator('.direct-purchase-row__amount');
  const reference = row.getByText(/PUR-100/);
  const status = row.getByText('Unpaid', { exact: true });
  expect((await name.boundingBox())!.width).toBeGreaterThan(200);
  expect((await name.boundingBox())!.y).toBeLessThan((await amount.boundingBox())!.y);
  expect((await amount.boundingBox())!.y).toBeLessThan((await reference.boundingBox())!.y);
  expect((await status.boundingBox())!.y).toBeLessThan((await reference.boundingBox())!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
test('refinement one searchable field opens a single choice sheet and retains draft', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const f = await mockDirect(page, { longChoices: true });
  await page.goto('/purchasing');
  await page.getByRole('button', { name: 'Record purchase', exact: true }).click();
  const form = page.getByRole('region', { name: 'Record purchase' });
  await captureAdminSequence(page, info, 'purchase-choice-before');
  await expect(form.getByRole('button', { name: 'Search supplier choices' })).toHaveCount(0);
  await form.getByRole('button', { name: 'Supplier', exact: true }).click({ timeout: 1500 });
  const dialog = page.getByRole('dialog', { name: 'Choose supplier', exact: true });
  await expect(dialog.getByRole('searchbox')).toBeFocused();
  await dialog.getByRole('searchbox').fill('Supplier option 17');
  await dialog.getByRole('button', { name: 'Supplier option 17', exact: true }).click();
  await expect(form.getByRole('button', { name: 'Supplier', exact: true })).toContainText(
    'Supplier option 17',
  );
  await form.getByRole('button', { name: 'Inventory item 1', exact: true }).click();
  const items = page.getByRole('dialog', { name: 'Choose inventory item 1', exact: true });
  await items.getByRole('searchbox').fill('Ingredient option 19');
  await items.getByRole('button', { name: 'Ingredient option 19', exact: true }).click();
  await form.getByLabel('Quantity 1').fill('2');
  await form.getByLabel('Unit price 1').fill('15');
  await form.getByRole('button', { name: 'Inventory item 1', exact: true }).click();
  await items.getByRole('searchbox').fill('not found');
  await expect(
    items.getByText('No matching choices. The current selection is unchanged.'),
  ).toBeVisible();
  await items.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(form.getByLabel('Quantity 1')).toHaveValue('2');
  await expect(form.getByLabel('Unit price 1')).toHaveValue('15');
  await expect(form.getByRole('button', { name: 'Inventory item 1', exact: true })).toContainText(
    'Ingredient option 19',
  );
  expect(f.commands).toHaveLength(0);
});

test('refinement mobile long return form reserves the whole visible viewport and keeps confirmation safe', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const f = await mockDirect(page);
  await openPurchase(page);
  await page.getByRole('button', { name: 'Return items' }).click();
  const dialog = page.getByRole('dialog', { name: 'Return items' });
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(820);
  expect(box.y).toBeLessThanOrEqual(4);
  await dialog.getByLabel('Return quantity for Beef').fill('0.8');
  await dialog.getByLabel('Reason').fill('Returned to supplier');
  await expect(dialog.getByRole('button', { name: 'Record return' })).toBeDisabled();
  await page.setViewportSize({ width: 390, height: 430 });
  await dialog.getByRole('button', { name: 'Other / outside till' }).click();
  await expect(dialog.getByRole('button', { name: 'Record return' })).toBeVisible();
  const button = (await dialog.getByRole('button', { name: 'Record return' }).boundingBox())!;
  expect(button.y + button.height).toBeLessThanOrEqual(430);
  await page.screenshot({
    path: info.outputPath('return-fullscreen-keyboard-height.png'),
    animations: 'disabled',
  });
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(f.commands).toHaveLength(0);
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
    test(`refinement viewport matrix purchasing ${profile.width}x${profile.height} ${profile.theme} ${profile.large ? 'large' : 'normal'}`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width: profile.width, height: profile.height });
      await page.emulateMedia({ colorScheme: profile.theme });
      await mockDirect(page, {
        representative: true,
        longAmounts: profile.large,
        longChoices: true,
      });
      await page.goto('/purchasing');
      const rows = page.locator('.direct-purchase-row');
      await expect(rows).toHaveCount(7);
      if (profile.large) await page.addStyleTag({ content: 'html{font-size:200% !important}' });
      await captureAdminSequence(page, info, 'purchase-list');
      const last = rows.last();
      await last.evaluate((el) => el.scrollIntoView({ block: 'end' }));
      const nav = page.locator('[data-admin-mobile-nav]');
      if (await nav.isVisible()) {
        const b = (await last.boundingBox())!,
          n = (await nav.boundingBox())!;
        expect(b.y + b.height).toBeLessThanOrEqual(n.y + 1);
      }
      await page.getByRole('button', { name: 'Record purchase', exact: true }).click();
      const form = page.getByRole('region', { name: 'Record purchase' });
      await expect(form.getByRole('button', { name: 'Supplier', exact: true })).toBeVisible();
      await captureAdminSequence(page, info, 'purchase-editor');
      await form.getByRole('button', { name: 'Supplier', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Choose supplier', exact: true });
      await dialog.getByRole('searchbox').fill('Supplier option 17');
      await captureAdminSequence(page, info, 'purchase-choice');
      await dialog.getByRole('button', { name: 'Supplier option 17', exact: true }).click();
      await expect(form.getByRole('button', { name: 'Supplier', exact: true })).toContainText(
        'Supplier option 17',
      );
    });
}

test('visual recovery: purchase detail long grouped amounts and status survive enlarged text', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await mockDirect(page, { longAmounts: true });
  await openPurchase(page);
  await page.addStyleTag({ content: 'html {font-size:200% !important}' });
  const detail = page.locator('.direct-purchase-detail');
  await expect(detail).toBeVisible();
  const result = await detail.evaluate((el) => {
    const all = [
      ...el.querySelectorAll(
        '.direct-purchase-total strong,.direct-price-metrics dd,.direct-line-total strong',
      ),
    ];
    const split = all.filter((n) => {
      const text = n.firstChild;
      if (!text?.textContent) return false;
      const i = text.textContent.indexOf('EGP ');
      if (i < 0) return false;
      const r = new Range();
      r.setStart(text, i + 4);
      r.setEnd(text, text.textContent.length);
      return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1;
    });
    return {
      split: split.length,
      checks: all.length,
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  expect(result.checks).toBeGreaterThan(1);
  expect(result.split).toBe(0);
  expect(result.overflow).toBe(0);
  await captureAdminSequence(page, info, 'purchase-detail-large-text');
});
