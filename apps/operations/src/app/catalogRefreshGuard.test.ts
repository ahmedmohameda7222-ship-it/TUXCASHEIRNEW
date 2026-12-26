import { describe, expect, it } from 'vitest';
import { canAdoptCatalogRevision } from './catalogRefreshGuard';
const base = {
  shopId: 'shop',
  eventShopId: 'shop',
  currentVersion: 4,
  incomingVersion: 5,
  meaningfulDraft: false,
  busy: false,
};
describe('catalog refresh never interrupts active cashier work', () => {
  it('adopts a strictly newer revision when the cart is empty and idle', () => {
    expect(canAdoptCatalogRevision(base)).toBe(true);
  });
  it('defers same/older revision, other shop, meaningful cart, or active editing', () => {
    for (const change of [
      { incomingVersion: 4 },
      { incomingVersion: 3 },
      { eventShopId: 'other' },
      { meaningfulDraft: true },
      { busy: true },
      { incomingVersion: NaN },
    ]) {
      expect(canAdoptCatalogRevision({ ...base, ...change })).toBe(false);
    }
  });
});
