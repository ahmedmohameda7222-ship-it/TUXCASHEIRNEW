import { captureAdminSequence } from './adminViewportSequence';
import { expect, test, type Page } from '@playwright/test';
import type {
  CatalogCategorySummary,
  CatalogDirectPatch,
  CatalogProductDetail,
  CatalogDirectPublishInput,
} from '@tux/admin-contracts';
const shopId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  shop2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab',
  categoryId = '22222222-2222-4222-8222-222222222222',
  productId = '11111111-1111-4111-8111-111111111111',
  product2 = '11111111-1111-4111-8111-111111111112',
  ingredient = '66666666-6666-4666-8666-666666666666',
  cheese = '77777777-7777-4777-8777-777777777777';
const token = 'a'.repeat(64),
  perms = ['catalog.view', 'catalog.edit', 'catalog.pricing', 'catalog.publish', 'inventory.view'];
const baseCategory: CatalogCategorySummary = {
  id: categoryId,
  shopId,
  slug: 'burgers',
  name: 'Burgers',
  description: null,
  active: true,
  sortOrder: 10,
};
const baseProduct: CatalogProductDetail = {
  id: productId,
  shopId,
  categoryId,
  slug: 'smash',
  name: 'Classic Smash',
  description: 'Single smashed burger',
  priceMinor: 15500,
  imageKey: null,
  family: 'TUX',
  active: true,
  soldOut: false,
  isCombo: false,
  sortOrder: 10,
  bestSeller: true,
};
async function mockCatalog(
  page: Page,
  opts: {
    permissions?: string[];
    otherShop?: boolean;
    legacy?: boolean;
    richRows?: boolean;
    removals?: CatalogProductDetail['removableIngredients'];
  } = {},
) {
  let version = 48,
    categories = [baseCategory],
    products = [
      opts.richRows
        ? {
            ...baseProduct,
            name: 'Classic Smash with extra cheese and double caramelized onions برجر كلاسيك دبل جبنة وبصل مكرمل',
            priceMinor: 2147483647,
          }
        : { ...baseProduct, ...(opts.removals ? { removableIngredients: opts.removals } : {}) },
      { ...baseProduct, id: product2, name: 'Double Smash', priceMinor: 18500, sortOrder: 20 },
      {
        ...baseProduct,
        id: '11111111-1111-4111-8111-111111111113',
        name: 'TUXIFY Double',
        family: 'TUXIFY',
        priceMinor: 20000,
      },
    ],
    modifiers = [
      {
        id: '44444444-4444-4444-8444-444444444444',
        shopId,
        name: 'Extra cheese',
        priceMinor: 1500,
        active: true,
        sortOrder: 10,
      },
    ];
  let recipeLines = [{ shopId, productId, inventoryItemId: ingredient, quantityMicros: 250000 }];
  let productModifierLinks: Array<{
    shopId: string;
    productId: string;
    modifierId: string;
    maxQuantity: number | null;
    sortOrder: number;
  }> = [];
  const commands: CatalogDirectPublishInput[] = [];
  let fail = false,
    delay = 0,
    readGate: Promise<void> | null = null,
    advancedReadGate: Promise<void> | null = null,
    readFail = false;
  let advancedReads = 0;
  let incompleteAdvanced: boolean | 'orphan' = false;
  let authorizedShop = shopId;
  let permissions = opts.permissions ?? perms;
  const uploaded: string[] = [];
  await page.route('**/api/admin/session', (r) =>
    r.fulfill({
      json: {
        principal: {
          employeeId: '33333333-3333-4333-8333-333333333333',
          businessId: '44444444-4444-4444-8444-444444444444',
          role: 'OWNER',
          permissions,
          shopIds: opts.otherShop ? [shopId, shop2] : [authorizedShop],
          shopSummaries: [
            {
              id: authorizedShop,
              name: authorizedShop === shopId ? 'TUX Maadi' : 'TUX Zamalek',
              active: true,
              temporaryClosed: false,
            },
            ...(opts.otherShop
              ? [{ id: shop2, name: 'TUX Zamalek', active: true, temporaryClosed: false }]
              : []),
          ],
        },
        csrfToken: token,
      },
    }),
  );
  await page.route('**/api/admin/catalog**', async (r) => {
    const req = r.request(),
      url = new URL(req.url()),
      selected = url.searchParams.get('shopId') ?? shopId;
    if (req.method() === 'GET') {
      if (readGate) await readGate;
      if (readFail) {
        await r.fulfill({ status: 503, json: { error: 'unavailable' } });
        return;
      }
      if (url.searchParams.get('view') === 'advanced') {
        advancedReads++;
        if (advancedReadGate) await advancedReadGate;
        await r.fulfill({
          json: {
            currentPublishVersion: version,
            snapshot: {
              shopId: selected,
              version,
              categories,
              products,
              modifiers,
              ...(incompleteAdvanced === true
                ? {}
                : {
                    recipeLines:
                      incompleteAdvanced === 'orphan'
                        ? [
                            {
                              shopId,
                              productId,
                              inventoryItemId: 'missing',
                              quantityMicros: 250000,
                            },
                          ]
                        : recipeLines,
                  }),
              comboBeverageOptions: [],
              productModifierLinks,
            },
            inventoryItems: [
              {
                id: ingredient,
                shopId,
                name: 'Meat',
                weightedUnitCostMinor: permissions.includes('inventory.view') ? 2500 : null,
                unitLabel: 'g',
                active: true,
                trackingMode: 'RECIPE_TRACKED',
              },
              {
                id: cheese,
                shopId,
                name: 'Cheese',
                weightedUnitCostMinor: permissions.includes('inventory.view') ? 1000 : null,
                unitLabel: 'slice',
                active: true,
                trackingMode: 'RECIPE_TRACKED',
              },
            ],
          },
        });
        return;
      }
      if (url.searchParams.get('view') === 'publishing') {
        await r.fulfill({
          json: {
            shopId: selected,
            currentPublishVersion: version,
            versions: [],
            draftPreviews: [],
            schedules: [],
          },
        });
        return;
      }
      await r.fulfill({
        json: {
          shopId: selected,
          currentPublishVersion: version,
          categories: selected === shopId ? categories : [],
          products: selected === shopId ? products : [],
          drafts: opts.legacy
            ? [
                {
                  id: '55555555-5555-4555-8555-555555555555',
                  shopId,
                  status: 'DRAFT',
                  title: 'Previous edits',
                  basePublishVersion: 48,
                  draftRevision: 1,
                  publishedVersion: null,
                  updatedAt: '2026-12-26T00:00:00Z',
                },
              ]
            : [],
        },
      });
      return;
    }
    expect(req.headers()['x-tux-admin-csrf']).toBe(token);
    const c = req.postDataJSON() as CatalogDirectPublishInput & { type: string };
    commands.push(c);
    expect(c.type).toBe('publish.direct');
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (fail) {
      fail = false;
      await r.fulfill({ json: { ok: false, code: 'stale_version', currentVersion: version } });
      return;
    }
    if (c.expectedVersion !== version) {
      await r.fulfill({ json: { ok: false, code: 'stale_version', currentVersion: version } });
      return;
    }
    const p: CatalogDirectPatch = c.patch;
    if (p.kind === 'product') {
      products = products.filter((row) => row.id !== p.product.id).concat(p.product);
      if (p.advanced) {
        recipeLines = recipeLines
          .filter((row) => row.productId !== p.product.id)
          .concat(p.advanced.recipeLines);
        productModifierLinks = productModifierLinks
          .filter((row) => row.productId !== p.product.id)
          .concat(p.advanced.modifierLinks);
      }
    }
    if (p.kind === 'category')
      categories = categories.filter((row) => row.id !== p.definition.id).concat(p.definition);
    if (p.kind === 'modifier')
      modifiers = modifiers.filter((row) => row.id !== p.definition.id).concat(p.definition);
    if (p.kind === 'delete') {
      if (
        p.entity === 'category' &&
        products.some((row) => row.categoryId === p.id && row.active)
      ) {
        await r.fulfill({ json: { ok: false, code: 'catalog_category_has_products' } });
        return;
      }
      if (p.entity === 'product')
        products = products.map((row) => (row.id === p.id ? { ...row, active: false } : row));
      if (p.entity === 'category')
        categories = categories.map((row) => (row.id === p.id ? { ...row, active: false } : row));
      if (p.entity === 'modifier')
        modifiers = modifiers.map((row) => (row.id === p.id ? { ...row, active: false } : row));
    }
    if (p.kind === 'reorder' && p.collection === 'products')
      products = products.map((row) =>
        p.orderedIds.includes(row.id)
          ? { ...row, sortOrder: p.orderedIds.indexOf(row.id) * 10 }
          : row,
      );
    version++;
    await r.fulfill({
      json: {
        ok: true,
        draftId: c.commandId,
        publishVersion: version,
        operationsConfigurationVersion: version,
      },
    });
  });
  await page.route('**/api/admin/catalog-image**', async (r) => {
    if (r.request().method() === 'POST') {
      const headers = r.request().headers();
      expect(headers['x-tux-admin-csrf']).toBe(token);
      expect(headers['x-tux-catalog-shop-id']).toBe(shopId);
      uploaded.push(headers['x-tux-catalog-product-id'] ?? '');
      await r.fulfill({
        json: {
          imageKey: `44444444-4444-4444-8444-444444444444/${shopId}/${headers['x-tux-catalog-product-id']}/99999999-9999-4999-8999-999999999999.png`,
          publicUrl: 'https://example.test/fixture.png',
        },
      });
    } else await r.fulfill({ json: { publicUrl: 'https://example.test/fixture.png' } });
  });
  await page.route('https://example.test/fixture.png', (r) =>
    r.fulfill({
      contentType: 'image/png',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aFdcAAAAASUVORK5CYII=',
        'base64',
      ),
    }),
  );
  return {
    commands,
    uploaded,
    failNext() {
      fail = true;
    },
    delay(ms: number) {
      delay = ms;
    },
    holdReads() {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      readGate = gate;
      return () => {
        if (readGate === gate) readGate = null;
        release();
      };
    },
    incompleteAdvanced(value: boolean | 'orphan') {
      incompleteAdvanced = value;
    },
    get advancedReads() {
      return advancedReads;
    },
    holdAdvancedReads() {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      advancedReadGate = gate;
      return () => {
        if (advancedReadGate === gate) advancedReadGate = null;
        release();
      };
    },
    authority(nextPermissions: string[], nextShop = shopId) {
      permissions = nextPermissions;
      authorizedShop = nextShop;
    },
    readFailure(value: boolean) {
      readFail = value;
    },
    concurrentPrice(nextPrice: number) {
      products = products.map((p) => (p.id === productId ? { ...p, priceMinor: nextPrice } : p));
      version++;
    },
    get products() {
      return products;
    },
    get recipeLines() {
      return recipeLines;
    },
    get productModifierLinks() {
      return productModifierLinks;
    },
  };
}
async function openBurger(page: Page) {
  await page.goto('/catalog/products');
  await page.getByRole('button', { name: /TUX Burger/ }).click();
  await page.getByRole('button', { name: /Classic Smash/ }).click();
  return page.getByRole('complementary', { name: 'Catalog editor' });
}
test('category-first catalog publishes a product price exactly once; no draft requests', async ({
  page,
}) => {
  const f = await mockCatalog(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const editor = await openBurger(page);
  await expect(editor.getByRole('heading', { name: 'Classic Smash' })).toBeVisible();
  await editor.getByLabel('Price (EGP)').fill('160.50');
  await editor.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('EGP 160.50', { exact: true })).toBeVisible();
  expect(f.commands).toHaveLength(1);
  expect(f.commands[0]?.patch).toMatchObject({
    kind: 'product',
    product: { id: productId, priceMinor: 16050, family: 'TUX' },
  });
  await expect(page.getByText('Save draft', { exact: true })).toHaveCount(0);
});
test('cold category, product and mobile editor fit; capture real local fixture screens', async ({
  page,
}) => {
  await mockCatalog(page);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/catalog/products');
    await expect(page.getByRole('button', { name: /TUXIFY/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    if (process.env.TUX_CATALOG_CAPTURE)
      await page.screenshot({
        path: `test-results/catalog-new-categories-${width}.png`,
        animations: 'disabled',
      });
    await page.getByRole('button', { name: /TUX Burger/ }).click();
    await page.getByRole('button', { name: /Classic Smash/ }).click();
    const panel = page.getByRole('complementary', { name: 'Catalog editor' });
    await expect(panel.getByRole('button', { name: 'Publish', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    if (process.env.TUX_CATALOG_CAPTURE)
      await page.screenshot({
        path: `test-results/catalog-new-editor-${width}.png`,
        animations: 'disabled',
      });
    if (width === 1440) {
      await page.emulateMedia({ colorScheme: 'dark' });
      if (process.env.TUX_CATALOG_CAPTURE)
        await page.screenshot({
          path: 'test-results/catalog-new-editor-dark.png',
          animations: 'disabled',
        });
      await page.emulateMedia({ colorScheme: 'light' });
    }
  }
});
test('recipe edits show linked ingredients only and explicit add/remove preserves micros', async ({
  page,
}) => {
  const f = await mockCatalog(page);
  const editor = await openBurger(page);
  await expect(editor.getByLabel('Meat quantity in g')).toHaveValue('0.25');
  await expect(editor.getByText('Estimated ingredient cost')).toBeVisible();
  if (process.env.TUX_CATALOG_CAPTURE) {
    await editor.getByRole('region', { name: 'Recipe' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/catalog-new-recipe.png', animations: 'disabled' });
  }
  await expect(editor.getByLabel('Cheese quantity in slice')).toHaveCount(0);
  await editor.getByLabel('Meat quantity in g').fill('');
  await expect(editor.getByLabel('Meat quantity in g')).toBeVisible();
  await editor.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(editor.getByRole('alert')).toContainText('positive ingredient quantities');
  expect(f.recipeLines).toHaveLength(1);
  await editor.getByLabel('Meat quantity in g').fill('0.25');
  await editor.getByRole('button', { name: 'Add ingredient' }).click();
  await editor.getByLabel('Select ingredient').selectOption(cheese);
  await editor.getByLabel('Cheese quantity in slice').fill('1.5');
  await editor.getByRole('button', { name: 'Remove Meat' }).click();
  await editor.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(editor).toBeHidden();
  expect(f.recipeLines).toEqual([
    { shopId, productId, inventoryItemId: cheese, quantityMicros: 1500000 },
  ]);
});
test('new category and new product with authorized photo publish without Save Draft', async ({
  page,
}) => {
  const f = await mockCatalog(page);
  await page.goto('/catalog/products');
  await page.getByRole('button', { name: 'Add category' }).click();
  const panel = page.getByRole('complementary', { name: 'Catalog editor' });
  await panel.getByLabel('Category name').fill('Sides');
  await panel.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sides', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add product' }).click();
  await panel.getByLabel('Name', { exact: true }).fill('New fries');
  await panel.getByLabel('Price (EGP)').fill('35');
  await panel.getByLabel('Choose product photo').setInputFiles({
    name: 'image.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aFdcAAAAASUVORK5CYII=',
      'base64',
    ),
  });
  await expect(panel.getByRole('button', { name: 'Publish', exact: true })).toBeEnabled();
  await panel.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('New fries', { exact: true })).toBeVisible();
  expect(f.commands).toHaveLength(2);
  expect(f.uploaded).toHaveLength(1);
  expect(f.products.find((x) => x.name === 'New fries')?.imageKey).toContain(f.uploaded[0]!);
});
test('TUXIFY new product retains canonical family without a manual field correction', async ({
  page,
}) => {
  const f = await mockCatalog(page);
  await page.goto('/catalog/products');
  await page.getByRole('button', { name: /TUXIFY/ }).click();
  await page.getByRole('button', { name: 'Add product' }).click();
  const panel = page.getByRole('complementary', { name: 'Catalog editor' });
  await expect(panel.getByLabel('Burger family')).toHaveValue('TUXIFY');
  await panel.getByLabel('Name', { exact: true }).fill('TUXIFY New');
  await panel.getByLabel('Price (EGP)').fill('199');
  await panel.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('TUXIFY New', { exact: true })).toBeVisible();
  expect(f.products.find((p) => p.name === 'TUXIFY New')?.family).toBe('TUXIFY');
});
test('multiple product tabs retain independent edits; close is guarded', async ({ page }) => {
  await mockCatalog(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const panel = await openBurger(page);
  await panel.getByLabel('Name', { exact: true }).fill('Edited Classic');
  await page.getByRole('button', { name: /Double Smash/ }).click();
  await expect(panel.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(
    'Double Smash',
  );
  await panel.getByRole('tab', { name: 'Classic Smash', exact: true }).click();
  await expect(panel.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(
    'Edited Classic',
  );
  page.once('dialog', (d) => d.dismiss());
  await panel.getByRole('button', { name: 'Close Classic Smash tab' }).click();
  await expect(panel.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(
    'Edited Classic',
  );
});
test('slow and failed publication keeps a visible pending action and retains input, never fake success', async ({
  page,
}) => {
  const f = await mockCatalog(page);
  f.delay(900);
  f.failNext();
  const panel = await openBurger(page);
  await panel.getByLabel('Price (EGP)').fill('175.00');
  await panel.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Publishing…' })).toBeDisabled();
  await expect(panel.getByRole('alert')).toContainText('catalog changed');
  await expect(panel.getByLabel('Price (EGP)')).toHaveValue('175.00');
  expect(f.products.find((x) => x.id === productId)?.priceMinor).toBe(15500);
  await panel.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(panel).toBeHidden();
  expect(f.products.find((x) => x.id === productId)?.priceMinor).toBe(17500);
});
test('read-only viewer cannot publish or add products and old work is not auto-published', async ({
  page,
}) => {
  const f = await mockCatalog(page, { permissions: ['catalog.view'], legacy: true });
  const panel = await openBurger(page);
  await expect(panel.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Add product' })).toHaveCount(0);
  expect(f.commands).toHaveLength(0);
});

test('Extras uses the same direct editor and canonical price', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const f = await mockCatalog(page);
  await page.goto('/catalog/products');
  await page.getByRole('button', { name: 'Extras', exact: true }).click();
  await page.getByRole('button', { name: /Extra cheese/ }).click();
  const panel = page.getByRole('complementary', { name: 'Catalog editor' });
  await expect(panel.getByLabel('Price (EGP)')).toHaveValue('15.00');
  if (process.env.TUX_CATALOG_CAPTURE)
    await page.screenshot({ path: 'test-results/catalog-new-extra.png', animations: 'disabled' });
  await panel.getByLabel('Price (EGP)').fill('18.00');
  await panel.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(panel).toBeHidden();
  expect(f.commands.at(-1)?.patch).toMatchObject({
    kind: 'modifier',
    definition: { priceMinor: 1800 },
  });
});

test('concurrent owner publication preserves edits until explicit recovery', async ({ page }) => {
  const f = await mockCatalog(page);
  const panel = await openBurger(page);
  await panel.getByLabel('Price (EGP)').fill('175.00');
  f.concurrentPrice(16000);
  await panel.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('catalog changed');
  await expect(panel.getByLabel('Price (EGP)')).toHaveValue('175.00');
  await expect(panel.getByRole('button', { name: 'Reload latest values' })).toBeEnabled();
  page.once('dialog', (d) => d.dismiss());
  await panel.getByRole('button', { name: 'Reload latest values' }).click();
  await expect(panel.getByLabel('Price (EGP)')).toHaveValue('175.00');
  page.once('dialog', (d) => d.accept());
  await panel.getByRole('button', { name: 'Reload latest values' }).click();
  await expect(panel.getByLabel('Price (EGP)')).toHaveValue('160.00');
  expect(f.products.find((p) => p.id === productId)?.priceMinor).toBe(16000);
});

test('loading skeleton and background failure preserve confirmed catalog and unsaved input', async ({
  page,
}) => {
  const f = await mockCatalog(page);
  // Hold the initial GET until both skeleton assertions and optional capture
  // finish; a fixed timer can resolve between visible and geometry assertions.
  const releaseReads = f.holdReads();
  try {
    await page.goto('/catalog/products');
    const loading = page.getByLabel('Loading catalog');
    await expect(loading).toBeVisible();
    expect(
      await loading.evaluate((el) => parseFloat(getComputedStyle(el).gap)),
    ).toBeGreaterThanOrEqual(10);
    if (process.env.TUX_CATALOG_CAPTURE)
      await page.screenshot({
        path: 'test-results/catalog-new-loading.png',
        animations: 'disabled',
      });
  } finally {
    releaseReads();
  }
  await page.getByRole('button', { name: /TUX Burger/ }).click();
  await page.getByRole('button', { name: /Classic Smash/ }).click();
  const panel = page.getByRole('complementary', { name: 'Catalog editor' });
  await panel.getByLabel('Price (EGP)').fill('175.00');
  f.readFailure(true);
  await expect(
    page.getByText('Could not refresh the catalog. Showing last confirmed data.'),
  ).toBeVisible({ timeout: 25_000 });
  await expect(panel.getByLabel('Price (EGP)')).toHaveValue('175.00');
  await expect(panel.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled();
  await expect(
    page.getByRole('region', { name: 'Products' }).getByRole('button', { name: /Classic Smash/ }),
  ).toBeVisible();
  f.readFailure(false);
  await page
    .getByRole('alert')
    .filter({ hasText: 'Showing last confirmed data' })
    .getByRole('button', { name: 'Retry' })
    .click();
  await expect(panel.getByRole('button', { name: 'Publish', exact: true })).toBeEnabled();
  expect(f.commands).toEqual([]);
});

test('catalog editor resizes the content instead of overlaying it and remembers its width', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockCatalog(page);
  const panel = await openBurger(page);
  const splitter = page.getByRole('separator', { name: 'Resize catalog editor' });
  const list = page.locator('.admin-catalog-master-detail .admin-master-detail__list');
  const before = (await panel.boundingBox())!.width;
  const listBefore = (await list.boundingBox())!.width;
  const handle = (await splitter.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 - 110, handle.y + handle.height / 2, {
    steps: 10,
  });
  await page.mouse.up();
  await expect.poll(async () => (await panel.boundingBox())!.width).toBeGreaterThan(before + 70);
  expect((await list.boundingBox())!.width).toBeLessThan(listBefore - 70);
  const widened = (await panel.boundingBox())!.width;
  await page.reload();
  await expect(
    page.getByRole('complementary', { name: 'Catalog editor' }).getByLabel('Price (EGP)'),
  ).toBeVisible();
  expect(Math.abs((await panel.boundingBox())!.width - widened)).toBeLessThan(3);
  await splitter.focus();
  await splitter.press('ArrowRight');
  await expect.poll(async () => (await panel.boundingBox())!.width).toBeLessThan(widened);
});

test('recipe unit selector writes exact canonical grams from kilograms without changing inventory identity', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const f = await mockCatalog(page);
  const editor = await openBurger(page);
  await editor.getByLabel('Meat unit').selectOption('kg');
  await expect(editor.getByLabel('Meat quantity in kg')).toHaveValue('0.00025');
  await editor.getByLabel('Meat quantity in kg').fill('0.125');
  await editor.getByLabel('Meat unit').selectOption('g');
  await expect(editor.getByLabel('Meat quantity in g')).toHaveValue('125');
  await editor.getByLabel('Meat unit').selectOption('kg');
  await expect(editor.getByLabel('Meat quantity in kg')).toHaveValue('0.125');
  await editor.getByRole('region', { name: 'Recipe' }).scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath('catalog-recipe-unit-kg-mobile.png'),
    animations: 'disabled',
  });
  await editor.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(editor).toBeHidden();
  expect(f.recipeLines).toEqual([
    { shopId, productId, inventoryItemId: ingredient, quantityMicros: 125000000 },
  ]);
});

test('delete product confirms once, removes live item and leaves historical recipe intact', async ({
  page,
}) => {
  const f = await mockCatalog(page);
  const editor = await openBurger(page);
  await editor.getByRole('button', { name: 'Delete product' }).click();
  let dialog = page.getByRole('dialog', { name: 'Delete Classic Smash?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(f.commands).toHaveLength(0);
  await editor.getByRole('button', { name: 'Delete product' }).click();
  dialog = page.getByRole('dialog', { name: 'Delete Classic Smash?' });
  await dialog.getByRole('button', { name: 'Delete product' }).click();
  await expect(page.getByRole('button', { name: /Classic Smash/ })).toHaveCount(0);
  expect(f.commands).toHaveLength(1);
  expect(f.commands[0]?.patch).toEqual({ kind: 'delete', entity: 'product', id: productId });
  expect(f.recipeLines).toHaveLength(1);
  await page.goto('/catalog/products/' + productId);
  await expect(page.getByText('This product is not available in the selected shop.')).toBeVisible();
});

test('category delete blocks active products but removes an empty category', async ({ page }) => {
  const f = await mockCatalog(page);
  await page.goto('/catalog/products');
  await page.getByRole('button', { name: /TUX Burger/ }).click();
  await page.getByRole('button', { name: 'Edit category' }).click();
  const panel = page.getByRole('complementary', { name: 'Catalog editor' });
  await panel.getByRole('button', { name: 'Delete category' }).click();
  await page
    .getByRole('dialog', { name: 'Delete Burgers?' })
    .getByRole('button', { name: 'Delete category' })
    .click();
  await expect(panel.getByRole('alert')).toContainText('Move or delete its products');
  expect(f.commands[0]?.patch).toEqual({ kind: 'delete', entity: 'category', id: categoryId });
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'All categories' }).click();
  await page.getByRole('button', { name: 'Add category' }).click();
  await panel.getByLabel('Category name').fill('Empty category');
  await panel.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Empty category', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit category' }).click();
  await panel.getByRole('button', { name: 'Delete category' }).click();
  await page
    .getByRole('dialog', { name: 'Delete Empty category?' })
    .getByRole('button', { name: 'Delete category' })
    .click();
  await expect(page.getByRole('button', { name: /Empty category/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /TUX Burger/ })).toBeVisible();
  expect(f.commands[2]?.patch).toMatchObject({ kind: 'delete', entity: 'category' });
});

// Focused design evidence: synthetic data, native viewport screenshot (not full-page stitching).
test('visual redesign audit 390x844', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockCatalog(page);
  await page.goto('/catalog/products');
  await expect(page.getByRole('button', { name: /TUXIFY/ })).toBeVisible();
  await captureAdminSequence(page, info, 'catalog');
  await page.getByRole('button', { name: /TUX Burger/ }).click();
  await page.getByRole('button', { name: /Classic Smash/ }).click();
  await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeVisible();
  await captureAdminSequence(page, info, 'catalog-editor');
});

