import { z } from 'zod';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import type { DailyCloseLateAdjustmentState } from '@tux/admin-contracts';

const uuid = z.guid();
const daysSchema = z.array(
  z.object({ businessDayId: uuid, businessDayStatus: z.enum(['OPEN', 'CLOSED']) }).passthrough(),
);
const adjustmentSchema = z.object({
  conflictId: uuid,
  orderId: uuid,
  totalMinor: z.number().safe().int().nonnegative(),
  recordedAt: z.iso.datetime({ offset: true }),
  ownerEmployeeId: uuid,
  ownerDisplayName: z.string().trim().min(1).nullable().default(null),
  orderNo: z.number().int().safe().nonnegative().nullable().default(null),
});
const batchSchema = z.object({
  ok: z.literal(true),
  byDay: z.record(uuid, z.array(adjustmentSchema)),
});

/** Supplemental read-only facts from one stable database statement. A failed or partial batch must
 * not overwrite the recorded close or be interpreted as zero late sales. */
function attachLateOfflineAdjustments(
  principal: { role: string },
  result: Record<string, unknown>,
  response: unknown,
): Record<string, unknown> {
  if (result['ok'] !== true) return result;
  const parsedDays = daysSchema.safeParse(result['days']);
  if (!parsedDays.success) return result;
  const dates = parsedDays.data;
  const closedIds = dates
    .filter((day) => day.businessDayStatus === 'CLOSED')
    .map((day) => day.businessDayId);
  if (!closedIds.length) return result;
  const decorate = (status: DailyCloseLateAdjustmentState) => ({
    ...result,
    days: dates.map((day) =>
      day.businessDayStatus === 'CLOSED' ? { ...day, lateOfflineAdjustments: status } : day,
    ),
  });
  if (principal.role !== 'OWNER') return decorate({ status: 'restricted' });
  if (closedIds.length > 367 || new Set(closedIds).size !== closedIds.length)
    return decorate({ status: 'unavailable' });
  const parsed = batchSchema.safeParse(response);
  if (!parsed.success) return decorate({ status: 'unavailable' });
  const byDay = parsed.data.byDay;
  if (
    Object.keys(byDay).length !== closedIds.length ||
    closedIds.some((id) => !Object.hasOwn(byDay, id))
  )
    return decorate({ status: 'unavailable' });
  const seenConflicts = new Set<string>(),
    seenOrders = new Set<string>();
  const summaries = new Map<string, DailyCloseLateAdjustmentState>();
  for (const id of closedIds) {
    const adjustments = byDay[id]!;
    let total = 0n;
    for (const row of adjustments) {
      if (seenConflicts.has(row.conflictId) || seenOrders.has(row.orderId))
        return decorate({ status: 'unavailable' });
      seenConflicts.add(row.conflictId);
      seenOrders.add(row.orderId);
      total += BigInt(row.totalMinor);
    }
    if (total > BigInt(Number.MAX_SAFE_INTEGER)) return decorate({ status: 'unavailable' });
    summaries.set(id, { status: 'available', totalMinor: Number(total), adjustments });
  }
  return {
    ...result,
    days: dates.map((day) =>
      day.businessDayStatus === 'CLOSED'
        ? { ...day, lateOfflineAdjustments: summaries.get(day.businessDayId)! }
        : day,
    ),
  };
}

const envelopeSchema = z.object({
  close: z.record(z.string(), z.unknown()),
  late: z.unknown().optional(),
});

/** The stable SQL wrapper reads both the ordinary projection and bounded late adjustments in the
 * same statement/snapshot. During a rolling upgrade the legacy projection remains usable without
 * claiming a separately observed adjustment was included in the old snapshot. */
export async function readDailyCloseWithLateAdjustments(
  client: Pick<AdminSupabaseClient, 'rpc'>,
  principal: { employeeId: string; role: string },
  shopId: string,
  startDate: string | null,
  endDate: string | null,
): Promise<Record<string, unknown>> {
  const args = {
    p_actor_employee_id: principal.employeeId,
    p_shop_id: shopId,
    p_start_date: startDate,
    p_end_date: endDate,
  };
  try {
    const envelope = envelopeSchema.safeParse(
      await client.rpc<unknown>('read_admin_daily_close_with_offline_adjustments_v1', args),
    );
    if (envelope.success && typeof envelope.data.close['ok'] === 'boolean') {
      return attachLateOfflineAdjustments(principal, envelope.data.close, envelope.data.late);
    }
  } catch {
    // Missing supplemental function or transport failure; the ordinary close still owns its authority.
  }
  const close = await client.rpc<Record<string, unknown>>('finance_daily_close_v1', args);
  return attachLateOfflineAdjustments(principal, close, null);
}
