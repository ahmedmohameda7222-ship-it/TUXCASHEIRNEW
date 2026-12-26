import { ADMIN_PERMISSIONS, type AdminSessionPrincipal } from '@tux/admin-contracts';
import { describe, expect, it } from 'vitest';
import { ADMIN_ROUTES, ADMIN_NAV_GROUPS, routeIsPermitted } from './routes';

const owner: AdminSessionPrincipal = {
  employeeId: 'employee-1',
  businessId: 'business-1',
  role: 'OWNER',
  shopIds: ['c5579c9a-b2f2-5aa2-b1ed-a3a9b2492b46'],
  permissions: [...ADMIN_PERMISSIONS],
};
const removed = ['/audit', '/alerts', '/devices', '/approvals', '/approvals/rules'];
describe('owner-approved retired Admin workspaces', () => {
  it('removes navigation and denies direct links including subpages, even for an owner', () => {
    for (const path of [
      ...removed,
      '/devices/list',
      '/devices/printers',
      '/devices/opening-closing',
      '/devices/manager-log',
      '/devices/example',
      '/audit/example',
      '/approvals/example',
    ]) {
      expect(routeIsPermitted(owner, path)).toBe(false);
    }
    expect(ADMIN_ROUTES.some((r) => removed.includes(r.path))).toBe(false);
    expect(
      ADMIN_NAV_GROUPS.flatMap((g) => [...g.paths]).some((path) => removed.includes(path)),
    ).toBe(false);
  });
  it('preserves integrated business workspaces without a Settings destination', () => {
    for (const path of [
      '/orders',
      '/catalog/products',
      '/inventory',
      '/purchasing',
      '/finance',
      '/finance/end-day',
      '/whatsapp',
    ]) {
      expect(routeIsPermitted(owner, path)).toBe(true);
    }
    expect(routeIsPermitted(owner, '/settings')).toBe(false);
    expect(ADMIN_ROUTES.some((r) => r.path === '/settings')).toBe(false);
  });
});