test('safe-area protects loaded Catalog list and product editor on a notched phone', async ({
  page,
}, info) => {
  const { emulateSafeArea, expectSafeSurface } = await import('./mobileSafeArea');
  await page.setViewportSize({ width: 390, height: 844 });
  const verify = await emulateSafeArea(page, 59);
  const fixture = await mockCatalog(page);
  await page.goto('/catalog/products');
  await verify();
  await expect(page.getByRole('button', { name: /TUX Burger/ })).toBeVisible();
  const title = page.getByRole('heading', { name: 'Catalog', exact: true });
  expect((await title.boundingBox())!.y).toBeGreaterThanOrEqual(63);
  await expectSafeSurface(page, 59);
  await page.screenshot({
    path: info.outputPath('catalog-list-390-safe59.png'),
    animations: 'disabled',
  });
  await page.getByRole('button', { name: /TUX Burger/ }).click();
  await page.getByRole('button', { name: /Classic Smash/ }).click();
  const panel = page.getByRole('complementary', { name: 'Catalog editor' });
  await expect(panel.getByRole('heading', { name: 'Classic Smash' })).toBeVisible();
  const back = page.getByRole('link', { name: /Back to/i });
  expect((await back.first().boundingBox())!.y).toBeGreaterThanOrEqual(63);
  await page.screenshot({
    path: info.outputPath('catalog-editor-390-safe59.png'),
    animations: 'disabled',
  });
  expect(fixture.commands).toHaveLength(0);
});

