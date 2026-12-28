import { describe, expect, it } from 'vitest';
import { parseOnlineDeliveryQuoteV1 } from './index';
const quote = {
  schemaVersion: 1,
  deliveryAddressId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  deliveryAddressRevision: 2,
  zoneId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeef',
  zoneName: 'Area',
  feeMinor: 3000,
  itemsSubtotalMinor: 19000,
  serviceChargeMinor: 100,
  taxMinor: 200,
  totalMinor: 22300,
  allowedPaymentPreferences: ['CASH', 'INSTAPAY', 'MIXED'],
};
describe('trusted delivery quote response', () => {
  it('parses exact authoritative amounts', () =>
    expect(parseOnlineDeliveryQuoteV1(quote)).toEqual(quote));
  it.each([
    { totalMinor: 22000 },
    { deliveryAddressRevision: 0 },
    { allowedPaymentPreferences: ['MIXED'] },
    { allowedPaymentPreferences: ['CASH', 'CASH'] },
    { feeMinor: -1 },
    { address: 'leak' },
  ])('rejects invalid quote %j', (override) =>
    expect(() => parseOnlineDeliveryQuoteV1({ ...quote, ...override })).toThrow(),
  );
});
