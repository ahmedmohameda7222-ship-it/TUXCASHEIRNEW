import { createClient } from '@supabase/supabase-js';
const uuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const json = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
Deno.serve(async (request) => {
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  const auth = request.headers.get('authorization') ?? '';
  const deviceId = request.headers.get('x-tux-device-id');
  if (!auth.toLowerCase().startsWith('bearer ') || !uuid(deviceId))
    return json(401, { error: 'device_authentication_required' });
  let body: Record<string, unknown>;
  try {
    const raw = await request.json();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error();
    body = raw;
  } catch {
    return json(400, { error: 'invalid_lookup' });
  }
  if (
    Object.keys(body).length !== 5 ||
    !['shopId', 'workerSessionId', 'workerId', 'businessDayId'].every((k) => uuid(body[k])) ||
    typeof body.phone !== 'string' ||
    !/^01[0125][0-9]{8}$/.test(body.phone)
  )
    return json(400, { error: 'invalid_lookup' });
  const url = Deno.env.get('SUPABASE_URL'),
    anon = Deno.env.get('SUPABASE_ANON_KEY'),
    role = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anon || !role) return json(503, { error: 'lookup_not_configured' });
  const session = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: user, error: authError } = await session.auth.getUser(auth.slice(7).trim());
  if (authError || !user.user) return json(401, { error: 'invalid_access_token' });
  const trusted = createClient(url, role, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await trusted.rpc('lookup_operations_previous_delivery_contact_v1', {
    p_auth_user_id: user.user.id,
    p_device_id: deviceId,
    p_shop_id: body.shopId,
    p_worker_session_id: body.workerSessionId,
    p_worker_id: body.workerId,
    p_business_day_id: body.businessDayId,
    p_phone: body.phone,
  });
  if (error) {
    if (error.code === '42501') return json(403, { error: 'worker_not_authorized' });
    return json(503, { error: 'lookup_unavailable' });
  }
  if (data?.status === 'RATE_LIMITED') return json(429, { error: 'lookup_rate_limited' });
  return json(200, data);
});
