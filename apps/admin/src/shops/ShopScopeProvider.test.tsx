import { describe, expect, it } from 'vitest';
import type { AdminSessionPrincipal } from '@tux/admin-contracts';
import { initialShopScope } from './ShopScopeProvider';
const owner: AdminSessionPrincipal = {
  employeeId: 'employee-1',
  businessId: 'business-1',
  role: 'OWNER',
  permissions: ['orders.view'],
  shopIds: ['archived', 'maadi'],
  shopSummaries: [
    { id: 'archived', name: 'Old branch', active: false, temporaryClosed: false },
    { id: 'maadi', name: 'TUX Maadi', active: true, temporaryClosed: false },
  ],
};
describe('single restaurant Admin scope', () => {
  it('resolves sole active authorized restaurant, ignores archived and foreign rows', () => {
    expect(
      initialShopScope({
        ...owner,
        shopSummaries: [
          ...owner.shopSummaries!,
          { id: 'foreign', name: 'Foreign', active: true, temporaryClosed: false },
        ],
      }),
    ).toEqual({ kind: 'shop', shopId: 'maadi' });
  });
  it('fails closed on no active restaurant and conflicting active restaurants', () => {
    expect(initialShopScope({ ...owner, shopSummaries: [] })).toEqual({ kind: 'unavailable' });
    expect(
      initialShopScope({
        ...owner,
        shopSummaries: owner.shopSummaries!.map((s) => ({ ...s, active: true })),
      }),
    ).toEqual({ kind: 'unavailable' });
  });
  it('permits a temporarily closed restaurant, not an archived one', () => {
    expect(
      initialShopScope({
        ...owner,
        shopSummaries: owner.shopSummaries!.map((s) => ({ ...s, temporaryClosed: true })),
      }),
    ).toEqual({ kind: 'shop', shopId: 'maadi' });
  });
  it('does not silently choose from ambiguous historical IDs when summaries are absent', () => {
    const { shopSummaries: _, ...legacy } = owner;
    void _;
    expect(initialShopScope(legacy)).toEqual({ kind: 'unavailable' });
    expect(initialShopScope({ ...legacy, shopIds: ['maadi'], shopSummaries: [] })).toEqual({
      kind: 'shop',
      shopId: 'maadi',
    });
    expect(initialShopScope({ ...legacy, shopIds: ['maadi'] })).toEqual({
      kind: 'shop',
      shopId: 'maadi',
    });
  });
});