test('visual recovery: catalog search leaves breathing room and explains no matches', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockCatalog(page);
  await page.goto('/catalog/products');
  const search = page.getByPlaceholder('Search categories or products');
  const card = page.locator('.admin-catalog-category').first();
  await expect(card).toBeVisible();
  expect(
    (await card.boundingBox())!.y -
      ((await search.boundingBox())!.y + (await search.boundingBox())!.height),
  ).toBeGreaterThanOrEqual(16);
  await page.screenshot({ path: info.outputPath('catalog-spacing.png') });
  await search.fill('definitely-no-match-123');
  await expect(page.getByText('No matching categories or products')).toBeVisible();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(card).toBeVisible();
});

for (const enlarged of [false, true]) {
  test(
    'visual recovery: rich Catalog reorder row preserves price and controls ' +
      (enlarged ? 'large text' : 'normal'),
    async ({ page }, info) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: 'dark' });
      await mockCatalog(page, { richRows: true });
      await page.goto('/catalog/products');
      await page.getByRole('button', { name: /TUX Burger/ }).click();
      await page.getByRole('button', { name: 'Reorder', exact: true }).click();
      if (enlarged) await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
      const line = page.locator('.admin-catalog-product-line').first();
      const row = line.locator('.admin-product-row');
      const identity = row.locator('.admin-product-row__main');
      const price = row.locator('.admin-product-row__price');
      const rail = line.locator('.admin-catalog-reorder');
      await expect(price).toContainText('21,474,836.47');
      const a = (await identity.boundingBox())!,
        b = (await price.boundingBox())!,
        c = (await rail.boundingBox())!,
        r = (await row.boundingBox())!;
      expect(a.x + a.width <= b.x + 1 || a.y + a.height <= b.y + 1).toBeTruthy();
      const priceContained = await price.evaluate((el) => {
        const bounds = el.getBoundingClientRect();
        const range = new Range();
        range.selectNodeContents(el);
        return [...range.getClientRects()].every(
          (r) => r.left >= bounds.left - 1 && r.right <= bounds.right + 1,
        );
      });
      expect(priceContained).toBe(true);
      expect(c.y).toBeGreaterThanOrEqual(r.y + r.height - 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
      );
      if (enlarged) expect(a.width).toBeGreaterThan(r.width * 0.8);
      await line.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('catalog-rich-reorder-' + enlarged + '.png') });
    },
  );
}

