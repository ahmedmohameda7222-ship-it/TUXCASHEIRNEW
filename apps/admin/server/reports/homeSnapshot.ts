import { z } from 'zod';
import { adminIsoTimestamp } from '../adminValidation.js';
import type { AdminHomeSnapshot, AdminSessionPrincipal } from '@tux/admin-contracts';

const integer = z.number().int().safe();
const count = integer.nonnegative();
const date = z.string().date();
const timestamp = adminIsoTimestamp(true);
const id = z.guid();
const homeSchema = z.object({
  ok: z.literal(true),
  shopId: id,
  today: date,
  asOf: timestamp,
  day: z.object({ id, status: z.enum(['OPEN', 'CLOSED']), date, startedAt: timestamp }).nullable(),
  netSalesMinor: integer.nullable(),
  paidOrderCount: count.nullable(),
  paymentMethods: z
    .array(
      z.object({
        id,
        label: z.string().min(1),
        logicType: z.enum(['CASH', 'CARD', 'DIGITAL', 'OTHER']),
        orderCount: count,
        allocatedMinor: count,
        refundMinor: count,
        netMinor: integer,
      }),
    )
    .nullable(),
  activeOrderCount: count.nullable(),
  pendingOnlineCount: count.nullable(),
  lowStockCount: count.nullable(),
  outOfStockCount: count.nullable(),
  staff: z.array(z.object({ id, name: z.string().min(1), startedAt: timestamp })).nullable(),
});

export function authorizeHomeSnapshot(
  principal: AdminSessionPrincipal,
  shopId: string,
  value: unknown,
): AdminHomeSnapshot {
  const parsed = homeSchema.safeParse(value);
  if (!parsed.success) throw new Error('home_contract_invalid');
  const data = parsed.data;
  if (data.shopId !== shopId) throw new Error('home_scope_mismatch');
  const finance = principal.permissions.includes('finance.view');
  const orders = principal.permissions.includes('orders.view');
  const inventory = principal.permissions.includes('inventory.view');
  const staff = principal.permissions.includes('staff.view');
  return {
    ...data,
    netSalesMinor: finance ? data.netSalesMinor : null,
    paidOrderCount: finance ? data.paidOrderCount : null,
    paymentMethods: finance ? data.paymentMethods : null,
    activeOrderCount: orders ? data.activeOrderCount : null,
    pendingOnlineCount: orders ? data.pendingOnlineCount : null,
    lowStockCount: inventory ? data.lowStockCount : null,
    outOfStockCount: inventory ? data.outOfStockCount : null,
    staff: staff ? data.staff : null,
  };
}
