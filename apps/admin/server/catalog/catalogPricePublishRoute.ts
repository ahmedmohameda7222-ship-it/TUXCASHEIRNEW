import type { CatalogPublishResult } from '@tux/admin-contracts';

import type { AdminSessionContext } from '../adminAuthService.js';
import { requirePermission } from '../authorization.js';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
type CatalogPricePublishResult =
  | CatalogPublishResult
  | { ok: false; code: string; currentVersion?: number; currentDraftRevision?: number };

type CatalogPricePreview =
  | { ok: true; shopId: string; maxPriceDeltaMinor: number; candidateFingerprint: string }
  | { ok: false; code: string; currentVersion?: number; currentDraftRevision?: number };

export async function executeCatalogPricePublish(
  client: AdminSupabaseClient,
  context: AdminSessionContext,
  command: {
    shopId: string;
    draftId: string;
    expectedDraftRevision: number;
    expectedVersion: number;
    requesterPin?: string;
  },
): Promise<CatalogPricePublishResult> {
  const actor = context.principal;
  requirePermission(actor, 'catalog.publish', command.shopId);
  const preview = await client.rpc<CatalogPricePreview>('preview_admin_catalog_price_publish_v1', {
    p_employee_id: actor.employeeId,
    p_draft_id: command.draftId,
    p_expected_draft_revision: command.expectedDraftRevision,
    p_expected_publish_version: command.expectedVersion,
  });
  if (!preview.ok) return preview;
  if (
    preview.shopId !== command.shopId ||
    !Number.isSafeInteger(preview.maxPriceDeltaMinor) ||
    preview.maxPriceDeltaMinor < 0 ||
    !/^[a-f0-9]{32}$/.test(preview.candidateFingerprint)
  ) {
    return { ok: false, code: 'catalog_price_preview_invalid' };
  }
  return client.rpc<CatalogPublishResult>('publish_catalog_draft_v1', {
    p_employee_id: actor.employeeId,
    p_draft_id: command.draftId,
    p_expected_draft_revision: command.expectedDraftRevision,
    p_expected_base_publish_version: command.expectedVersion,
  });
}