test('new direct extra and newly added burger publish exact selected link, then edit removes it', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const f = await mockCatalog(page);
  await page.goto('/catalog/products');
  await page.getByRole('button', { name: 'Extras', exact: true }).click();
  await page.getByRole('button', { name: 'Add extra' }).click();
  const panel = page.getByRole('complementary', { name: 'Catalog editor' });
  await panel.getByLabel('Extra name').fill('Fresh direct extra');
  await panel.getByLabel('Price (EGP)').fill('15');
  await panel.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Fresh direct extra', { exact: true })).toBeVisible();
  const extra = f.commands.at(-1)?.patch;
  if (extra?.kind !== 'modifier') throw Error('Missing modifier publish payload');
  const extraId = extra.definition.id;
  await page.getByRole('button', { name: 'Categories', exact: true }).click();
  await page.getByRole('button', { name: /TUX Burger/ }).click();
  await page.getByRole('button', { name: 'Add product' }).click();
  await panel.getByLabel('Name', { exact: true }).fill('Fresh QA Burger');
  await panel.getByLabel('Price (EGP)').fill('200');
  await panel.getByRole('checkbox', { name: 'Fresh direct extra' }).click();
  expect(pageErrors).toEqual([]);
  await expect(panel.getByRole('checkbox', { name: 'Fresh direct extra' })).toBeChecked({
    timeout: 3000,
  });
  const maxQuantity = panel.getByLabel('Max quantity (optional)');
  await maxQuantity.fill('2');
  await expect(maxQuantity).toHaveValue('2');
  await maxQuantity.fill('');
  await expect(maxQuantity).toHaveValue('');
  await panel.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Fresh QA Burger', { exact: true })).toBeVisible();
  const command = f.commands.at(-1)?.patch;
  if (command?.kind !== 'product') throw Error('Missing direct product publish');
  expect(command.create).toBe(true);
  expect(command.advanced?.modifierLinks).toEqual([
    {
      shopId,
      productId: command.product.id,
      modifierId: extraId,
      maxQuantity: null,
      sortOrder: expect.any(Number),
    },
  ]);
  expect(f.productModifierLinks).toEqual(command.advanced?.modifierLinks);
  await page.getByRole('button', { name: /Fresh QA Burger/ }).click();
  await expect(panel.getByRole('checkbox', { name: 'Fresh direct extra' })).toBeChecked();
  await panel.getByRole('checkbox', { name: 'Fresh direct extra' }).uncheck();
  await panel.getByRole('button', { name: 'Publish', exact: true }).click();
  const edited = f.commands.at(-1)?.patch;
  if (edited?.kind !== 'product') throw Error('Missing edit payload');
  expect(edited.advanced?.modifierLinks).toEqual([]);
  expect(f.productModifierLinks).toEqual([]);
  expect(pageErrors).toEqual([]);
});

