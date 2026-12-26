import type { AdminOrderKpisResult, AdminSessionPrincipal } from '@tux/admin-contracts';

import { requirePermission } from '../authorization.js';

export type OrdersKpiRequest = {
  shopId: string;
  from: string | null;
  to: string | null;
};

type KpiRpc = {
  rpc<T>(name: string, payload: Readonly<Record<string, unknown>>): Promise<T>;
};

/** Validate canonical UTC instants at PostgreSQL's native microsecond precision. */
function exactInstant(value: string | null): bigint | null {
  if (value === null) return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.)(\d{3}|\d{6})Z$/.exec(value);
  if (!match) throw new Error('invalid_orders_kpi_range');
  const millisText = `${match[1]}${match[2]!.slice(0, 3)}Z`;
  const parsed = Date.parse(millisText);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== millisText) {
    throw new Error('invalid_orders_kpi_range');
  }
  return BigInt(parsed) * 1000n + BigInt(match[2]!.slice(3) || '0');
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function minor(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

export async function queryOrdersKpis(
  request: OrdersKpiRequest,
  principal: AdminSessionPrincipal,
  client: KpiRpc,
): Promise<AdminOrderKpisResult> {
  requirePermission(principal, 'orders.view', request.shopId);
  const fromMicros = exactInstant(request.from);
  const toMicros = exactInstant(request.to);
  if (
    fromMicros !== null &&
    toMicros !== null &&
    (fromMicros > toMicros || toMicros - fromMicros > 366n * 24n * 60n * 60n * 1_000_000n)
  ) {
    throw new Error('invalid_orders_kpi_range');
  }

  const result = await client.rpc<Record<string, unknown>>('admin_orders_kpis_v1', {
    p_actor_employee_id: principal.employeeId,
    p_shop_id: request.shopId,
    p_from: request.from,
    p_to: request.to,
  });

  if (result['ok'] !== true) {
    const code = result['code'];
    throw new Error(typeof code === 'string' ? code : 'orders_kpis_invalid');
  }
  if (
    result['shopId'] !== request.shopId ||
    !count(result['orderCount']) ||
    !count(result['activeOrderCount']) ||
    result['activeOrderCount'] > result['orderCount'] ||
    !(result['netSalesMinor'] === null || minor(result['netSalesMinor'])) ||
    !(result['averageOrderMinor'] === null || minor(result['averageOrderMinor'])) ||
    !(result['denominatorPaidOrderCount'] === null || count(result['denominatorPaidOrderCount']))
  ) {
    throw new Error('orders_kpis_invalid');
  }

  const allowedFinance = principal.permissions.includes('finance.view');
  return {
    shopId: request.shopId,
    orderCount: result['orderCount'],
    activeOrderCount: result['activeOrderCount'],
    netSalesMinor: allowedFinance ? result['netSalesMinor'] : null,
    averageOrderMinor: allowedFinance ? result['averageOrderMinor'] : null,
    denominatorPaidOrderCount: allowedFinance ? result['denominatorPaidOrderCount'] : null,
  } as AdminOrderKpisResult;
}
