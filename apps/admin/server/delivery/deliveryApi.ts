import type {
  AdminDeliveryWorkspace,
  AdminDeliveryZone,
  AdminDeliveryConfigMutationResult,
} from '@tux/admin-contracts';
import { z } from 'zod';
import { validDeliveryPolygon } from '../../shared/deliveryGeometry.js';
import { AdminAuthError, loadAdminSession, requireSessionCsrf } from '../adminAuthService.js';
import { AdminAuthorizationError, requirePermission } from '../authorization.js';
import { getAdminServerEnv } from '../env.js';
import {
  firstHeader,
  readJsonObject,
  requireSameOrigin,
  sendJson,
  type AdminRequest,
  type AdminResponse,
} from '../http.js';
import { readAdminSessionToken } from '../session.js';
import { AdminSupabaseClient, AdminSupabaseError } from '../supabaseAdmin.js';

const uuid = z.guid();
const version = z.number().int().safe().positive();
export const zoneCommandSchema = z
  .discriminatedUnion('type', [
    z
      .object({
        type: z.literal('delivery.zone.upsert'),
        shopId: uuid,
        zoneId: uuid.nullable(),
        expectedVersion: version.nullable(),
        name: z.string().trim().min(1).max(160),
        feeMinor: z.number().int().safe().nonnegative(),
        active: z.boolean(),
        customFeeAllowed: z.boolean().optional(),
        boundary: z
          .object({
            kind: z.literal('POLYGON'),
            points: z
              .array(
                z
                  .object({
                    latitude: z.number().min(-85).max(85),
                    longitude: z.number().min(-180).max(180),
                  })
                  .strict(),
              )
              .min(3)
              .max(100),
          })
          .strict()
          .refine(validDeliveryPolygon)
          .nullable()
          .optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal('delivery.zone.delete'),
        shopId: uuid,
        zoneId: uuid,
        expectedVersion: version,
      })
      .strict(),
  ])
  .refine(
    (command) =>
      command.type !== 'delivery.zone.upsert' ||
      command.customFeeAllowed === undefined ||
      (command.boundary !== undefined &&
        (!command.customFeeAllowed || (command.boundary === null && command.feeMinor > 0))),
    { message: 'Custom delivery requires explicit manual coverage and a positive maximum fee.' },
  );
type ZoneCommand = z.infer<typeof zoneCommandSchema>;
type ZoneRow = {
  id: string;
  shop_id: string;
  name: string;
  fee_minor: number | string;
  active: boolean;
  sort_order: number | string;
  admin_version: number | string;
  boundary_json?: AdminDeliveryZone['boundary'];
  custom_fee_allowed?: boolean;
};
const safeInteger = (value: number | string): number => {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error('delivery_backend_contract_invalid');
  return number;
};

export function createDeliveryStore(client: AdminSupabaseClient) {
  return {
    async loadWorkspace(shopId: string): Promise<AdminDeliveryWorkspace> {
      const zones: AdminDeliveryZone[] = [];
      for (let offset = 0; ;) {
        const rows = await client.select<ZoneRow[]>(
          'delivery_zones',
          new URLSearchParams({
            select:
              'id,shop_id,name,fee_minor,active,sort_order,admin_version,boundary_json,custom_fee_allowed',
            shop_id: `eq.${shopId}`,
            deleted_at: 'is.null',
            order: 'sort_order.asc,id.asc',
            limit: '500',
            offset: String(offset),
          }),
        );
        zones.push(
          ...rows.map((row) => ({
            id: row.id,
            shopId: row.shop_id,
            name: row.name,
            feeMinor: safeInteger(row.fee_minor),
            active: row.active,
            sortOrder: safeInteger(row.sort_order),
            version: safeInteger(row.admin_version),
            ...(row.boundary_json === undefined ? {} : { boundary: row.boundary_json }),
            ...(row.custom_fee_allowed === undefined
              ? {}
              : { customFeeAllowed: row.custom_fee_allowed }),
          })),
        );
        if (rows.length < 500) break;
        offset += rows.length;
      }
      return { shopId, zones };
    },
    mutate(employeeId: string, command: ZoneCommand): Promise<AdminDeliveryConfigMutationResult> {
      const upsert = command.type === 'delivery.zone.upsert';
      const args = {
        p_employee_id: employeeId,
        p_shop_id: command.shopId,
        p_zone_id: command.zoneId,
        p_expected_version: command.expectedVersion,
        p_name: upsert ? command.name : null,
        p_fee_minor: upsert ? command.feeMinor : null,
        p_active: upsert ? command.active : null,
        p_delete: !upsert,
      };
      // Old native clients omit boundary entirely. The version-checked v2
      // wrapper preserves the existing polygon; explicit null is the only
      // request to remove coverage and must use v3.
      if (upsert && command.customFeeAllowed !== undefined)
        return client.rpc('manage_admin_delivery_zone_v4', {
          ...args,
          p_boundary: command.boundary ?? null,
          p_custom_fee_allowed: command.customFeeAllowed,
        });
      if (upsert && command.boundary === undefined)
        return client.rpc('manage_admin_delivery_zone_v2', args);
      return client.rpc('manage_admin_delivery_zone_v3', {
        ...args,
        p_boundary: upsert ? command.boundary : null,
      });
    },
  };
}

