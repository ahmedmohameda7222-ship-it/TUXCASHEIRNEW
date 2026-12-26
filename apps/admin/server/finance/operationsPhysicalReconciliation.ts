import type { OperationsPhysicalReconciliation } from '@tux/admin-contracts';
import { z } from 'zod';
import { AdminSupabaseError, type AdminSupabaseClient } from '../supabaseAdmin.js';

const headerSchema = z.object({
  id: z.string().uuid(),
  shop_id: z.string().uuid(),
  business_day_id: z.string().uuid(),
  created_at: z.string().datetime({ offset: true }),
});
const exactMinor = z.number().int().safe();
const lineSchema = z.object({
  reconciliation_id: z.string().uuid(),
  shop_id: z.string().uuid(),
  payment_method_id: z.string().uuid(),
  payment_method_label_snapshot: z.string().trim().min(1),
  logic_type_snapshot: z.enum(['CASH', 'CARD', 'DIGITAL', 'OTHER']),
  expected_minor: exactMinor,
  actual_minor: exactMinor.nonnegative(),
  difference_minor: exactMinor,
  variance_reason: z.string().nullable(),
});
function malformed(): never {
  throw new AdminSupabaseError(502, 'invalid_operations_reconciliation');
}

/** Caller has already applied finance.view and the canonical report RPC's actor/shop/day checks. */
export async function readOperationsPhysicalReconciliation(
  client: Pick<AdminSupabaseClient, 'select'>,
  shopId: string,
  businessDayId: string,
  report: Readonly<Record<string, unknown>>,
): Promise<OperationsPhysicalReconciliation | null> {
  if (
    report['ok'] !== true ||
    report['shopId'] !== shopId ||
    report['businessDayId'] !== businessDayId
  )
    return malformed();
  if (report['businessDayStatus'] === 'OPEN') return null;
  if (report['businessDayStatus'] !== 'CLOSED') return malformed();
  const headers = z.array(headerSchema).safeParse(
    await client.select<unknown>(
      'reconciliations',
      new URLSearchParams({
        select: 'id,shop_id,business_day_id,created_at',
        shop_id: `eq.${shopId}`,
        business_day_id: `eq.${businessDayId}`,
        limit: '2',
      }),
    ),
  );
  if (!headers.success || headers.data.length > 1) return malformed();
  const header = headers.data[0];
  if (!header) return null;
  if (header.shop_id !== shopId || header.business_day_id !== businessDayId) return malformed();
  const lines = z.array(lineSchema).safeParse(
    await client.select<unknown>(
      'reconciliation_lines',
      new URLSearchParams({
        select:
          'reconciliation_id,shop_id,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,expected_minor,actual_minor,difference_minor,variance_reason',
        shop_id: `eq.${shopId}`,
        reconciliation_id: `eq.${header.id}`,
        order: 'payment_method_id.asc',
      }),
    ),
  );
  if (!lines.success) return malformed();
  if (!lines.data.length) return null;
  const ids = new Set<string>();
  return {
    countedAt: header.created_at,
    lines: lines.data.map((line) => {
      if (
        line.shop_id !== shopId ||
        line.reconciliation_id !== header.id ||
        ids.has(line.payment_method_id) ||
        BigInt(line.actual_minor) - BigInt(line.expected_minor) !== BigInt(line.difference_minor) ||
        (line.difference_minor !== 0 && !line.variance_reason?.trim())
      )
        return malformed();
      ids.add(line.payment_method_id);
      return {
        paymentMethodId: line.payment_method_id,
        label: line.payment_method_label_snapshot,
        logicType: line.logic_type_snapshot,
        expectedMinor: line.expected_minor,
        actualMinor: line.actual_minor,
        varianceMinor: line.difference_minor,
        reason: line.variance_reason,
      };
    }),
  };
}
