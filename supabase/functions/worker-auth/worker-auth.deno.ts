const SHOP = '11111111-1111-4111-8111-111111111111';
const DEVICE = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const WORKER = '44444444-4444-4444-8444-444444444444';
const HASH =
  'pbkdf2-sha256$210000$00112233445566778899aabbccddeeff$765bcbd75d801a890c7e51e1cbc3a5f1b8f48020235210cab074e144533ea422';

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
}
function assertEqual(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error(`expected ${expected}, got ${actual}`);
}

Deno.test(
  'actual worker PIN endpoint preserves canonical PBKDF2 bytes and validation',
  async () => {
    const controller = new AbortController();
    let storedHash = HASH;
    let clearedAttempts = 0;
    const mock = Deno.serve(
      { hostname: '127.0.0.1', port: 0, signal: controller.signal, onListen() {} },
      (request) => {
        const url = new URL(request.url);
        switch (url.pathname) {
          case '/auth/v1/user':
            return json({ id: USER, app_metadata: {}, user_metadata: {}, aud: 'authenticated' });
          case '/rest/v1/devices':
            assertEqual(url.searchParams.get('id'), 'eq.' + DEVICE);
            assertEqual(url.searchParams.get('auth_user_id'), 'eq.' + USER);
            assertEqual(url.searchParams.get('active'), 'eq.true');
            return json({ id: DEVICE, shop_id: SHOP, auth_user_id: USER, active: true });
          case '/rest/v1/shop_memberships':
            assertEqual(url.searchParams.get('shop_id'), 'eq.' + SHOP);
            assertEqual(url.searchParams.get('auth_user_id'), 'eq.' + USER);
            return json({ role: 'OPERATIONS_DEVICE', active: true });
          case '/rest/v1/rpc/claim_tux_worker_pin_bootstrap_attempt':
            return json([{ allowed: true, retry_after_seconds: 900 }]);
          case '/rest/v1/workers':
            assertEqual(url.searchParams.get('shop_id'), 'eq.' + SHOP);
            assertEqual(url.searchParams.get('active'), 'eq.true');
            return json([
              {
                id: WORKER,
                shop_id: SHOP,
                display_name: 'Fixture worker',
                pin_hash: storedHash,
                active: true,
              },
            ]);
          case '/rest/v1/rpc/clear_tux_worker_pin_bootstrap_attempts':
            clearedAttempts++;
            return json(null);
          default:
            return new Response('unexpected fixture route', { status: 500 });
        }
      },
    );
    const config = {
      SUPABASE_URL: 'http://127.0.0.1:' + (mock.addr as Deno.NetAddr).port,
      SUPABASE_ANON_KEY: 'fixture-only-anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'fixture-only-service-key',
    };
    const oldConfig = Object.fromEntries(
      Object.keys(config).map((key) => [key, Deno.env.get(key)]),
    );
    for (const [key, value] of Object.entries(config)) Deno.env.set(key, value);
    const originalServe = Deno.serve;
    let handle: ((request: Request) => Response | Promise<Response>) | undefined;
    try {
      // Capture the real exported Edge handler without binding its default public port.
      // The Supabase SDK uses the disposable loopback HTTP endpoint above.
      Deno.serve = ((handler: typeof handle) => {
        handle = handler;
        return mock;
      }) as typeof Deno.serve;
      await import('./index.ts');
      Deno.serve = originalServe;
      if (!handle) throw new Error('worker-auth did not register its actual handler');
      const verify = async (pin: string, expectedStatus: number, expectedError?: string) => {
        const response = await handle!(
          new Request('http://fixture.invalid', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: 'Bearer fixture-only-token',
              'x-tux-device-id': DEVICE,
            },
            body: JSON.stringify({ pin }),
          }),
        );
        const result = await response.json();
        assertEqual(response.status, expectedStatus);
        if (expectedError) assertEqual(result.error, expectedError);
        else {
          assertEqual(result.worker.id, WORKER);
          assertEqual(result.worker.shopId, SHOP);
          assertEqual(result.worker.pinHash, HASH);
        }
      };
      await verify('4826', 200);
      await verify('4827', 401, 'invalid_pin');
      storedHash = HASH.replace('$210000$', '$99999$');
      await verify('4826', 401, 'invalid_pin');
      storedHash = HASH.replace('00112233445566778899aabbccddeeff', '001');
      await verify('4826', 401, 'invalid_pin');
      storedHash = HASH;
      await verify('4826', 200);
      assertEqual(clearedAttempts, 2);
    } finally {
      Deno.serve = originalServe;
      for (const [key, value] of Object.entries(oldConfig)) {
        if (value === undefined) Deno.env.delete(key);
        else Deno.env.set(key, value);
      }
      controller.abort();
      await mock.finished;
    }
  },
);
