import type { AdminSessionContext } from '../adminAuthService.js';
import { requirePermission } from '../authorization.js';
import type { SettingsPublishResult } from '@tux/admin-contracts';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import { createSettingsService, createSupabaseSettingsStore } from './settingsService.js';

type RatePreview =
  | { ok: true; ratesChanged: boolean; payloadFingerprint: string }
  | { ok: false; code: string; currentVersion?: number };

export async function executeSettingsCheckoutRatePublish(
  client: AdminSupabaseClient,
  context: AdminSessionContext,
  command: { shopId: string; expectedSettingsVersion: number; requesterPin?: string },
): Promise<SettingsPublishResult> {
  const principal = context.principal;
  requirePermission(principal, 'settings.manage', command.shopId);
  const preview = await client.rpc<RatePreview>('preview_admin_checkout_rate_publish_v1', {
    p_employee_id: principal.employeeId,
    p_shop_id: command.shopId,
    p_expected_settings_version: command.expectedSettingsVersion,
  });
  if (!preview.ok) return preview;
  if (
    !/^[a-f0-9]{32}$/.test(preview.payloadFingerprint) ||
    typeof preview.ratesChanged !== 'boolean'
  ) {
    return { ok: false, code: 'checkout_rate_preview_invalid' };
  }
  return createSettingsService(createSupabaseSettingsStore(client)).publishSettings(
    command.shopId,
    command.expectedSettingsVersion,
    principal,
  );
}