for (const width of [1440, 390]) {
  test('existing sandwich extra selection roundtrip at ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => {
      pageErrors.push(error.message);
      console.log('BROWSER ERROR:', error.message);
    });
    const f = await mockCatalog(page);
    const panel = await openBurger(page);
    const extra = panel.getByRole('checkbox', { name: 'Extra cheese' });
    await extra.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('before.png') });
    await extra.click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: info.outputPath('after-click.png') });
    expect(pageErrors).toEqual([]);
    await expect(extra).toBeChecked();
    const max = panel.getByLabel('Max quantity (optional)');
    await max.fill('3');
    await expect(max).toHaveValue('3');
    await page.screenshot({ path: info.outputPath('quantity.png') });
    await panel.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(panel).toBeHidden();
    expect(f.commands).toHaveLength(1);
    expect(f.commands[0]?.patch).toMatchObject({
      kind: 'product',
      product: { id: productId },
      advanced: {
        modifierLinks: [
          { productId, modifierId: '44444444-4444-4444-8444-444444444444', maxQuantity: 3 },
        ],
      },
    });
    await page.getByRole('button', { name: /Classic Smash/ }).click();
    await expect(extra).toBeChecked();
    await expect(max).toHaveValue('3');
    await extra.uncheck();
    await panel.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(panel).toBeHidden();
    expect(f.commands).toHaveLength(2);
    expect(f.commands[1]?.patch).toMatchObject({
      kind: 'product',
      advanced: { modifierLinks: [] },
    });
    await page.getByRole('button', { name: /Classic Smash/ }).click();
    await expect(extra).not.toBeChecked();
    await page.screenshot({ path: info.outputPath('roundtrip.png') });
    expect(pageErrors).toEqual([]);
  });
}

