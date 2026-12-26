import { describe, expect, it } from 'vitest';
import type { AdminSessionPrincipal } from '@tux/admin-contracts';
import { authorizeHomeSnapshot } from './homeSnapshot.js';
const shop = '11111111-1111-4111-8111-111111111111';
const principal = {
  permissions: ['reports.view', 'finance.view', 'orders.view', 'inventory.view', 'staff.view'],
} as AdminSessionPrincipal;
const data = {
  ok: true,
  shopId: shop,
  today: '2026-12-26',
  asOf: '2026-12-26T19:00:00+00:00',
  day: null,
  netSalesMinor: 123,
  paidOrderCount: 1,
  paymentMethods: [],
  activeOrderCount: 1,
  pendingOnlineCount: 3,
  lowStockCount: 1,
  outOfStockCount: 2,
  staff: [{ id: shop, name: 'Hassan', startedAt: '2026-12-26T18:00:00+00:00', pinHash: 'private' }],
  secret: 'ignored',
};
describe('Home snapshot authority', () => {
  it('returns only declared fields, preserves amounts and strips hidden worker data', () => {
    const result = authorizeHomeSnapshot(principal, shop, data);
    expect(result.netSalesMinor).toBe(123);
    expect(result.staff?.[0]).toEqual({
      id: shop,
      name: 'Hassan',
      startedAt: '2026-12-26T18:00:00+00:00',
    });
    expect(result).not.toHaveProperty('secret');
  });
  it('denies by default each domain even if database sends it', () => {
    const result = authorizeHomeSnapshot(
      { ...principal, permissions: ['reports.view'] },
      shop,
      data,
    );
    for (const field of [
      'netSalesMinor',
      'paidOrderCount',
      'paymentMethods',
      'activeOrderCount',
      'pendingOnlineCount',
      'lowStockCount',
      'outOfStockCount',
      'staff',
    ])
      expect(result).toHaveProperty(field, null);
  });
  it('rejects a wrong shop, malformed or unsafe monetary values', () => {
    expect(() => authorizeHomeSnapshot(principal, 'wrong', data)).toThrow('home_scope_mismatch');
    expect(() =>
      authorizeHomeSnapshot(principal, shop, {
        ...data,
        netSalesMinor: Number.MAX_SAFE_INTEGER + 1,
      }),
    ).toThrow();
    expect(() =>
      authorizeHomeSnapshot(principal, shop, { ...data, activeOrderCount: -1 }),
    ).toThrow();
  });
});
