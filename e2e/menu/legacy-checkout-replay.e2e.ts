import { expect, test } from '@playwright/test';
import catalog from './fixtures/approved-v14-catalog.json';

const orderUrl = 'https://orders.test/functions/v1/order-intake';
const storageKey = 'tux:menu:pending-online-order-attempt:v1';
const productId = '352b11c1-16be-5ef3-99fc-f7f4e597d75d';
const idempotencyKey = '90000000-0000-4000-8000-000000000011';
const original = {
  schemaVersion: 1,
  shopId: '11111111-1111-4111-8111-111111111111',
  customer: { name: 'Previous fixture customer', phone: '01012345678', address: null },
  fulfillmentPreference: 'PICKUP',
  paymentPreference: 'MIXED',
  items: [
    {
      productId,
      quantity: 1,
      addonProductIds: [],
      modifierSelections: [],
      comboBeverageProductId: null,
      note: null,
    },
  ],
  orderNote: null,
};
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};

for (const accepted of [true, false]) {
  test(`pre-intent cached request survives upgrade: ${accepted ? 'exact receipt replay' : 'ambiguous rejection preserves identity'}`, async ({
    page,
  }) => {
    await page.route(/^https:\/\//, (route) => route.abort());
    await page.route('https://catalog.test/functions/v1/catalog-public**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: cors,
        body: JSON.stringify(catalog),
      }),
    );
    const sent: unknown[] = [];
    await page.route(orderUrl, async (route) => {
      if (route.request().method() === 'OPTIONS')
        return route.fulfill({ status: 204, headers: cors });
      expect(route.request().headers().authorization).toBeUndefined();
      sent.push(route.request().postDataJSON());
      return route.fulfill({
        status: accepted ? 200 : 409,
        contentType: 'application/json',
        headers: cors,
        body: JSON.stringify(
          accepted
            ? {
                schemaVersion: 1,
                requestId: '90000000-0000-4000-8000-000000000001',
                status: 'PENDING',
                orderNumber: 'ON-14',
                trackingToken: 'a'.repeat(64),
              }
            : {
                schemaVersion: 1,
                error: {
                  code: 'invalid_request',
                  message:
                    'Reload the menu to review your order total and payment before submitting.',
                },
              },
        ),
      });
    });
    await page.goto('/order-now');
    await page.locator(`[data-product="${productId}"]`).click();
    await page
      .getByRole('dialog', { name: 'TUXIFY Double' })
      .getByRole('button', { name: /^Add ·/ })
      .click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const originalCart = await page.evaluate(() => localStorage.getItem('tux-cart'));
    // Match old main's persisted shape: no quote, allocation or cart snapshot.
    await page.evaluate(
      ({ storageKey, original, idempotencyKey }) => {
        localStorage.setItem(
          storageKey,
          JSON.stringify({
            fingerprint: JSON.stringify(original),
            idempotencyKey,
            customerAuthUserId: null,
          }),
        );
      },
      { storageKey, original, idempotencyKey },
    );
    await page.reload();
    await page.getByRole('button', { name: 'Cart', exact: true }).click();
    await expect(
      page.getByText('A previous order may have reached TUX.', { exact: false }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Retry previous order', exact: true }).click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toEqual({ ...original, idempotencyKey });
    if (accepted) {
      await expect(page.getByText('ON-14', { exact: true })).toBeVisible();
      expect(await page.evaluate((key) => localStorage.getItem(key), storageKey)).toBeNull();
    } else {
      await expect(page.getByRole('alert')).toContainText('TUX could not accept this order');
      await expect(
        page.getByRole('region', { name: 'Previous checkout recovery' }).getByRole('status'),
      ).toContainText('A previous order may have reached TUX.');
      expect(
        await page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key)!).idempotencyKey,
          storageKey,
        ),
      ).toBe(idempotencyKey);
      await page.getByRole('button', { name: 'Retry previous order', exact: true }).click();
      await expect.poll(() => sent.length).toBe(2);
      expect(sent[1]).toEqual(sent[0]);
      await expect(page.getByRole('heading', { name: 'Order received', exact: true })).toHaveCount(
        0,
      );
    }
    // The old record does not contain a trustworthy original cart snapshot;
    // a newer cart must not be deleted even when the old order is confirmed.
    expect(await page.evaluate(() => localStorage.getItem('tux-cart'))).toBe(originalCart);
  });
}
