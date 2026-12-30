import { readFileSync } from 'node:fs';
import { expect, test, type Locator } from '@playwright/test';
import { blockExternal } from './ui-redesign-visual-fixtures';
import {
  minimalConfiguration,
  seedBrowserFallback,
  waitForActiveShell,
  SHOP,
  PRODUCT,
} from './worker-system-color-test-helpers';

const extraProduct = '40000000-0000-4000-8000-000000000022';
const invalidProduct = '40000000-0000-4000-8000-000000000023';
const combo = '40000000-0000-4000-8000-000000000024';
const drink = '40000000-0000-4000-8000-000000000025';
const onion = '60000000-0000-4000-8000-000000000011';
const mapped = '82000000-0000-4000-8000-000000000011';
const extraId = '82000000-0000-4000-8000-000000000021';
const invalidId = '82000000-0000-4000-8000-000000000022';
const noneId = '82000000-0000-4000-8000-000000000023';
const file = 'aa000000-0000-4000-8000-000000000001.png';
const imageKey = `00000000-0000-4000-8000-000000000001/${SHOP}/${extraProduct}/${file}`;

test.use({ hasTouch: true });

test('one Customize opens the full safe item editor, preserves exact independent lines and linked imagery', async ({
  page,
  context,
  baseURL,
}, info) => {
  await blockExternal(context);
  const origin = JSON.parse(readFileSync('deployments/operations-public.json', 'utf8'))
    .projectUrl as string;
  await page.route(`${origin}/storage/v1/object/public/catalog-product-images/**/${file}`, (r) =>
    r.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#204543"/></svg>',
    }),
  );
  const external: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('evil.invalid')) external.push(req.url());
  });
  await seedBrowserFallback(page, baseURL!);
  const base = minimalConfiguration().snapshot;
  const product = base.products[0]!;
  const modifier = (
    id: string,
    name: string,
    standaloneProductId: string | null,
    priceMinor = 1500,
  ) => ({ id, shopId: SHOP, name, active: true, sortOrder: 0, standaloneProductId, priceMinor });
  const snapshot = {
    ...base,
    products: [
      {
        ...product,
        removableIngredients: [{ id: mapped, label: 'Onion', inventoryItemId: onion }],
      },
      {
        ...product,
        id: extraProduct,
        name: 'Extra onion product',
        priceMinor: 1500,
        imageKey,
        sortOrder: 1,
      },
      {
        ...product,
        id: invalidProduct,
        name: 'Unsafe linked image',
        priceMinor: 500,
        imageKey: 'https://evil.invalid/image.png',
        sortOrder: 2,
      },
      { ...product, id: combo, name: 'Fixture Combo', isCombo: true, sortOrder: 3 },
      { ...product, id: drink, name: 'Fixture Drink', sortOrder: 4 },
    ],
    modifiers: [
      modifier(extraId, 'Extra Onion', extraProduct),
      modifier(invalidId, 'Unpictured Extra', invalidProduct, 500),
      modifier(noneId, 'No Linked Photo', null, 500),
    ],
    productModifierLinks: [extraId, invalidId, noneId].map((modifierId, sortOrder) => ({
      shopId: SHOP,
      productId: PRODUCT,
      modifierId,
      maxQuantity: modifierId === extraId ? 3 : 1,
      sortOrder,
    })),
    comboBeverageOptions: [
      { shopId: SHOP, comboProductId: combo, beverageProductId: drink, sortOrder: 0 },
    ],
    recipeLines: [
      { shopId: SHOP, productId: PRODUCT, inventoryItemId: onion, quantityMicros: 1000000 },
      { shopId: SHOP, productId: extraProduct, inventoryItemId: onion, quantityMicros: 2000000 },
    ],
  };
  await page.evaluate(
    async ({ snapshot, onion }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open('tux-operations-v2');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(
          ['configurationSnapshots', 'inventoryItems', 'inventoryMovements'],
          'readwrite',
        );
        tx.objectStore('configurationSnapshots').put(snapshot);
        tx.objectStore('inventoryItems').put({
          id: onion,
          shopId: snapshot.shopId,
          name: 'Onion',
          unitLabel: 'portion',
          trackingMode: 'RECIPE_TRACKED',
          active: true,
        });
        tx.objectStore('inventoryMovements').put({
          id: 'b0000000-0000-4000-8000-000000000001',
          shopId: snapshot.shopId,
          businessDayId: null,
          itemId: onion,
          movementType: 'BULK_STOCK_RECEIVED',
          quantityDeltaMicros: 100000000,
          reservedDeltaMicros: 0,
          idempotencyKey: 'qa-customize-onion-opening',
          workerId: '20000000-0000-4000-8000-000000000001',
          orderId: null,
          createdAt: '2026-08-20T03:00:00.000Z',
          compensatesMovementId: null,
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { snapshot, onion },
  );
  await page.goto(baseURL!);
  await page.getByLabel('Enter PIN to Start Day').fill('1234');
  await page.getByRole('button', { name: 'Start Day' }).click();
  await page.waitForFunction(
    () =>
      document.querySelector('.welcome-action') !== null ||
      document.querySelector('[aria-label="Operations"]') !== null,
  );
  if (await page.locator('.welcome-action').isVisible())
    await page.locator('.welcome-action').click();
  await waitForActiveShell(page);
  const card = page.locator('.product-card').filter({ hasText: 'Single Smashed Patty' });
  const customize = card.getByRole('button', { name: 'Customize', exact: true });
  await expect(customize).toHaveCount(1);
  await expect(card.getByRole('button', { name: 'Extra', exact: true })).toHaveCount(0);
  const comboCard = page.locator('.product-card').filter({ hasText: 'Fixture Combo' });
  const comboPlus = comboCard.getByRole('button', { name: 'Add one Fixture Combo' });
  await comboPlus.tap();
  const comboDialog = page.getByRole('dialog', { name: 'Fixture Combo' });
  await expect(comboDialog.locator('.customizer-section h3').first()).toHaveText('Included drink');
  await comboDialog.getByRole('button', { name: 'Add to order' }).click();
  await expect(comboDialog.getByRole('alert')).toContainText('Choose one included drink');
  await comboDialog.getByRole('combobox', { name: 'Drink' }).selectOption(drink);
  await page.keyboard.press('Escape');
  await expect(comboDialog).toBeHidden();
  await expect(comboCard.locator('output')).toHaveText('0');
  await customize.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Single Smashed Patty' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('h2')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Add to order' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(customize).toBeFocused();
  await customize.tap();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.customizer-section h3')).toHaveText([
    'Without ingredients',
    'Extras',
    'Item note',
  ]);
  const linked = dialog.locator('.modifier-row').filter({ hasText: 'Extra Onion' });
  const image = linked.locator('img.product-image');
  await expect(image).toHaveAttribute(
    'src',
    `${origin}/storage/v1/object/public/catalog-product-images/${imageKey}`,
  );
  await expect
    .poll(() => image.evaluate((node) => (node as HTMLImageElement).naturalWidth))
    .toBe(64);
  for (const name of ['Unpictured Extra', 'No Linked Photo']) {
    const row = dialog.locator('.modifier-row').filter({ hasText: name });
    await expect(row.locator('img')).toHaveCount(0);
    await expect(row.locator('.customizer-extra-media')).toBeVisible();
  }
  expect(external).toHaveLength(0);
  await dialog.getByRole('checkbox', { name: 'Without Onion' }).check();
  for (let i = 0; i < 3; i++)
    await linked.getByRole('button', { name: 'Add one Extra Onion' }).click();
  await expect(linked.getByRole('button', { name: 'Add one Extra Onion' })).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'Item note' }).fill('No salt, please');
  await expect(dialog.locator('.customizer-price-preview')).toContainText('165.00');
  const cardGeometry = await dialog.evaluate((el) => ({
    width: el.clientWidth,
    scrollWidth: el.scrollWidth,
    footer: el.querySelector('.customizer-footer')!.getBoundingClientRect().bottom,
    vh: innerHeight,
  }));
  expect(cardGeometry.scrollWidth).toBeLessThanOrEqual(cardGeometry.width + 1);
  expect(cardGeometry.footer).toBeLessThanOrEqual(cardGeometry.vh + 1);
  await page.screenshot({ path: info.outputPath('customize-add.png') });
  await dialog.getByRole('button', { name: 'Add to order' }).click();
  await expect(dialog).toBeHidden();
  await card.getByRole('button', { name: 'Add one Single Smashed Patty' }).click();
  await expect(card.locator('output')).toHaveText('2');
  const review = page.getByRole('button', { name: /Review & pay/ });
  if (await review.isVisible()) await review.click();
  const cart = page.getByRole('complementary', { name: 'Current order' }).filter({ visible: true });
  const lines = cart.locator('.cart-line').filter({ hasText: 'Single Smashed Patty' });
  await expect(lines).toHaveCount(2);
  const customized = lines.filter({ hasText: 'Extra Onion' });
  await expect(customized.locator('.ingredient-without')).toContainText('Without Onion');
  await expect(customized).toContainText('3× Extra Onion');
  await expect(customized).toContainText('No salt, please');
  const customizeLine = customized.getByRole('button', { name: 'Customize', exact: true });
  await expect(customizeLine).toHaveCount(1);
  await expect(customized.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(customized.getByRole('button', { name: 'Extra', exact: true })).toHaveCount(0);
  await customized.getByRole('button', { name: /Increase .* quantity/ }).click();
  await expect(customized).toContainText('× 2');
  await customizeLine.click();
  await expect(dialog.getByRole('checkbox', { name: 'Without Onion' })).toBeChecked();
  await expect(dialog.getByRole('textbox', { name: 'Item note' })).toHaveValue('No salt, please');
  await expect(dialog.locator('.customizer-price-preview')).toContainText('330.00');
  await expect(dialog).toContainText('2 items');
  await dialog.getByRole('button', { name: 'Remove one Extra Onion' }).click();
  await expect(dialog.locator('.customizer-price-preview')).toContainText('300.00');
  await dialog.getByRole('button', { name: 'Save item' }).click();
  await expect(dialog).toBeHidden();
  await expect(customized).toContainText('2× Extra Onion');
  await expect(lines.filter({ hasNotText: 'Extra Onion' })).toHaveCount(1);
  await cart.getByRole('button', { name: 'Cash', exact: true }).click();
  await cart.getByLabel('Cash received').fill('500');
  await cart.getByLabel('Cash received').blur();
  await cart.getByRole('button', { name: 'Place Order' }).click();
  const readFacts = () =>
    page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open('tux-operations-v2');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      try {
        const tx = db.transaction(['orders', 'inventoryMovements', 'outboxEvents'], 'readonly');
        const read = (name: string) =>
          new Promise<Record<string, unknown>[]>((resolve, reject) => {
            const r = tx.objectStore(name).getAll();
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
          });
        const [orders, movements, outbox] = await Promise.all([
          read('orders'),
          read('inventoryMovements'),
          read('outboxEvents'),
        ]);
        return { orders, movements, outbox };
      } finally {
        db.close();
      }
    });
  await expect.poll(async () => (await readFacts()).orders.length).toBe(1);
  const facts = await readFacts();
  expect(facts.orders[0]).toMatchObject({
    totalMinor: 42000,
    items: [
      {
        productId: PRODUCT,
        quantity: 2,
        unitPriceMinor: 12000,
        modifiers: [{ modifierId: extraId, quantity: 2, unitPriceMinor: 1500 }],
        removedIngredients: [{ id: mapped, inventoryItemId: onion }],
        itemNote: 'No salt, please',
      },
      { productId: PRODUCT, quantity: 1, unitPriceMinor: 12000, modifiers: [], itemNote: null },
    ],
  });
  expect(facts.outbox.filter((event) => event.eventType === 'ORDER_PLACED')).toHaveLength(1);
  // Only the plain product deducts base onion (1 portion), while the two
  // customized items retain two extra portions each (2*2*2=8 portions).
  expect(
    facts.movements.filter((m) => m.movementType === 'ORDER_RESERVATION' && m.itemId === onion),
  ).toMatchObject([{ reservedDeltaMicros: 9000000 }]);
});