for (const width of [1440, 390]) {
  test('existing sandwich checkbox twice at ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: 'dark' });
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => {
      pageErrors.push(error.message);
      console.log('BROWSER ERROR:', error.message);
    });
    await mockCatalog(page);
    const panel = await openBurger(page);
    const extra = panel.getByRole('checkbox', { name: 'Extra cheese' });
    await extra.scrollIntoViewIfNeeded();
    await extra.check();
    await expect(extra).toBeChecked();
    await page.screenshot({ path: info.outputPath('before-second-click.png') });
    await extra.click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: info.outputPath('after-second-click.png') });
    expect(pageErrors).toEqual([]);
    await expect(extra).not.toBeChecked();
    await expect(panel).toBeVisible();
  });
}

test('removable ingredient selection autofills name and exact base recipe binding without duplicates', async ({
  page,
}, info) => {
  const f = await mockCatalog(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const editor = await openBurger(page);
  const section = editor.getByRole('region', { name: 'Removable ingredients' });
  await expect(section.getByLabel('Ingredient name')).toHaveCount(0);
  await section.getByLabel('Add removable recipe ingredient').selectOption(ingredient);
  await expect(section.getByLabel('Base recipe ingredient')).toHaveValue(ingredient);
  await expect(section.getByLabel('Add removable recipe ingredient')).toHaveCount(0);
  await expect(section.getByRole('button', { name: 'Remove ingredient Meat' })).toBeVisible();
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('admin-removal-mapping.png') });
  await editor.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(editor).toBeHidden();
  expect(f.commands).toHaveLength(1);
  expect(f.commands[0]?.patch).toMatchObject({
    kind: 'product',
    product: {
      id: productId,
      removableIngredients: [
        { id: expect.any(String), label: 'Meat', inventoryItemId: ingredient },
      ],
    },
  });
  await page.getByRole('button', { name: /Classic Smash/ }).click();
  await expect(section.getByLabel('Base recipe ingredient')).toHaveValue(ingredient);
});
test('removable ingredient recipe changes preserve a custom label until remapped and never silently downgrade stock binding', async ({
  page,
}) => {
  const removalId = '88888888-8888-4888-8888-888888888888';
  const f = await mockCatalog(page, {
    removals: [{ id: removalId, label: 'Beef patty', inventoryItemId: ingredient }],
  });
  const editor = await openBurger(page);
  const section = editor.getByRole('region', { name: 'Removable ingredients' });
  await expect(section.getByLabel('Ingredient name')).toHaveCount(0);
  await expect(section.getByLabel('Base recipe ingredient')).toHaveValue(ingredient);
  await expect(section.getByText('Customer sees: Beef patty')).toBeVisible();
  await editor.getByLabel('Price (EGP)').fill('160');
  await editor.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(editor).toBeHidden();
  expect(f.products.find((p) => p.id === productId)?.removableIngredients).toEqual([
    { id: removalId, label: 'Beef patty', inventoryItemId: ingredient },
  ]);
  await page.getByRole('button', { name: /Classic Smash/ }).click();
  await editor.getByRole('button', { name: 'Remove Meat', exact: true }).click();
  await expect(section.getByText('This ingredient is no longer in the recipe.')).toBeVisible();
  await expect(section.getByRole('button', { name: 'Add removable ingredient' })).toHaveCount(0);
  await editor.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(editor.getByRole('alert')).toContainText('Invalid removable ingredient');
  expect(f.commands).toHaveLength(1);
  await editor.getByRole('button', { name: 'Add ingredient', exact: true }).click();
  await editor.getByLabel('Select ingredient').selectOption(cheese);
  await editor.getByLabel('Cheese quantity in slice').fill('1');
  await section.getByLabel('Base recipe ingredient').selectOption(cheese);
  await expect(section.getByText('Customer sees: Beef patty')).toHaveCount(0);
  await expect(section.getByRole('button', { name: 'Remove ingredient Cheese' })).toBeVisible();
  await editor.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(editor).toBeHidden();
  expect(f.products.find((p) => p.id === productId)?.removableIngredients).toEqual([
    { id: removalId, label: 'Cheese', inventoryItemId: cheese },
  ]);
  expect(f.recipeLines).toEqual([
    { shopId, productId, inventoryItemId: cheese, quantityMicros: 1000000 },
  ]);
});
test('new product can select directly from added recipe and cannot select the same ingredient twice', async ({
  page,
}) => {
  const f = await mockCatalog(page);
  await page.goto('/catalog/products');
  await page.getByRole('button', { name: /TUX Burger/ }).click();
  await page.getByRole('button', { name: 'Add product' }).click();
  const editor = page.getByRole('complementary', { name: 'Catalog editor' });
  await editor.getByLabel('Name', { exact: true }).fill('New recipe burger');
  await editor.getByLabel('Price (EGP)').fill('150');
  const section = editor.getByRole('region', { name: 'Removable ingredients' });
  await editor.getByRole('button', { name: 'Add ingredient', exact: true }).click();
  await editor.getByLabel('Select ingredient').selectOption(ingredient);
  await editor.getByLabel('Meat quantity in g').fill('0.5');
  await editor.getByRole('button', { name: 'Add ingredient', exact: true }).click();
  await editor.getByLabel('Select ingredient').selectOption(cheese);
  await editor.getByLabel('Cheese quantity in slice').fill('1');
  await section.getByLabel('Add removable recipe ingredient').selectOption(ingredient);
  await expect(
    section
      .getByLabel('Add removable recipe ingredient')
      .locator('option[value="' + ingredient + '"]'),
  ).toHaveCount(0);
  await section.getByLabel('Add removable recipe ingredient').selectOption(cheese);
  await expect(section.getByLabel('Ingredient name')).toHaveCount(0);
  await expect(section.getByLabel('Add removable recipe ingredient')).toHaveCount(0);
  await expect(
    section
      .getByLabel('Base recipe ingredient')
      .first()
      .locator('option[value="' + cheese + '"]'),
  ).toHaveAttribute('disabled', '');
  await editor.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(editor).toBeHidden();
  const published = f.products.find((p) => p.name === 'New recipe burger');
  expect(published?.removableIngredients).toEqual([
    { id: expect.any(String), label: 'Meat', inventoryItemId: ingredient },
    { id: expect.any(String), label: 'Cheese', inventoryItemId: cheese },
  ]);
  expect(f.recipeLines.filter((row) => row.productId === published?.id)).toHaveLength(2);
});
test('no-recipe product retains explicit kitchen-only removable names with no inventory mapping', async ({
  page,
}) => {
  const f = await mockCatalog(page);
  await page.goto('/catalog/products');
  await page.getByRole('button', { name: /TUX Burger/ }).click();
  await page.getByRole('button', { name: /Double Smash/ }).click();
  const editor = page.getByRole('complementary', { name: 'Catalog editor' });
  const section = editor.getByRole('region', { name: 'Removable ingredients' });
  await expect(
    section.getByText(/kitchen instructions only, with no stock adjustment/),
  ).toBeVisible();
  await section.getByRole('button', { name: 'Add removable ingredient' }).click();
  await section.getByLabel('Ingredient name').fill('Sauce');
  await editor.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(editor).toBeHidden();
  expect(f.products.find((p) => p.id === product2)?.removableIngredients).toEqual([
    { id: expect.any(String), label: 'Sauce', inventoryItemId: null },
  ]);
});

