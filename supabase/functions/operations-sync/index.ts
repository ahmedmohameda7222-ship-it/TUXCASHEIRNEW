import { createClient } from '@supabase/supabase-js';
import { parseCanonicalRecoveryRecords } from '@tux/domain';
import { buildRemoteMaterializationPlanV1 } from '@tux/remote-materializer';
import { closedDayConvergenceCandidate } from './closedDayConvergence.ts';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function jsonResponse(status: number, body: Readonly<Record<string, unknown>>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const source = value as Record<string, unknown>;
  return `{${Object.keys(source)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(source[key])}`)
    .join(',')}}`;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function bearerToken(request: Request): string | null {
  const authorization = request.headers.get('authorization')?.trim() ?? '';
  if (!authorization.toLowerCase().startsWith('bearer ')) return null;
  const token = authorization.slice(7).trim();
  return token.length === 0 ? null : token;
}

Deno.serve(async (request) => {
  if (request.method !== 'POST' && request.method !== 'GET') {
    return jsonResponse(405, { error: 'method_not_allowed' });
  }

  if (
    (new URL(request.url).searchParams.get('revisions') === '1' ||
      new URL(request.url).searchParams.get('realtime') === '1') &&
    request.method !== 'GET'
  ) {
    return jsonResponse(405, { error: 'method_not_allowed' });
  }

  const token = bearerToken(request);
  const deviceId = request.headers.get('x-tux-device-id')?.trim() ?? '';
  if (token === null || !UUID_PATTERN.test(deviceId)) {
    return jsonResponse(401, { error: 'device_authentication_required' });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const publishableKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !publishableKey || !serviceRoleKey) {
    return jsonResponse(500, { error: 'receiver_not_configured' });
  }

  const userClient = createClient(supabaseUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser(token);
  if (userError || !userData.user) {
    return jsonResponse(401, { error: 'invalid_access_token' });
  }

  if (request.method === 'GET') {
    const reader = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const query = new URL(request.url).searchParams;
    if (query.get('realtime') === '1') {
      // `getUser` has authenticated this bearer above. The capability cannot
      // outlive its verified JWT, or the active device/membership binding.
      let expires: number;
      try {
        const claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
        expires = claims.exp;
        if (!Number.isSafeInteger(expires) || expires * 1000 <= Date.now()) throw new Error();
      } catch {
        return jsonResponse(401, { error: 'invalid_access_token' });
      }
      if (publishableKey === serviceRoleKey)
        return jsonResponse(503, { error: 'realtime_unavailable' });
      // The response contains only a public API key, never the device JWT.
      try {
        if (
          !/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(publishableKey) &&
          JSON.parse(atob(publishableKey.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
            .role !== 'anon'
        )
          throw new Error();
      } catch {
        return jsonResponse(503, { error: 'realtime_unavailable' });
      }
      const { data, error } = await reader.rpc('issue_tux_operations_realtime_capability_v1', {
        p_auth_user_id: userData.user.id,
        p_device_id: deviceId,
        p_jwt_expires_at: new Date(expires * 1000).toISOString(),
      });
      if (error || data?.available === false)
        return jsonResponse(503, { error: 'realtime_unavailable' });
      if (!data) return jsonResponse(403, { error: 'device_not_authorized' });
      return jsonResponse(200, {
        shopId: data.shopId,
        topic: data.topic,
        expiresIn: data.expiresIn,
        projectUrl: new URL(supabaseUrl).origin,
        publishableKey,
      });
    }
    if (query.get('revisions') === '1') {
      // Scope is derived from the verified JWT and active enrolled device in
      // the same SQL read. No caller-supplied shop ID is trusted.
      const { data, error } = await reader.rpc('read_tux_operations_revision_probe_v1', {
        p_auth_user_id: userData.user.id,
        p_device_id: deviceId,
      });
      if (error) return jsonResponse(503, { error: 'revision_probe_unavailable' });
      if (!data) return jsonResponse(403, { error: 'device_not_authorized' });
      const keys = ['configuration', 'orders', 'inventory', 'purchasing', 'staff', 'whatsapp'];
      if (
        typeof data.shopId !== 'string' ||
        !data.scopes ||
        keys.some((key) => typeof data.scopes[key] !== 'string' || !/^\d+$/.test(data.scopes[key]))
      )
        return jsonResponse(503, { error: 'revision_probe_unavailable' });
      return jsonResponse(200, {
        shopId: data.shopId,
        scopes: Object.fromEntries(keys.map((key) => [key, data.scopes[key]])),
      });
    }
    const localDayId = query.get('localDayId');
    const includeSnapshot = query.get('snapshot') === '1';
    if (localDayId !== null && !UUID_PATTERN.test(localDayId)) {
      return jsonResponse(400, { error: 'invalid_local_day_id' });
    }
    const args = {
      p_auth_user_id: userData.user.id,
      p_device_id: deviceId,
      p_local_day_id: localDayId,
    };
    let hasOpeningAuthority = includeSnapshot;
    let { data, error } = await reader.rpc(
      includeSnapshot
        ? 'read_tux_operations_business_day_snapshot_v4'
        : 'read_tux_operations_business_day_state_v2',
      args,
    );
    if (includeSnapshot && (error?.code === 'PGRST202' || error?.code === '42883')) {
      hasOpeningAuthority = false;
      ({ data, error } = await reader.rpc('read_tux_operations_business_day_snapshot_v3', args));
    }
    if (error) {
      if (error.message?.includes('TUX_DEVICE_NOT_AUTHORIZED')) {
        return jsonResponse(403, { error: 'device_not_authorized' });
      }
      if (error.message?.includes('TUX_CANONICAL_SNAPSHOT_INCOMPLETE')) {
        // Expose an allowlisted non-sensitive reason; never leak row/customer details.
        const reason = error.message.includes('active_orders_need_original_device')
          ? 'active_orders_need_original_device'
          : error.message.includes('unsupported_financial_history')
            ? 'unsupported_financial_history'
            : 'missing_or_stale_canonical_records';
        return jsonResponse(409, { error: 'canonical_snapshot_incomplete', reason });
      }
      console.error('operations-sync canonical business day read failed', error);
      return jsonResponse(503, { error: 'canonical_business_day_unavailable' });
    }
    let openingAuthority = {};
    if (hasOpeningAuthority) {
      const authority = data.openingConfigurationAuthority,
        version = data.openingConfigurationVersion;
      if (
        (authority !== 'NONE' &&
          authority !== 'LEGACY' &&
          authority !== 'MISSING' &&
          authority !== 'CAPTURED') ||
        (authority === 'CAPTURED'
          ? typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1
          : version !== null) ||
        (authority === 'NONE') !== (data.openDayId === null)
      )
        return jsonResponse(409, {
          error: 'canonical_snapshot_incomplete',
          reason: 'missing_or_stale_canonical_records',
        });
      openingAuthority = {
        openingConfigurationAuthority: authority,
        openingConfigurationVersion: version,
      };
    }
    let snapshot: unknown = null;
    if (includeSnapshot && data.openDayId !== null) {
      try {
        const raw = data.snapshot;
        if (
          !raw ||
          raw.version !== 1 ||
          raw.dayId !== data.openDayId ||
          typeof raw.revision !== 'string' ||
          !/^\d+$/.test(raw.revision) ||
          typeof raw.fingerprint !== 'string' ||
          !/^[a-f0-9]{64}$/.test(raw.fingerprint) ||
          !Array.isArray(raw.workers)
        ) {
          throw new TypeError('Canonical snapshot metadata is missing or invalid.');
        }
        const records = parseCanonicalRecoveryRecords(raw);
        snapshot = {
          version: 1,
          dayId: raw.dayId,
          revision: raw.revision,
          fingerprint: raw.fingerprint,
          workers: raw.workers,
          ...records,
        };
      } catch {
        return jsonResponse(409, {
          error: 'canonical_snapshot_incomplete',
          reason: 'missing_or_stale_canonical_records',
        });
      }
    }
    return jsonResponse(200, {
      shopId: data.shopId,
      openDayId: data.openDayId ?? null,
      openDay: data.openDay ?? null,
      openWorkerCount: data.openWorkerCount ?? 0,
      localDayStatus: data.localDayStatus ?? null,
      ...(includeSnapshot ? { snapshot } : {}),
      ...openingAuthority,
    });
  }

  let envelope: unknown;
  try {
    envelope = await request.json();
  } catch {
    return jsonResponse(400, { error: 'invalid_json' });
  }

  // Evidence is submitted only from an already rejected immutable local order.
  // Never accept a client materialization plan or let a device resolve the conflict.
  if (
    typeof envelope === 'object' &&
    envelope !== null &&
    (envelope as Record<string, unknown>).action === 'REPORT_OFFLINE_CONFLICT_V1'
  ) {
    const source = envelope as Record<string, unknown>;
    const conflictId = source.conflictId;
    const raw = source.events;
    if (
      typeof conflictId !== 'string' ||
      !UUID_PATTERN.test(conflictId) ||
      !Array.isArray(raw) ||
      raw.length < 1 ||
      raw.length > 50
    ) {
      return jsonResponse(400, { error: 'invalid_offline_conflict_evidence' });
    }
    const evidence = [];
    try {
      for (const event of raw) {
        evidence.push({
          envelope: event,
          plan: buildRemoteMaterializationPlanV1(event),
          payloadSha256: await sha256Hex(stableJson(event)),
        });
      }
    } catch {
      return jsonResponse(400, { error: 'invalid_offline_conflict_evidence' });
    }
    const service = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await service.rpc('report_tux_operations_offline_conflict_v1', {
      p_auth_user_id: userData.user.id,
      p_device_id: deviceId,
      p_conflict_id: conflictId,
      p_events: evidence,
    });
    if (error) {
      if (error.message?.includes('TUX_DEVICE_NOT_AUTHORIZED'))
        return jsonResponse(403, { error: 'device_not_authorized' });
      if (error.message?.includes('TUX_PROTOCOL_CONFLICT'))
        return jsonResponse(409, { error: 'sync_protocol_conflict' });
      console.error('operations-sync conflict evidence submission failed', error);
      return jsonResponse(503, { error: 'offline_conflict_evidence_unavailable' });
    }
    return jsonResponse(200, data);
  }

  let plan;
  try {
    // This call runs the canonical V1 deep parser before any remote mutation is planned.
    plan = buildRemoteMaterializationPlanV1(envelope);
  } catch (cause) {
    console.error('operations-sync envelope validation failed', cause);
    return jsonResponse(400, {
      error: 'invalid_operations_sync_envelope',
      message: cause instanceof Error ? cause.message : 'Operations sync validation failed.',
    });
  }

  const payloadSha256 = await sha256Hex(stableJson(envelope));
  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await serviceClient.rpc('ingest_tux_operations_materialization_v1', {
    p_auth_user_id: userData.user.id,
    p_device_id: deviceId,
    p_envelope: envelope,
    p_payload_sha256: payloadSha256,
    p_plan: plan,
  });

  if (error) {
    const message = error.message ?? '';
    const recordConflict = async (
      kind: 'STOCK_SHORTAGE' | 'LIFECYCLE_CONFLICT',
    ): Promise<string | null> => {
      const { data, error: conflictError } = await serviceClient.rpc(
        'record_tux_operations_offline_conflict_v1',
        {
          p_auth_user_id: userData.user.id,
          p_device_id: deviceId,
          p_envelope: envelope,
          p_payload_sha256: payloadSha256,
          p_plan: plan,
          p_kind: kind,
        },
      );
      if (conflictError || typeof data?.conflictId !== 'string') {
        console.error('operations-sync genuine conflict registration unavailable', conflictError);
        return null;
      }
      return data.conflictId;
    };

    const closedDay = closedDayConvergenceCandidate(message, envelope, plan);
    if (closedDay !== null) {
      const { data: canonicalDay, error: canonicalDayError } = await serviceClient
        .from('business_days')
        .select('id, shop_id, status, started_at')
        .eq('id', closedDay.businessDayId)
        .eq('shop_id', closedDay.shopId)
        .maybeSingle();
      const sameStart =
        canonicalDay !== null &&
        Date.parse(canonicalDay.started_at) === Date.parse(closedDay.startedAt);
      if (canonicalDayError === null && canonicalDay?.status === 'CLOSED' && sameStart) {
        const { error: receiptError } = await serviceClient
          .from('operations_sync_event_receipts')
          .insert({
            event_id: closedDay.eventId,
            shop_id: closedDay.shopId,
            idempotency_key: closedDay.idempotencyKey,
            event_type: closedDay.eventType,
            payload_version: closedDay.payloadVersion,
            payload_sha256: payloadSha256,
            envelope_json: envelope,
          });
        if (receiptError === null) {
          await serviceClient
            .from('devices')
            .update({ last_seen_at: new Date().toISOString() })
            .eq('id', deviceId)
            .eq('shop_id', closedDay.shopId)
            .eq('auth_user_id', userData.user.id);
          return jsonResponse(200, { status: 'CONVERGED' });
        }
        console.error('operations-sync closed-day convergence receipt failed', receiptError);
      }
    }
    // A mismatched OPEN identity is a blocked dependency, not a transient generic 500.
    // Keep the immutable local event in the outbox so the origin can deliver End Day first.
    const openConflict = message.match(/TUX_BUSINESS_DAY_OPEN_CONFLICT:([0-9a-f-]{36})/i);
    if (
      openConflict ||
      (error.code === '23505' && message.includes('business_days_one_open_per_shop_idx'))
    ) {
      return jsonResponse(423, {
        error: 'business_day_open_conflict',
        canonicalDayId: openConflict?.[1] ?? null,
        recovery: 'sync_origin_end_day_before_starting_another_day',
      });
    }
    const missingDay = message.match(/TUX_BUSINESS_DAY_DEPENDENCY_MISSING:([0-9a-f-]{36})/i);
    if (
      missingDay ||
      (error.code === '23503' &&
        (message.includes('worker_sessions_business_day_id_fkey') ||
          message.includes('worker_sessions_day_same_shop_fk') ||
          message.includes('orders_business_day_id_fkey')))
    ) {
      return jsonResponse(425, {
        error: 'business_day_dependency_not_ready',
        missingDayId: missingDay?.[1] ?? null,
        recovery: 'deliver_original_business_day_started_event_first',
      });
    }
    if (
      message.includes('TUX_BUSINESS_DAY_SHOP_CONFLICT') ||
      message.includes('TUX_BUSINESS_DAY_REOPEN_FORBIDDEN') ||
      message.includes('TUX_BUSINESS_DAY_ALREADY_CLOSED') ||
      message.includes('TUX_BUSINESS_DAY_OTHER_SESSIONS_ACTIVE')
    ) {
      return jsonResponse(409, { error: 'business_day_identity_conflict' });
    }
    if (message.includes('TUX_BUSINESS_DAY_RECOVERY_REQUIRED')) {
      return jsonResponse(409, {
        error: 'business_day_recovery_required',
        recovery: 'owner_reconciliation_required',
      });
    }
    if (message.includes('TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH')) {
      return jsonResponse(409, {
        error: 'canonical_end_day_financial_mismatch',
        recovery: 'owner_reconciliation_required',
      });
    }
    if (message.includes('TUX_BUSINESS_DAY_PURCHASE_PROJECTION_STALE')) {
      return jsonResponse(409, {
        error: 'business_day_purchase_projection_stale',
        recovery: 'owner_reconciliation_required',
      });
    }
    if (message.includes('TUX_DEVICE_NOT_AUTHORIZED')) {
      return jsonResponse(403, { error: 'device_not_authorized' });
    }
    if (message.includes('TUX_PROTOCOL_CONFLICT')) {
      return jsonResponse(409, { error: 'sync_protocol_conflict' });
    }
    const stale = message.match(/TUX_ORDER_STALE_OPERATIONAL_REVISION:([A-Z_]+):(-?\d+)/);
    if (stale) {
      const conflictId = await recordConflict('LIFECYCLE_CONFLICT');
      if (conflictId === null)
        return jsonResponse(503, { error: 'offline_conflict_registration_unavailable' });
      return jsonResponse(409, {
        error: 'stale_operational_revision',
        canonicalStatus: stale[1],
        canonicalOperationalRevision: Number(stale[2]),
        conflictId,
      });
    }
    if (/TUX_PICKUP_READY_(INVALID|REQUIRED)/.test(message)) {
      const conflictId = await recordConflict('LIFECYCLE_CONFLICT');
      if (conflictId === null)
        return jsonResponse(503, { error: 'offline_conflict_registration_unavailable' });
      return jsonResponse(409, { error: 'pickup_readiness_conflict', conflictId });
    }
    if (message.includes('TUX_DEPENDENCY_MISSING:orders.')) {
      const missingOrder = message.match(/TUX_DEPENDENCY_MISSING:orders\.([0-9a-f-]{36})/i);
      return jsonResponse(425, {
        error: 'order_dependency_not_ready',
        missingOrderId: missingOrder?.[1] ?? null,
        recovery: 'replay_original_order_placement_first',
      });
    }
    if (message.includes('TUX_DEPENDENCY_MISSING')) {
      return jsonResponse(425, { error: 'sync_dependency_not_ready' });
    }
    if (message.includes('TUX_POS_DELIVERY_ZONE_FEE_MISMATCH')) {
      return jsonResponse(409, {
        error: 'delivery_zone_fee_conflict',
        recovery: 'refresh_delivery_zones',
      });
    }
    if (/TUX_DELIVERY_(DISPATCH|RETURN|SETTLEMENT)/.test(message)) {
      return jsonResponse(409, { error: 'delivery_transition_conflict' });
    }
    if (
      message.includes('TUX_BULK_STOCK_INSUFFICIENT') &&
      plan.eventType === 'INVENTORY_MOVEMENT_RECORDED'
    ) {
      return jsonResponse(422, { error: 'bulk_stock_insufficient', eventId: plan.eventId });
    }
    if (message.includes('TUX_INVENTORY_INSUFFICIENT_STOCK')) {
      if (plan.eventType === 'ORDER_PLACED') {
        const conflictId = await recordConflict('STOCK_SHORTAGE');
        if (conflictId === null)
          return jsonResponse(503, { error: 'offline_conflict_registration_unavailable' });
        return jsonResponse(422, { error: 'inventory_reservation_rejected', conflictId });
      }
      return jsonResponse(422, { error: 'inventory_reservation_rejected' });
    }
    if (
      message.includes('TUX_SYNC_') ||
      message.includes('TUX_CONFIGURATION_') ||
      message.includes('TUX_INVENTORY_PLACEMENT_REQUIREMENTS_MISMATCH') ||
      message.includes('TUX_INVENTORY_TERMINAL_SETTLEMENT_MISMATCH') ||
      message.includes('TUX_INVENTORY_RESERVATION_NOT_SETTLED') ||
      message.includes('TUX_INVENTORY_UNDO_REVERSAL_MISMATCH') ||
      message.includes('TUX_INVENTORY_BULK_UNDO_MISMATCH') ||
      message.includes('TUX_INVENTORY_CANCEL_RESTOCK_MISMATCH') ||
      message.includes('TUX_ORDER_TRANSITION_PRECONDITION_MISMATCH')
    ) {
      console.error('operations-sync rejected materialization plan', {
        code: error.code,
        message,
      });
      return jsonResponse(400, { error: 'invalid_materialization_plan' });
    }
    console.error('operations-sync RPC failed', error);
    return jsonResponse(500, { error: 'remote_materialization_failed' });
  }

  const source = envelope as Record<string, unknown>;
  if (source.eventType === 'WORKER_SIGNED_IN' || source.eventType === 'WORKER_SWITCHED') {
    const payload = source.payload as Record<string, unknown>;
    const workerSession = payload.session as Record<string, unknown>;
    const { error: touchError } = await serviceClient.rpc(
      'touch_tux_operations_worker_session_v1',
      {
        p_auth_user_id: userData.user.id,
        p_device_id: deviceId,
        p_business_day_id: source.businessDayId,
        p_worker_session_id: workerSession.id,
      },
    );
    if (touchError) {
      console.error('operations-sync worker session lease attach failed', touchError);
      return jsonResponse(503, { error: 'worker_session_lease_unavailable' });
    }
  }

  return jsonResponse(200, { status: data === 'REPLAY' ? 'REPLAY' : 'APPLIED' });
});