test('Customize pencil and label remain inside their real action at narrow and zoom-equivalent cashier widths', async ({
  page,
  context,
  baseURL,
}, info) => {
  test.skip(
    info.project.name !== 'desktop-browser-fallback',
    'This case measures the full viewport matrix itself.',
  );
  test.setTimeout(90_000);
  await blockExternal(context);
  await seedBrowserFallback(page, baseURL!);
  await page.goto(baseURL!);
  await page.getByLabel('Enter PIN to Start Day').fill('1234');
  await page.getByRole('button', { name: 'Start Day' }).click();
  await page.waitForFunction(
    () =>
      document.querySelector('.welcome-action') !== null ||
      document.querySelector('[aria-label="Operations"]') !== null,
  );
  if (await page.locator('.welcome-action').isVisible())
    await page.locator('.welcome-action').click();
  await waitForActiveShell(page);
  const card = page.locator('.product-card').filter({ hasText: 'Single Smashed Patty' });
  await card.getByRole('button', { name: 'Add one Single Smashed Patty' }).click();
  await expect(card.locator('output')).toHaveText('1');
  const issues: string[] = [];
  // Layout widths corresponding to the reported 523px window at 100%, 125%
  // and 150% display/page scaling; include the compact native desktop rail.
  for (const [width, height] of [
    [523, 1332],
    [418, 1066],
    [349, 888],
    [320, 640],
    [768, 1024],
    [1024, 768],
    [1366, 768],
    [1440, 960],
  ]) {
    await page.setViewportSize({ width: width!, height: height! });
    const measure = async (button: Locator, label: string) => {
      const result = await button.evaluate((el) => {
        const bounds = el.getBoundingClientRect();
        const icon = el.querySelector('svg')!.getBoundingClientRect();
        const text = el.querySelector('span')!;
        const r = document.createRange();
        r.selectNodeContents(text);
        const glyphs = Array.from(r.getClientRects()).filter(
          (rect) => rect.width > 0 && rect.height > 0,
        );
        const inside = (rect: DOMRect) =>
          rect.left >= bounds.left - 1 &&
          rect.right <= bounds.right + 1 &&
          rect.top >= bounds.top - 1 &&
          rect.bottom <= bounds.bottom + 1;
        const actions = el.parentElement!,
          actionBounds = actions.getBoundingClientRect();
        const quantity = actions
          .querySelector('.line-quantity-stepper,.product-card-controls')!
          .getBoundingClientRect();
        const overlaps =
          quantity.left < bounds.right - 1 &&
          quantity.right > bounds.left + 1 &&
          quantity.top < bounds.bottom - 1 &&
          quantity.bottom > bounds.top + 1;
        return {
          width: bounds.width,
          height: bounds.height,
          icon: inside(icon),
          glyphs: glyphs.length > 0 && glyphs.every(inside),
          scroll: el.scrollWidth - el.clientWidth,
          rightGap: Math.abs(actionBounds.right - bounds.right),
          leftGap: Math.abs(actionBounds.left - quantity.left),
          sameRow: Math.abs(quantity.top - bounds.top) <= 1,
          roomForSameRow: actionBounds.width >= bounds.width + quantity.width + 12,
          groupFits:
            bounds.left >= actionBounds.left - 1 &&
            bounds.right <= actionBounds.right + 1 &&
            !overlaps,
        };
      });
      if (
        !result.icon ||
        !result.glyphs ||
        result.scroll > 1 ||
        !result.groupFits ||
        result.height < 40 ||
        (label === 'existing line' &&
          (result.rightGap > 1 || result.leftGap > 1 || (result.roomForSameRow && !result.sameRow)))
      )
        issues.push(width + ' ' + label + ' ' + JSON.stringify(result));
    };
    await measure(card.getByRole('button', { name: 'Customize', exact: true }), 'product card');
    const review = page.getByRole('button', { name: /Review & pay/ });
    if (await review.isVisible()) await review.click();
    else {
      const resize = page.getByRole('separator', { name: 'Resize Current Order' });
      if (await resize.isVisible()) {
        await resize.focus();
        await page.keyboard.press('Home');
      }
    }
    const cart = page
      .getByRole('complementary', { name: 'Current order' })
      .filter({ visible: true });
    const line = cart.locator('.cart-line').filter({ hasText: 'Single Smashed Patty' });
    const button = line.getByRole('button', { name: 'Customize', exact: true });
    await expect(button).toBeVisible();
    await measure(button, 'existing line');
    if ([523, 349, 1366].includes(width!))
      await page.screenshot({
        path: info.outputPath(`customize-bounds-${width}.png`),
        animations: 'disabled',
      });
    await button.click();
    const dialog = page.getByRole('dialog', { name: 'Single Smashed Patty' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    const overlay = page.getByRole('dialog', { name: 'Review & pay' });
    if (await overlay.isVisible())
      await overlay.getByRole('button', { name: 'Close', exact: true }).click();
  }
  expect(
    issues,
    'both Customize actions must contain their icon and label; existing-line action must align right with quantity left',
  ).toEqual([]);
});