test('current product editor stays visible during a slow advanced snapshot after publication', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const f = await mockCatalog(page);
  const panel = await openBurger(page);
  const field = panel.getByLabel('Price (EGP)');
  await field.fill('175.00');
  const initial = f.advancedReads;
  const release = f.holdAdvancedReads();
  try {
    f.concurrentPrice(16000);
    await expect(page.getByText('EGP 160.00', { exact: true })).toBeVisible({ timeout: 25_000 });
    await expect.poll(() => f.advancedReads, { timeout: 10_000 }).toBeGreaterThan(initial);
    await page.screenshot({ path: info.outputPath('catalog-slow-version-refresh.png') });
    await expect(field).toBeVisible({ timeout: 1000 });
    await expect(field).toHaveValue('175.00');
    await expect(panel.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled();
  } finally {
    release();
  }
  await expect(panel.getByRole('button', { name: 'Reload latest values' })).toBeEnabled();
  await expect(field).toHaveValue('175.00');
  expect(f.commands).toEqual([]);
});

test('current catalog editor hides cached data after permission denial and another shop never inherits it', async ({
  page,
}) => {
  const f = await mockCatalog(page);
  const panel = await openBurger(page);
  await panel.getByLabel('Price (EGP)').fill('175.00');
  let deny = true;
  await page.route('**/api/admin/catalog**', async (route) => {
    if (deny && route.request().method() === 'GET')
      return route.fulfill({ status: 403, json: { error: 'forbidden' } });
    return route.fallback();
  });
  await expect(page.getByText('Catalog access unavailable.')).toBeVisible({ timeout: 25_000 });
  await expect(panel.getByLabel('Price (EGP)')).toHaveCount(0);
  await expect(page.getByText('Classic Smash', { exact: true })).toHaveCount(0);
  deny = false;
  f.authority(['catalog.view'], shop2);
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto('/catalog/products/' + productId);
  await expect(page.getByText('This product is not available in the selected shop.')).toBeVisible();
  await expect(page.getByText('Classic Smash', { exact: true })).toHaveCount(0);
  expect(f.commands).toEqual([]);
});

