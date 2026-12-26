import type { ShopLifecycleUpdateInput, ShopManagementWriteResult } from '@tux/admin-contracts';

import type { AdminSessionContext } from '../adminAuthService.js';
import { requirePermission } from '../authorization.js';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import { updateShopLifecycle } from './settingsShopManagement.js';

/**
 * Every Settings lifecycle command goes through the same policy gate as the
 * trusted SQL mutator. No browser-provided approval assertion is accepted.
 */
export async function executeShopLifecycleSettingsCommand(
  client: AdminSupabaseClient,
  context: AdminSessionContext,
  command: ShopLifecycleUpdateInput,
): Promise<ShopManagementWriteResult> {
  requirePermission(context.principal, 'shops.manage', command.shopId);
  return updateShopLifecycle(client, command, context.principal);
}
