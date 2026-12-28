import { normalizeVercelSupabaseEnv } from '../server/vercelSupabaseEnv.js';
import type { GatewayRequest, GatewayResponse } from '../server/supabaseGateway.js';
import { proxyAuthenticatedFunction } from '../server/supabaseGateway.js';

normalizeVercelSupabaseEnv();

export default async function handler(
  request: GatewayRequest,
  response: GatewayResponse,
): Promise<void> {
  const route = new URL(request.url ?? '/', 'https://tux.invalid').searchParams.get('route');
  if (route === 'managed-secondary' || route === 'managed-primary') {
    const { managedOperationsGateway } = await import('../server/managedOperationsGateway.js');
    await managedOperationsGateway(
      request,
      response,
      route === 'managed-secondary' ? 'secondary' : 'primary',
    );
    return;
  }
  await proxyAuthenticatedFunction(request, response, 'operations-sync');
}
