import { describe, expect, it, vi } from 'vitest';
import { deliveryQuoteKey, parseDeliveryQuote, requestDeliveryQuote } from './delivery-checkout';
const id = 'c3300000-0000-4000-8000-000000000001';
const zone = 'c3300000-0000-4000-8000-000000000002';
const shop = 'c3300000-0000-4000-8000-000000000003';
const items = [
  {
    productId: zone,
    quantity: 1,
    addonProductIds: [],
    modifierSelections: [],
    comboBeverageProductId: null,
    note: null,
  },
];
const quote = {
  schemaVersion: 1,
  deliveryAddressId: id,
  deliveryAddressRevision: 2,
  zoneId: zone,
  zoneName: 'Zone A',
  feeMinor: 2500,
  itemsSubtotalMinor: 10000,
  serviceChargeMinor: 500,
  taxMinor: 1470,
  totalMinor: 14470,
  allowedPaymentPreferences: ['CASH', 'INSTAPAY', 'MIXED'],
};
const selection = { id, revision: 2 };
describe('server-authoritative delivery checkout quote', () => {
  it('accepts only exact address revision and integer fee-inclusive total', () => {
    expect(parseDeliveryQuote(quote, selection)).toEqual(quote);
    expect(() => parseDeliveryQuote({ ...quote, deliveryAddressRevision: 1 }, selection)).toThrow();
    expect(() => parseDeliveryQuote({ ...quote, totalMinor: 11970 }, selection)).toThrow();
    expect(() => parseDeliveryQuote({ ...quote, feeMinor: 25.5 }, selection)).toThrow();
    expect(() =>
      parseDeliveryQuote({ ...quote, allowedPaymentPreferences: ['CARD'] }, selection),
    ).toThrow();
    expect(() =>
      parseDeliveryQuote({ ...quote, allowedPaymentPreferences: ['CASH', 'CASH'] }, selection),
    ).toThrow();
  });
  it('binds quote to user, address revision, cart, and shop', () => {
    const key = deliveryQuoteKey(id, shop, selection, items);
    expect(deliveryQuoteKey(id, shop, { ...selection, revision: 3 }, items)).not.toBe(key);
    expect(deliveryQuoteKey(zone, shop, selection, items)).not.toBe(key);
    expect(deliveryQuoteKey(id, shop, selection, [{ ...items[0]!, quantity: 2 }])).not.toBe(key);
  });
  it('quotes using owned address identity only, no client location or fee', async () => {
    const fetcher = vi.fn(async () => Response.json(quote));
    await expect(
      requestDeliveryQuote({
        url: 'https://fixture.invalid',
        shopId: shop,
        address: selection,
        items,
        accessToken: 'fixture-token',
        fetcher,
      }),
    ).resolves.toEqual(quote);
    const call = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[1].headers).toMatchObject({ Authorization: 'Bearer fixture-token' });
    expect(JSON.parse(String(call[1].body))).toEqual({
      action: 'QUOTE_DELIVERY',
      schemaVersion: 1,
      shopId: shop,
      deliveryAddressId: id,
      deliveryAddressRevision: 2,
      items,
    });
  });
  it('maps rejected quotes to safe machine codes', async () => {
    const fetcher = vi.fn(async () =>
      Response.json(
        { schemaVersion: 1, error: { code: 'delivery_unavailable', detail: 'private' } },
        { status: 409 },
      ),
    );
    await expect(
      requestDeliveryQuote({
        url: 'https://fixture.invalid',
        shopId: shop,
        address: selection,
        items,
        accessToken: 'fixture-token',
        fetcher,
      }),
    ).rejects.toMatchObject({ code: 'delivery_unavailable' });
  });
});
