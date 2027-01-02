import { createClient } from '@supabase/supabase-js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && uuidPattern.test(value);
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, min: number, max: number): value is string =>
  typeof value === 'string' && value.trim().length >= min && value.trim().length <= max;
const integer = (value: unknown, min: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
const only = (value: Record<string, unknown>, fields: string[]) =>
  Object.keys(value).every((key) => fields.includes(key));
const response = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

Deno.serve(async (request) => {
  if (!['GET', 'POST'].includes(request.method))
    return response(405, { error: 'method_not_allowed' });
  const auth = request.headers.get('authorization')?.trim() ?? '';
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  const deviceId = request.headers.get('x-tux-device-id');
  if (!token || !isUuid(deviceId))
    return response(401, { error: 'device_authentication_required' });

  const params = new URL(request.url).searchParams;
  let input: Record<string, unknown>;
  if (request.method === 'POST') {
    try {
      const value = await request.json();
      if (!object(value)) return response(400, { error: 'invalid_purchase_request' });
      input = value;
    } catch {
      return response(400, { error: 'invalid_purchase_request' });
    }
    if (
      !only(input, [
        'type',
        'shopId',
        'sessionId',
        'workerId',
        'commandId',
        'supplierId',
        'note',
        'lines',
        'paidFrom',
      ]) ||
      input.type !== 'purchase.create' ||
      !text(input.commandId, 1, 160) ||
      !(input.supplierId === null || isUuid(input.supplierId)) ||
      !(input.note === null || text(input.note, 0, 500)) ||
      !['CASH', 'OTHER'].includes(String(input.paidFrom)) ||
      !Array.isArray(input.lines) ||
      input.lines.length < 1 ||
      input.lines.length > 100 ||
      !input.lines.every(
        (line) =>
          object(line) &&
          only(line, [
            'inventoryItemId',
            'purchaseUnitLabel',
            'quantityMicros',
            'unitCostMinor',
            'totalCostMinor',
          ]) &&
          isUuid(line.inventoryItemId) &&
          text(line.purchaseUnitLabel, 1, 120) &&
          integer(line.quantityMicros, 1) &&
          integer(line.unitCostMinor, 0) &&
          (!('totalCostMinor' in line) ||
            (integer(line.totalCostMinor, 0) &&
              BigInt(line.unitCostMinor) ===
                (BigInt(line.totalCostMinor) * 1000000n + BigInt(line.quantityMicros) / 2n) /
                  BigInt(line.quantityMicros))),
      )
    ) {
      return response(400, { error: 'invalid_purchase_request' });
    }
  } else {
    input = {
      shopId: params.get('shopId'),
      sessionId: params.get('sessionId'),
      workerId: params.get('workerId'),
    };
  }
  if (![input.shopId, input.sessionId, input.workerId].every(isUuid))
    return response(400, { error: 'invalid_purchase_context' });
  const url = Deno.env.get('SUPABASE_URL');
  const anon = Deno.env.get('SUPABASE_ANON_KEY');
  const role = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anon || !role) return response(503, { error: 'purchases_not_configured' });
  const client = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: user, error: authError } = await client.auth.getUser(token);
  if (authError || !user.user) return response(401, { error: 'invalid_access_token' });
  const trusted = createClient(url, role, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const args = {
    p_auth_user_id: user.user.id,
    p_device_id: deviceId,
    p_shop_id: input.shopId,
    p_session_id: input.sessionId,
    p_worker_id: input.workerId,
  };
  const { data, error } =
    request.method === 'GET'
      ? await trusted.rpc('operations_direct_purchase_workspace_v1', args)
      : await trusted.rpc('operations_direct_purchase_command_v1', { ...args, p_payload: input });
  if (error) {
    if (error.message.includes('TUX_DIRECT_PURCHASE_WORKER_NOT_AUTHORIZED'))
      return response(403, { error: 'worker_not_authorized' });
    console.error('Operations purchase request failed', { code: error.code });
    return response(503, { error: 'purchase_backend_unavailable' });
  }
  if (request.method === 'GET' || data?.ok === true) return response(200, data);
  const code = String(data?.code ?? 'purchase_invalid');
  return response(
    code === 'owner_required'
      ? 403
      : /conflict|insufficient|business_day|cash_account/.test(code)
        ? 409
        : 400,
    { ok: false, code },
  );
});
