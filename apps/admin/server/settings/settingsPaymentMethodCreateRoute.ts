import type { PaymentMethodCreateInput } from '@tux/admin-contracts';

import type { AdminSessionContext } from '../adminAuthService.js';
import { requirePermission } from '../authorization.js';
type PaymentMethodCreateResult =
  | { ok: true; paymentMethodId: string; editVersion: number; idempotentReplay?: boolean }
  | { ok: false; code: string; currentVersion?: number };
import type { AdminSupabaseClient } from '../supabaseAdmin.js';

export async function executeSettingsPaymentMethodCreate(
  client: AdminSupabaseClient,
  context: AdminSessionContext,
  command: PaymentMethodCreateInput & { requesterPin?: string },
): Promise<PaymentMethodCreateResult> {
  requirePermission(context.principal, 'settings.manage', command.shopId);
  return client.rpc<PaymentMethodCreateResult>('create_admin_payment_method_v2', {
    p_employee_id: context.principal.employeeId,
    p_shop_id: command.shopId,
    p_display_name: command.displayName,
    p_logic_type: command.logicType,
    p_active: command.active,
    p_sort_order: command.sortOrder,
    p_channel: command.channel,
    p_requires_reference: command.requiresReference,
    p_manual_confirmation_required: command.manualConfirmationRequired,
    p_refund_allowed: command.refundAllowed,
    p_expected_settings_version: command.expectedSettingsVersion,
    p_command_id: command.commandId,
  });
}
