import { ADMIN_PERMISSIONS } from '@tux/admin-contracts';

// Keep historical permission keys in the shared authorization contract, but
// never offer assignments for administrative workspaces that no longer exist.
const retiredGroups = new Set(['alerts', 'devices', 'audit', 'approvals']);
export const EDITABLE_ADMIN_PERMISSIONS = ADMIN_PERMISSIONS.filter(
  (permission) => !retiredGroups.has(permission.split('.')[0]!),
);
