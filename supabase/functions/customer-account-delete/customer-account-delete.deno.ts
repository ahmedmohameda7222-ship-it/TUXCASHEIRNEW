const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ORIGINAL = '33333333-3333-4333-8333-333333333333';
const FRESH = '44444444-4444-4444-8444-444444444444';
const ORIGIN = 'https://tux-menu.vercel.app';
const PROOF = 'a'.repeat(64);
const token = (subject: string, session: string, method: string) =>
  'fixture.' +
  btoa(JSON.stringify({ sub: subject, session_id: session, amr: [{ method }] })).replaceAll(
    '=',
    '',
  ) +
  '.fixture';
const oldToken = token(USER, ORIGINAL, 'password');
const freshToken = token(USER, FRESH, 'password');
const outsider = token(OTHER, FRESH, 'password');
const recovery = token(USER, FRESH, 'recovery');
const google = token(USER, FRESH, 'oauth');
function equal(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error(`expected ${expected}, got ${actual}`);
}
const json = (body: unknown, status = 200) => Response.json(body, { status });
Deno.test(
  'actual customer deletion Edge SDK enforces feature, subject, method and service RPC boundaries',
  async () => {
    const controller = new AbortController();
    let authCalls = 0;
    let rpcCalls = 0;
    let blocked = true;
    let deleted = false;
    let digest = '';
    const mock = Deno.serve(
      { hostname: '127.0.0.1', port: 0, signal: controller.signal, onListen() {} },
      async (request) => {
        const path = new URL(request.url).pathname;
        if (path === '/auth/v1/user') {
          authCalls++;
          equal(request.headers.get('apikey'), 'fixture-only-anon-key');
          const supplied = request.headers.get('authorization')?.replace(/^Bearer /, '');
          if (
            deleted ||
            ![oldToken, freshToken, outsider, recovery, google].includes(supplied ?? '')
          )
            return json({ message: 'invalid' }, 401);
          // Intentional mismatch: a verified Auth identity must supersede caller JWT claims.
          return json({
            id: USER,
            email: 'fixture@example.invalid',
            email_confirmed_at: '2026-01-01T00:00:00Z',
            app_metadata: { providers: ['email', 'google'] },
            user_metadata: {},
            aud: 'authenticated',
          });
        }
        if (!path.startsWith('/rest/v1/rpc/')) return json({ message: 'unexpected route' }, 500);
        rpcCalls++;
        equal(request.headers.get('apikey'), 'fixture-only-service-key');
        equal(request.headers.get('authorization'), 'Bearer fixture-only-service-key');
        const args = await request.json();
        if (path.endsWith('/prepare_tux_menu_customer_deletion_v1')) {
          equal(args.p_user_id, USER);
          equal(args.p_session_id, ORIGINAL);
          digest = args.p_proof_digest;
          if (!/^[a-f0-9]{64}$/.test(digest) || digest === PROOF)
            throw new Error('proof was not digested');
          return json({ status: 'PREPARED' });
        }
        if (path.endsWith('/complete_tux_menu_customer_deletion_v1')) {
          equal(args.p_user_id, USER);
          equal(args.p_proof_digest, digest);
          if (args.p_fresh_session_id !== FRESH)
            return json({ code: '42501', message: 'fixture denied' }, 403);
          equal(args.p_method, blocked ? 'password' : 'oauth');
          if (blocked) return json({ status: 'ORDER_IN_PROGRESS' });
          deleted = true;
          return json({ status: 'DELETED' });
        }
        if (path.endsWith('/read_tux_menu_customer_deletion_status_v1'))
          return json({
            status: deleted && args.p_proof_digest === digest ? 'DELETED' : 'UNKNOWN',
            secret: 'never expose',
          });
        return json({ message: 'unexpected RPC' }, 500);
      },
    );
    const config = {
      SUPABASE_URL: 'http://127.0.0.1:' + (mock.addr as Deno.NetAddr).port,
      SUPABASE_ANON_KEY: 'fixture-only-anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'fixture-only-service-key',
      TUX_MENU_CUSTOMER_AUTH_ORIGIN: ORIGIN,
      TUX_MENU_CUSTOMER_DELETE_ENABLED: 'false',
    };
    const original = Object.fromEntries(Object.keys(config).map((key) => [key, Deno.env.get(key)]));
    const serve = Deno.serve;
    let handle: ((request: Request) => Response | Promise<Response>) | undefined;
    try {
      for (const [k, v] of Object.entries(config)) Deno.env.set(k, v);
      Deno.serve = ((handler: typeof handle) => {
        handle = handler;
        return mock;
      }) as typeof Deno.serve;
      await import('./index.ts');
      Deno.serve = serve;
      if (!handle) throw new Error('Actual Edge handler not registered');
      const call = async (
        action: string,
        expected: number,
        status: string,
        bearer?: string,
        proof = PROOF,
        origin = ORIGIN,
      ) => {
        const response = await handle!(
          new Request('http://fixture.invalid/delete', {
            method: 'POST',
            headers: {
              origin,
              'content-type': 'application/json',
              ...(bearer ? { authorization: 'Bearer ' + bearer } : {}),
            },
            body: JSON.stringify({ action, proof }),
          }),
        );
        const result = await response.json();
        equal(response.status, expected);
        equal(result.status, status);
        equal(response.headers.get('cache-control'), 'no-store');
        equal(JSON.stringify(result), JSON.stringify({ status }));
      };
      await call('prepare', 503, 'UNAVAILABLE', oldToken);
      equal(authCalls, 0);
      equal(rpcCalls, 0);
      Deno.env.set('TUX_MENU_CUSTOMER_DELETE_ENABLED', 'true');
      await call('prepare', 403, 'FORBIDDEN', oldToken, PROOF, 'https://other.invalid');
      await call('prepare', 401, 'AUTH_REQUIRED');
      await call('prepare', 401, 'AUTH_REQUIRED', 'not-verified');
      await call('prepare', 401, 'AUTH_REQUIRED', outsider);
      equal(rpcCalls, 0);
      await call('prepare', 200, 'PREPARED', oldToken);
      await call('complete', 403, 'FRESH_AUTH_REQUIRED', recovery);
      await call('complete', 403, 'FORBIDDEN', oldToken);
      await call('complete', 409, 'ORDER_IN_PROGRESS', freshToken);
      blocked = false;
      await call('complete', 200, 'DELETED', google);
      await call('complete', 401, 'AUTH_REQUIRED', freshToken);
      await call('status', 200, 'DELETED');
      await call('status', 200, 'UNKNOWN', undefined, 'b'.repeat(64));
      equal(rpcCalls, 6);
    } finally {
      Deno.serve = serve;
      for (const [key, value] of Object.entries(original))
        if (value === undefined) Deno.env.delete(key);
        else Deno.env.set(key, value);
      controller.abort();
      await mock.finished;
    }
  },
);
