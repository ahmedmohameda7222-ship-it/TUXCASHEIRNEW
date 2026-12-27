import { z } from 'zod';
import type {
  AdminOfflineConflicts,
  AdminSessionPrincipal,
  ResolveOfflineConflictResult,
} from '@tux/admin-contracts';
import { AdminAuthorizationError, requirePermission } from '../authorization.js';
import { adminIsoTimestamp } from '../adminValidation.js';
import { sendJson, type AdminResponse } from '../http.js';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
const id = z.guid();
const positive = z.number().safe().int().positive();
const revision = z.number().safe().int().nonnegative();
const decision = z.enum([
  'CONFIRM_LOCAL_SALE',
  'CONFIRM_LOCAL_SALE_FROM_COUNT',
  'CONFIRM_CANONICAL',
]);
const timestamp = adminIsoTimestamp(true);
const schema = z.object({
  ok: z.literal(true),
  conflicts: z.array(
    z.object({
      id,
      kind: z.enum(['STOCK_SHORTAGE', 'LIFECYCLE_CONFLICT']),
      status: z.enum(['AWAITING_EVIDENCE', 'UNRESOLVED', 'RESOLVED']),
      orderId: id,
      businessDayId: id,
      businessDayDate: z.string().date().nullable(),
      displayOrderNo: positive.nullable(),
      localRevision: revision.nullable(),
      localStatus: z.string().nullable(),
      canonicalStatus: z.string().nullable(),
      totalMinor: z.number().safe().int().nonnegative().nullable(),
      detectedAt: timestamp,
      dayClosed: z.boolean(),
      availableDecisions: z.array(decision),
      reason: z.string(),
      resolvedAt: timestamp.nullable(),
      inventoryRequirements: z.array(
        z.object({
          inventoryItemId: id,
          itemName: z.string().min(1),
          unitLabel: z.string().min(1),
          requiredMicros: positive,
          candidates: z.array(
            z.object({
              movementId: id,
              createdAt: timestamp,
              remainingMicros: positive,
              note: z.string().nullable(),
            }),
          ),
        }),
      ),
    }),
  ),
});
const inputSchema = z
  .strictObject({
    view: z.literal('resolve-offline-conflict'),
    shopId: id,
    conflictId: id,
    commandId: id,
    decision,
    expectedLocalRevision: revision,
    note: z.string().trim().min(1).max(500),
    countAllocations: z.array(z.strictObject({ movementId: id, quantityMicros: positive })),
  })
  .refine((value) =>
    value.decision === 'CONFIRM_LOCAL_SALE_FROM_COUNT'
      ? value.countAllocations.length > 0 &&
        new Set(value.countAllocations.map((v) => v.movementId)).size ===
          value.countAllocations.length
      : value.countAllocations.length === 0,
  );
const resultSchema = z.object({
  ok: z.literal(true),
  conflictId: id,
  idempotentReplay: z.boolean().optional(),
});
function requireOwner(principal: AdminSessionPrincipal, shopId: string) {
  if (principal.role !== 'OWNER') throw new AdminAuthorizationError('owner_access_forbidden');
  requirePermission(principal, 'reports.view', shopId);
}
const conflicts = new Set([
  'conflict_already_resolved',
  'evidence_not_ready',
  'decision_not_available',
  'command_id_conflict',
  'stock_reconciliation_required',
  'canonical_state_changed',
  'payment_mapping_required',
  'reconciliation_required',
  'invalid_count_allocation',
  'count_allocation_conflict',
  'evidence_changed',
]);
function failureStatus(code: string) {
  if (code === 'permission_forbidden' || code === 'shop_forbidden') return 403;
  if (code === 'conflict_not_found') return 404;
  if (conflicts.has(code)) return 409;
  if (code === 'invalid_resolution_note') return 400;
  return 502;
}
export async function readOfflineConflicts(
  client: Pick<AdminSupabaseClient, 'rpc'>,
  principal: AdminSessionPrincipal,
  shopId: string,
): Promise<AdminOfflineConflicts> {
  requireOwner(principal, shopId);
  const raw = await client.rpc<Record<string, unknown>>('read_admin_offline_conflicts_v1', {
    p_actor_employee_id: principal.employeeId,
    p_shop_id: shopId,
  });
  if (raw['ok'] !== true) {
    if (raw['code'] === 'permission_forbidden')
      throw new AdminAuthorizationError('permission_forbidden');
    throw new Error('offline_conflict_unavailable');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error('offline_conflict_contract_invalid');
  return {
    ok: true,
    conflicts: parsed.data.conflicts
      .filter((c) => c.status !== 'RESOLVED')
      .map((c) => ({
        ...c,
        availableDecisions:
          c.status === 'UNRESOLVED' && c.localRevision !== null
            ? [...new Set(c.availableDecisions)]
            : [],
      })),
  };
}
export async function handleOfflineConflictResolution(
  client: Pick<AdminSupabaseClient, 'rpc'>,
  principal: AdminSessionPrincipal,
  body: Record<string, unknown>,
  response: AdminResponse,
) {
  const input = inputSchema.parse(body);
  requireOwner(principal, input.shopId);
  const result = await client.rpc<Record<string, unknown>>('resolve_admin_offline_conflict_v1', {
    p_actor_employee_id: principal.employeeId,
    p_shop_id: input.shopId,
    p_conflict_id: input.conflictId,
    p_command_id: input.commandId,
    p_decision: input.decision,
    p_expected_local_revision: input.expectedLocalRevision,
    p_note: input.note,
    p_count_allocations: input.countAllocations,
  });
  if (result['ok'] !== true) {
    const code = typeof result['code'] === 'string' ? result['code'] : '';
    const status = failureStatus(code);
    sendJson(response, status, { error: status === 502 ? 'offline_conflict_unavailable' : code });
    return;
  }
  const parsed = resultSchema.safeParse(result);
  if (!parsed.success || parsed.data.conflictId !== input.conflictId)
    throw new Error('offline_conflict_contract_invalid');
  const data: ResolveOfflineConflictResult = {
    ok: true,
    conflictId: parsed.data.conflictId,
    ...(parsed.data.idempotentReplay === undefined
      ? {}
      : { idempotentReplay: parsed.data.idempotentReplay }),
  };
  sendJson(response, 200, data);
}
