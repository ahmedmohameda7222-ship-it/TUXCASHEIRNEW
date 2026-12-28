import { z } from 'zod';
import type { AdminSessionPrincipal, SimpleReportResponse } from '@tux/admin-contracts';
import { requirePermission } from '../authorization.js';
import type { AdminResponse } from '../http.js';
import { sendJson } from '../http.js';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import { attachOrderDisplayLabels } from '../orders/orderIdentityLabels.js';
import { requireReportArea } from './reportAuthorization.js';

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
  });
const area = z.enum(['sales', 'products', 'profit', 'inventory-consumption']);
const range = z.object({ shopId: z.guid(), area, fromDate: date, toDate: date });
const pdfInput = range
  .extend({
    view: z.literal('simple-pdf'),
    category: z.string().min(1).max(200).nullable().optional(),
  })
  .strict()
  .refine((value) => value.area === 'products' || value.category === undefined);
const group = z.enum(['all', 'daily', 'hourly', 'fulfillment', 'sources']);
const orderInput = range.omit({ area: true }).extend({
  groupType: group,
  groupKey: z.string().max(40).nullable(),
  offset: z.coerce.number().int().min(0).max(100000),
});
function validatePeriod(from: string, to: string): void {
  const duration = (Date.parse(to) - Date.parse(from)) / 86400000;
  if (!Number.isFinite(duration) || duration < 0 || duration > 730)
    throw new Error('report_range_invalid');
}
function readQuery(query: URLSearchParams) {
  return {
    shopId: query.get('shopId'),
    area: query.get('area'),
    fromDate: query.get('from'),
    toDate: query.get('to'),
  };
}
function requireSimpleArea(principal: AdminSessionPrincipal, input: z.infer<typeof range>) {
  requireReportArea(principal, input.area, input.shopId);
  if (input.area === 'inventory-consumption')
    requirePermission(principal, 'purchasing.view', input.shopId);
  validatePeriod(input.fromDate, input.toDate);
}
function assertSafeNumbers(value: unknown): void {
  if (typeof value === 'number' && !Number.isSafeInteger(value))
    throw new Error('report_amount_out_of_range');
  if (value && typeof value === 'object')
    for (const child of Object.values(value)) assertSafeNumbers(child);
}
function fail(response: AdminResponse, result: Record<string, unknown>) {
  const code = typeof result['code'] === 'string' ? result['code'] : 'report_unavailable';
  sendJson(response, code === 'permission_forbidden' ? 403 : 400, { error: code });
}
export async function readSimpleReport(
  client: AdminSupabaseClient,
  principal: AdminSessionPrincipal,
  input: z.infer<typeof range>,
) {
  requireSimpleArea(principal, input);
  const result = await client.rpc<Record<string, unknown>>('simple_report_v1', {
    p_actor: principal.employeeId,
    p_shop: input.shopId,
    p_area: input.area,
    p_from: input.fromDate,
    p_to: input.toDate,
  });
  if (
    result['ok'] === true &&
    (result['shopId'] !== input.shopId ||
      result['area'] !== input.area ||
      result['fromDate'] !== input.fromDate ||
      result['toDate'] !== input.toDate)
  )
    throw new Error('report_scope_mismatch');
  assertSafeNumbers(result);
  return result;
}
export async function handleSimpleReportRead(
  client: AdminSupabaseClient,
  principal: AdminSessionPrincipal,
  query: URLSearchParams,
  response: AdminResponse,
) {
  if (query.get('view') === 'simple-orders') {
    const input = orderInput.parse({
      ...readQuery(query),
      groupType: query.get('groupType') ?? 'all',
      groupKey: query.get('groupKey'),
      offset: query.get('offset') ?? 0,
    });
    requireReportArea(principal, 'sales', input.shopId);
    requirePermission(principal, 'orders.view', input.shopId);
    validatePeriod(input.fromDate, input.toDate);
    if (input.groupType !== 'all' && !input.groupKey) throw new Error('report_range_invalid');
    if (input.groupType === 'daily') date.parse(input.groupKey);
    if (input.groupType === 'hourly' && !/^(?:[01][0-9]|2[0-3])$/.test(input.groupKey ?? ''))
      throw new Error('report_range_invalid');
    if (input.groupType === 'fulfillment')
      z.enum(['TAKE_AWAY', 'DINE_IN', 'DELIVERY', 'OTHER']).parse(input.groupKey);
    if (input.groupType === 'sources') z.enum(['POS', 'ONLINE']).parse(input.groupKey);
    const result = await client.rpc<Record<string, unknown>>('simple_report_orders_v1', {
      p_actor: principal.employeeId,
      p_shop: input.shopId,
      p_from: input.fromDate,
      p_to: input.toDate,
      p_group_type: input.groupType,
      p_group_key: input.groupKey,
      p_offset: input.offset,
    });
    if (result['ok'] !== true) return fail(response, result);
    assertSafeNumbers(result);
    sendJson(response, 200, await attachOrderDisplayLabels(client, input.shopId, result));
    return;
  }
  const result = await readSimpleReport(client, principal, range.parse(readQuery(query)));
  if (result['ok'] !== true) return fail(response, result);
  sendJson(response, 200, result);
}
export async function handleSimpleReportPdf(
  client: AdminSupabaseClient,
  principal: AdminSessionPrincipal,
  body: Record<string, unknown>,
  response: AdminResponse,
) {
  const input = pdfInput.parse(body);
  const report = await readSimpleReport(client, principal, input);
  if (report['ok'] !== true) return fail(response, report);
  const rows = await client.select<{ id: string; name: string }[]>(
    'shops',
    new URLSearchParams({ select: 'id,name', id: `eq.${input.shopId}`, limit: '1' }),
  );
  if (rows.length !== 1 || rows[0]?.id !== input.shopId) throw new Error('report_scope_mismatch');
  let selected = report as unknown as SimpleReportResponse;
  if (selected.area === 'products' && input.category !== undefined) {
    const matching = selected.rows.filter((row) => row.category === input.category);
    if (!matching.length) return fail(response, { code: 'report_category_invalid' });
    const revenueMinor = Number(matching.reduce((sum, row) => sum + BigInt(row.revenueMinor), 0n));
    const unitsSold = Number(matching.reduce((sum, row) => sum + BigInt(row.unitsSold), 0n));
    selected = { ...selected, rows: matching, revenueMinor, unitsSold };
    assertSafeNumbers(selected);
  }
  const { renderSimpleReportPdf } = await import('./simpleReportPdf.js');
  const pdf = await renderSimpleReportPdf(selected, {
    shopName: rows[0].name,
    generatedAt: new Date().toISOString(),
    ...(input.category !== undefined ? { categoryLabel: input.category ?? 'Uncategorized' } : {}),
  });
  response.statusCode = 200;
  response.setHeader('content-type', 'application/pdf');
  response.setHeader(
    'content-disposition',
    `attachment; filename="tux-${input.area}-${input.fromDate}-${input.toDate}.pdf"`,
  );
  response.setHeader('cache-control', 'private, no-store');
  response.setHeader('x-content-type-options', 'nosniff');
  response.end(pdf);
}
