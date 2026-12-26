import type { PaymentMethodEditInput } from '@tux/admin-contracts';

import type { AdminSessionContext } from '../adminAuthService.js';
import { requirePermission } from '../authorization.js';
type SettingsPaymentMethodResult =
  | { ok: true; editVersion: number; idempotentReplay?: boolean }
  | { ok: false; code: string; currentVersion?: number };
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import { createSettingsService, createSupabaseSettingsStore } from './settingsService.js';

export async function executeSettingsPaymentMethodCommand(
  client: AdminSupabaseClient,
  context: AdminSessionContext,
  command: PaymentMethodEditInput & { requesterPin?: string },
): Promise<SettingsPaymentMethodResult> {
  requirePermission(context.principal, 'settings.manage', command.shopId);
  return createSettingsService(createSupabaseSettingsStore(client)).updatePaymentMethod(
    command,
    context.principal,
  );
}