// An HTTP 200 without its full authoritative relationships must never be treated
// as an intentionally empty recipe when publishing an ordinary product edit.
test('partial advanced catalog response cannot erase a published recipe; retry restores safe editing', async ({
  page,
}) => {
  const f = await mockCatalog(page);
  f.incompleteAdvanced(true);
  await page.goto('/catalog/products');
  await page.getByRole('button', { name: /TUX Burger/ }).click();
  await expect.poll(() => f.advancedReads).toBeGreaterThan(0);
  await page.getByRole('button', { name: /Classic Smash/ }).click();
  const editor = page.getByRole('complementary', { name: 'Catalog editor' });
  const alert = page
    .getByRole('alert')
    .filter({ hasText: 'Recipes and extras could not refresh.' });
  const retry = alert.getByRole('button', { name: 'Retry', exact: true });
  await expect(alert).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Publish', exact: true })).toHaveCount(0);
  expect(f.commands).toEqual([]);
  expect(f.recipeLines).toHaveLength(1);
  f.incompleteAdvanced('orphan');
  const orphanResponse = page.waitForResponse(async (response) => {
    if (!response.ok() || new URL(response.url()).searchParams.get('view') !== 'advanced')
      return false;
    const body = await response.json();
    return (
      body.snapshot?.recipeLines?.some(
        (row: { inventoryItemId: string }) => row.inventoryItemId === 'missing',
      ) === true
    );
  });
  await retry.click();
  await orphanResponse;
  await expect(alert).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Publish', exact: true })).toHaveCount(0);
  expect(f.commands).toEqual([]);
  expect(f.recipeLines).toHaveLength(1);

  // Keep the fixture corrupt through background refetches: only a real click
  // on this Retry action allows the next advanced response to recover.
  await page.evaluate(() => {
    document.addEventListener(
      'click',
      (event) => {
        const button = event.target instanceof Element ? event.target.closest('button') : null;
        if (
          button?.textContent?.trim() === 'Retry' &&
          button
            .closest('[role="alert"]')
            ?.textContent?.includes('Recipes and extras could not refresh.')
        )
          document.documentElement.dataset.catalogFixtureRetry = 'clicked';
      },
      { capture: true },
    );
  });
  let recoveredReads = 0;
  await page.route('**/api/admin/catalog**', async (route) => {
    const request = route.request();
    if (
      request.method() === 'GET' &&
      new URL(request.url()).searchParams.get('view') === 'advanced' &&
      (await page.evaluate(
        () => document.documentElement.dataset.catalogFixtureRetry === 'clicked',
      ))
    ) {
      f.incompleteAdvanced(false);
      recoveredReads++;
    }
    await route.fallback();
  });
  await retry.click();
  await expect.poll(() => recoveredReads).toBeGreaterThan(0);
  await expect(editor.getByLabel('Meat quantity in g')).toHaveValue('0.25');
  await editor.getByLabel('Name', { exact: true }).fill('Renamed Smash');
  await editor.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect.poll(() => f.commands.length).toBe(1);
  expect(f.recipeLines).toEqual([
    { shopId, productId, inventoryItemId: ingredient, quantityMicros: 250000 },
  ]);
});
