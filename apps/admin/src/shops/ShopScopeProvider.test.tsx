import { describe, expect, it } from 'vitest';

import type { AdminSessionPrincipal, ShopScope } from '@tux/admin-contracts';
import {
  activeShopIds,
  initialShopScope,
  reconcileShopScope,
  requireConcreteShop,
  validateShopScope,
} from './ShopScopeProvider';

const manager: AdminSessionPrincipal = {
  employeeId: 'employee-1',
  businessId: 'business-1',
  role: 'MANAGER',
  permissions: ['orders.view'],
  shopIds: ['shop-a', 'shop-b'],
};

describe('Admin shop scope', () => {
  it('opens a one-shop user directly in that shop', () => {
    expect(initialShopScope({ ...manager, shopIds: ['shop-a'] })).toEqual({
      kind: 'shop',
      shopId: 'shop-a',
    });
  });

  it('never permits a non-OWNER All Shops scope', () => {
    expect(() => validateShopScope(manager, { kind: 'all-shops' })).toThrow(/all_shops_forbidden/);
  });

  it('allows OWNER aggregate scope but requires a concrete shop for mutation', () => {
    const owner: AdminSessionPrincipal = {
      ...manager,
      role: 'OWNER',
      shopIds: ['shop-a', 'shop-b'],
    };
    const scope: ShopScope = { kind: 'all-shops' };
    expect(validateShopScope(owner, scope)).toEqual(scope);
    expect(() => requireConcreteShop(scope)).toThrow(/concrete_shop_required/);
  });

  it('chooses the active authorized shop even when archived shops precede it', () => {
    const owner: AdminSessionPrincipal = {
      ...manager,
      role: 'OWNER',
      shopIds: ['archived', 'maadi'],
      shopSummaries: [
        { id: 'archived', name: 'Old branch', active: false, temporaryClosed: false },
        { id: 'maadi', name: 'TUX Maadi', active: true, temporaryClosed: false },
        { id: 'foreign', name: 'Unauthorized', active: true, temporaryClosed: false },
      ],
    };
    expect(activeShopIds(owner)).toEqual(['maadi']);
    expect(initialShopScope(owner)).toEqual({ kind: 'shop', shopId: 'maadi' });
    expect(reconcileShopScope(owner, { kind: 'shop', shopId: 'archived' })).toEqual({
      kind: 'shop',
      shopId: 'maadi',
    });
    expect(reconcileShopScope(owner, { kind: 'all-shops' })).toEqual({
      kind: 'shop',
      shopId: 'maadi',
    });
    expect(reconcileShopScope(owner, { kind: 'shop', shopId: 'foreign' })).toEqual({
      kind: 'shop',
      shopId: 'maadi',
    });
    expect(owner.shopIds).toEqual(['archived', 'maadi']);
    expect(validateShopScope(owner, { kind: 'shop', shopId: 'archived' })).toEqual({
      kind: 'shop',
      shopId: 'archived',
    });
  });
  it('temporarily closed active shops remain selectable, unknown metadata is not exposed', () => {
    const principal: AdminSessionPrincipal = {
      ...manager,
      shopSummaries: [{ id: 'shop-b', name: 'Active closed', active: true, temporaryClosed: true }],
    };
    expect(activeShopIds(principal)).toEqual(['shop-b']);
    expect(initialShopScope(principal)).toEqual({ kind: 'shop', shopId: 'shop-b' });
    expect(activeShopIds(manager)).toEqual(['shop-a', 'shop-b']);
  });
  it('rejects a selected shop outside the resolved principal scope', () => {
    expect(() => validateShopScope(manager, { kind: 'shop', shopId: 'shop-z' })).toThrow(
      /shop_forbidden/,
    );
  });
});
