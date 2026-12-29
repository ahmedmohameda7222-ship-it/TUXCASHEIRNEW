import { createClient } from '@supabase/supabase-js';
import {
  deletionIdentityFromVerifiedToken,
  handleCustomerAccountDeletion,
  type CustomerDeletionStore,
} from './customer-account-delete.ts';
Deno.serve(async (request) => {
  const url = Deno.env.get('SUPABASE_URL'),
    anon = Deno.env.get('SUPABASE_ANON_KEY'),
    role = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const origin = Deno.env.get('TUX_MENU_CUSTOMER_AUTH_ORIGIN') ?? 'https://tux-menu.vercel.app';
  // The feature remains explicitly disabled until privacy and provider validation.
  if (Deno.env.get('TUX_MENU_CUSTOMER_DELETE_ENABLED') !== 'true' || !url || !anon || !role)
    return Response.json(
      { status: 'UNAVAILABLE' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  const auth = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const trusted = createClient(url, role, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const rpc = async (name: string, args: Record<string, string>) => {
    const { data, error } = await trusted.rpc(name, args);
    if (error) throw error;
    return data as { status: string };
  };
  const store: CustomerDeletionStore = {
    async verify(token) {
      const { data, error } = await auth.auth.getUser(token);
      if (error || !data.user?.email || !data.user.email_confirmed_at) return null;
      return deletionIdentityFromVerifiedToken(
        token,
        data.user.id,
        data.user.app_metadata?.providers,
      );
    },
    prepare: (userId, sessionId, digest) =>
      rpc('prepare_tux_menu_customer_deletion_v1', {
        p_user_id: userId,
        p_session_id: sessionId,
        p_proof_digest: digest,
      }),
    complete: (userId, sessionId, digest, method) =>
      rpc('complete_tux_menu_customer_deletion_v1', {
        p_user_id: userId,
        p_fresh_session_id: sessionId,
        p_proof_digest: digest,
        p_method: method,
      }),
    status: (digest) =>
      rpc('read_tux_menu_customer_deletion_status_v1', { p_proof_digest: digest }),
  };
  return handleCustomerAccountDeletion(request, store, origin);
});