export async function handleDeliveryRequest(
  request: AdminRequest,
  response: AdminResponse,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'POST') {
    response.setHeader('allow', 'GET, POST');
    sendJson(response, 405, { error: 'method_not_allowed' });
    return;
  }
  try {
    if (request.method === 'POST' && !requireSameOrigin(request, response)) return;
    const client = new AdminSupabaseClient(getAdminServerEnv());
    const token = readAdminSessionToken(firstHeader(request.headers.cookie));
    if (!token) throw new AdminAuthError('session_required', 401);
    const context = await loadAdminSession(token, client);
    const store = createDeliveryStore(client);
    if (request.method === 'GET') {
      const query = new URL(request.url ?? '/', 'http://admin.local').searchParams;
      const shopId = uuid.parse(query.get('shopId'));
      requirePermission(context.principal, 'delivery.view', shopId);
      if (query.get('view') === 'route') {
        sendJson(response, 410, { error: 'delivery_routing_retired' });
        return;
      }
      sendJson(response, 200, await store.loadWorkspace(shopId));
      return;
    }
    requireSessionCsrf(context, firstHeader(request.headers['x-tux-admin-csrf']).trim());
    const payload = await readJsonObject(request);
    if (payload.type === 'delivery.rider.upsert' || payload.type === 'delivery.transition') {
      sendJson(response, 410, { ok: false, code: 'delivery_workflow_retired' });
      return;
    }
    const command = zoneCommandSchema.parse(payload);
    requirePermission(context.principal, 'delivery.manage', command.shopId);
    if (context.principal.role !== 'OWNER') {
      sendJson(response, 403, { ok: false, code: 'delivery_zone_owner_required' });
      return;
    }
    const result = await store.mutate(context.principal.employeeId, command);
    const status = result.ok
      ? 200
      : result.code.includes('owner_required') || result.code.includes('forbidden')
        ? 403
        : /stale|conflict|not_ready/.test(result.code)
          ? 409
          : result.code.includes('not_found')
            ? 404
            : 400;
    sendJson(response, status, result);
  } catch (error) {
    if (error instanceof AdminAuthError) sendJson(response, error.status, { error: error.code });
    else if (error instanceof AdminAuthorizationError)
      sendJson(response, 403, { error: error.code });
    else if (error instanceof z.ZodError)
      sendJson(response, 400, { error: 'invalid_delivery_request' });
    else if (error instanceof AdminSupabaseError) {
      if (error.responseBody.includes('TUX_ADMIN_DELIVERY_PERMISSION_REQUIRED'))
        sendJson(response, 403, { error: 'permission_forbidden' });
      else {
        console.error('Admin delivery database request failed', { status: error.status });
        sendJson(response, 502, { error: 'admin_backend_unavailable' });
      }
    } else {
      console.error('Admin delivery request failed');
      sendJson(response, 500, { error: 'admin_request_failed' });
    }
  }
}
