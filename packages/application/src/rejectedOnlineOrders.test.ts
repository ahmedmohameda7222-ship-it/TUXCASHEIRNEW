import { describe, expect, it } from 'vitest';
import { parseRejectedOnlineOrderSnapshot } from './rejectedOnlineOrders';
const shop = '11111111-1111-4111-8111-111111111111';
const row = {
  requestId: '33333333-3333-4333-8333-333333333333',
  shopId: shop,
  onlineOrderNumber: 'ON-7',
  fulfillmentPreference: 'PICKUP',
  customerName: 'عميل',
  normalizedPhone: '01012345678',
  resolvedAt: '2026-12-28T00:02:00.123Z',
  customerRejectionReason: 'المطبخ أغلق',
};
const envelope = (...requests: unknown[]) => ({ schemaVersion: 1, requests });
describe('rejected online order history boundary', () => {
  it('retains the customer-visible reason and reference without inventing legacy fields', () => {
    expect(parseRejectedOnlineOrderSnapshot(envelope(row), shop)).toEqual(envelope(row));
    const legacy = {
      ...row,
      onlineOrderNumber: null,
      normalizedPhone: null,
      customerRejectionReason: null,
    };
    expect(parseRejectedOnlineOrderSnapshot(envelope(legacy), shop)).toEqual(envelope(legacy));
    expect(parseRejectedOnlineOrderSnapshot(envelope(), shop)).toEqual(envelope());
  });
  it('fails closed for malformed, foreign, extra/sensitive and duplicated rows', () => {
    for (const candidate of [
      envelope({ ...row, trackingToken: 'secret' }),
      envelope({ ...row, shopId: '22222222-2222-4222-8222-222222222222' }),
      envelope(row, row),
      envelope({ ...row, onlineOrderNumber: 'ON-0007' }),
      envelope({ ...row, customerRejectionReason: 'x'.repeat(241) }),
      envelope({ ...row, resolvedAt: '2026-02-31T00:02:00Z' }),
      envelope({ ...row, resolvedAt: 'yesterday' }),
      { ...envelope(row), token: 'secret' },
      envelope(...Array.from({ length: 101 }, () => row)),
    ])
      expect(() => parseRejectedOnlineOrderSnapshot(candidate, shop)).toThrow();
    expect(() =>
      parseRejectedOnlineOrderSnapshot(
        envelope(row, {
          ...row,
          requestId: '44444444-4444-4444-8444-444444444444',
          shopId: '22222222-2222-4222-8222-222222222222',
        }),
      ),
    ).toThrow();
  });
});
