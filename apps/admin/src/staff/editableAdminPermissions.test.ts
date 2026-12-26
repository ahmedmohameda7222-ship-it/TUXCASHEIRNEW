import { ADMIN_PERMISSIONS } from '@tux/admin-contracts';
import { expect, test } from 'vitest';
import { EDITABLE_ADMIN_PERMISSIONS } from './editableAdminPermissions';
test('hides only permissions for retired Admin sections without changing authorization identifiers', () => {
  expect(EDITABLE_ADMIN_PERMISSIONS).toEqual(
    ADMIN_PERMISSIONS.filter((key) => !/^(alerts|devices|audit|approvals)\./.test(key)),
  );
  expect(EDITABLE_ADMIN_PERMISSIONS).toContain('orders.view');
  expect(EDITABLE_ADMIN_PERMISSIONS).toContain('inventory.adjust');
  expect(EDITABLE_ADMIN_PERMISSIONS).toContain('finance.adjust');
});
