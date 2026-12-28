import { normalizeVercelSupabaseEnv } from '../server/vercelSupabaseEnv.js';
import type { GatewayRequest, GatewayResponse } from '../server/supabaseGateway.js';
import { proxyAuthenticatedFunction } from '../server/supabaseGateway.js';

normalizeVercelSupabaseEnv();

export default async function handler(
  request: GatewayRequest,
  response: GatewayResponse,
): Promise<void> {
  const query = new URL(request.url ?? '/', 'http://operations.local').searchParams;
  await proxyAuthenticatedFunction(
    request,
    response,
    query.get('route') === 'customer-contact'
      ? 'operations-customer-contact'
      : query.get('route') === 'purchases'
        ? 'operations-purchases'
        : 'operations-inventory',
  );
}
