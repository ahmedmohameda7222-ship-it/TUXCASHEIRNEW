const EDGE_ORIGIN = 'http://127.0.0.1:8000';
const SECRET = 'test-only-bootstrap-hmac-secret-with-more-than-32-bytes';
const DEVICE_ID = '22222222-2222-4222-8222-222222222221';
const RATE_KEY_A = 'a'.repeat(64);
const RATE_KEY_B = 'b'.repeat(64);
const SHOP_A = '10000000-0000-4000-8000-000000000001';
const SHOP_B = '10000000-0000-4000-8000-000000000002';

interface BootstrapBody {
  readonly pin: string;
  readonly deviceId: string;
  readonly deviceLabel: string;
  readonly rateLimitKey: string;
  readonly shopId?: string;
}

interface RecordedCall {
  readonly pathname: string;
  readonly body: Record<string, unknown> | null;
}

function canonicalRequest(body: BootstrapBody, timestamp: number, nonce: string): string {
  return JSON.stringify([
    body.shopId === undefined ? 'tux-device-bootstrap:v1' : 'tux-device-bootstrap:v2',
    timestamp,
    nonce,
    body.rateLimitKey.toLowerCase(),
    body.deviceId.toLowerCase(),
    body.deviceLabel,
    body.pin,
    ...(body.shopId === undefined ? [] : [body.shopId.toLowerCase()]),
  ]);
}

async function signature(body: BootstrapBody, timestamp: number, nonce: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const bytes = new Uint8Array(
    await crypto.subtle.sign(
      'HMAC',
      key,
      new TextEncoder().encode(canonicalRequest(body, timestamp, nonce)),
    ),
  );
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function signedHeaders(
  body: BootstrapBody,
  timestamp: number,
  nonce: string,
): Promise<Record<string, string>> {
  return {
    'content-type': 'application/json',
    'x-tux-bootstrap-timestamp': String(timestamp),
    'x-tux-bootstrap-nonce': nonce,
    'x-tux-bootstrap-signature': await signature(body, timestamp, nonce),
  };
}

async function postBootstrap(
  body: BootstrapBody,
  headers: Record<string, string> = { 'content-type': 'application/json' },
): Promise<Response> {
  const response = await fetch(EDGE_ORIGIN, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  await response.body?.cancel();
  return response;
}

async function waitForEdge(): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(EDGE_ORIGIN);
      await response.body?.cancel();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error('device-bootstrap Edge test process did not start');
}

Deno.test(
  'device-bootstrap requires cryptographic Vercel provenance before rate limiting',
  async (test) => {
    const calls: RecordedCall[] = [];
    const claimedNonces = new Set<string>();
    let permitScopedShopLookup = false;
    let activeRestaurantCount = 1;
    const controller = new AbortController();
    const mock = Deno.serve(
      { hostname: '127.0.0.1', port: 0, signal: controller.signal, onListen() {} },
      async (request) => {
        const url = new URL(request.url);
        let body: Record<string, unknown> | null = null;
        if (request.method !== 'GET') {
          try {
            const parsed: unknown = await request.json();
            if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
              body = parsed as Record<string, unknown>;
            }
          } catch {
            body = null;
          }
        }
        calls.push({ pathname: url.pathname, body });

        if (url.pathname.endsWith('/rest/v1/rpc/claim_tux_bootstrap_request_nonce')) {
          const nonce = typeof body?.['p_nonce'] === 'string' ? body['p_nonce'] : '';
          const first = nonce.length > 0 && !claimedNonces.has(nonce);
          if (first) claimedNonces.add(nonce);
          return new Response(JSON.stringify(first), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (
          url.pathname.endsWith('/rest/v1/rpc/claim_tux_public_worker_pin_bootstrap_attempt_v1')
        ) {
          return new Response(
            JSON.stringify([{ allowed: permitScopedShopLookup, retry_after_seconds: 900 }]),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            },
          );
        }
        if (url.pathname.endsWith('/rest/v1/shops') && request.method === 'GET') {
          if (
            url.searchParams.has('id') ||
            url.searchParams.get('active') !== 'eq.true' ||
            url.searchParams.get('lifecycle_state') !== 'eq.ACTIVE'
          ) {
            return new Response(JSON.stringify({ error: 'unsafe_restaurant_query' }), {
              status: 500,
            });
          }
          return new Response(
            JSON.stringify(
              [
                { id: SHOP_A, name: 'Maadi', active: true },
                { id: SHOP_B, name: 'Conflicting restaurant', active: true },
              ].slice(0, activeRestaurantCount),
            ),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            },
          );
        }
        if (url.pathname.endsWith('/rest/v1/business_shops') && request.method === 'GET') {
          return new Response(
            JSON.stringify([{ business_id: '30000000-0000-4000-8000-000000000001' }]),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            },
          );
        }
        if (
          url.pathname.endsWith('/rest/v1/employee_shop_assignments') &&
          request.method === 'GET'
        ) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ error: 'unexpected_mock_call' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      },
    );

    const mockAddress = mock.addr as Deno.NetAddr;
    const child = new Deno.Command(Deno.execPath(), {
      args: [
        'run',
        '--allow-env',
        '--allow-net',
        '--config',
        'supabase/functions/device-bootstrap/deno.json',
        'supabase/functions/device-bootstrap/index.ts',
      ],
      env: {
        SUPABASE_URL: `http://127.0.0.1:${mockAddress.port}`,
        SUPABASE_ANON_KEY: 'publishable-test-key',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-key',
        TUX_BOOTSTRAP_HMAC_SECRET: SECRET,
      },
      stdout: 'null',
      stderr: 'null',
    }).spawn();

    try {
      await waitForEdge();
      const body: BootstrapBody = {
        pin: '1234',
        deviceId: DEVICE_ID,
        deviceLabel: 'Rotating label',
        rateLimitKey: RATE_KEY_A,
      };

      await test.step('retired directory GET cannot read Supabase', async () => {
        calls.length = 0;
        const response = await fetch(EDGE_ORIGIN, { method: 'GET' });
        if (response.status !== 405) throw new Error('retired branch directory was accessible');
        await response.body?.cancel();
        if (calls.length !== 0) throw new Error('retired branch listing accessed Supabase');
      });

      await test.step('unsigned direct callers cannot create a rate-limit bucket', async () => {
        calls.length = 0;
        const response = await postBootstrap(body);
        if (response.status !== 401 && response.status !== 403) {
          throw new Error(
            `expected unsigned provenance rejection, received HTTP ${response.status}`,
          );
        }
        if (calls.length !== 0)
          throw new Error('unsigned request reached Supabase before rejection');
      });

      await test.step('valid trusted proof reaches nonce claim and the trusted abuse bucket', async () => {
        calls.length = 0;
        const timestamp = Math.floor(Date.now() / 1000);
        const nonce = crypto.randomUUID();
        const response = await postBootstrap(body, await signedHeaders(body, timestamp, nonce));
        if (response.status !== 429) {
          throw new Error(
            `expected mocked rate limiter to throttle trusted request, received ${response.status}`,
          );
        }
        if (!calls[0]?.pathname.endsWith('/rest/v1/rpc/claim_tux_bootstrap_request_nonce')) {
          throw new Error('trusted request did not claim its replay nonce first');
        }
        const rateCall = calls.find((call) =>
          call.pathname.endsWith('/rest/v1/rpc/claim_tux_public_worker_pin_bootstrap_attempt_v1'),
        );
        if (rateCall?.body?.['p_rate_key'] !== RATE_KEY_A) {
          throw new Error('trusted request did not use the signed abuse identity');
        }
      });

      await test.step('tampering with the abuse identity after signing is rejected', async () => {
        calls.length = 0;
        const timestamp = Math.floor(Date.now() / 1000);
        const nonce = crypto.randomUUID();
        const headers = await signedHeaders(body, timestamp, nonce);
        const tampered = { ...body, rateLimitKey: RATE_KEY_B };
        const response = await postBootstrap(tampered, headers);
        if (response.status !== 401 && response.status !== 403) {
          throw new Error(`expected tampered proof rejection, received HTTP ${response.status}`);
        }
        if (calls.length !== 0)
          throw new Error('tampered request reached Supabase before rejection');
      });

      await test.step('tampering with the HMAC-bound shop after signing is rejected before Supabase', async () => {
        calls.length = 0;
        const selected: BootstrapBody = { ...body, shopId: SHOP_A };
        const timestamp = Math.floor(Date.now() / 1000);
        const nonce = crypto.randomUUID();
        const headers = await signedHeaders(selected, timestamp, nonce);
        const response = await postBootstrap({ ...selected, shopId: SHOP_B }, headers);
        if (response.status !== 401) {
          throw new Error('unsigned shop substitution was accepted');
        }
        if (calls.length !== 0) throw new Error('shop tampering reached Supabase');
      });

      await test.step('a legacy signed matching shop ID still resolves the sole active restaurant', async () => {
        permitScopedShopLookup = true;
        calls.length = 0;
        const selected: BootstrapBody = { ...body, shopId: SHOP_A };
        const response = await postBootstrap(
          selected,
          await signedHeaders(selected, Math.floor(Date.now() / 1000), crypto.randomUUID()),
        );
        permitScopedShopLookup = false;
        if (response.status !== 401) {
          throw new Error(
            `expected invalid PIN after scoped lookup, received HTTP ${response.status}`,
          );
        }
        const shops = calls.filter((call) => call.pathname.endsWith('/rest/v1/shops'));
        if (shops.length !== 1)
          throw new Error('sole active restaurant was not queried exactly once');
        const businesses = calls.filter((call) =>
          call.pathname.endsWith('/rest/v1/business_shops'),
        );
        const assignments = calls.filter((call) =>
          call.pathname.endsWith('/rest/v1/employee_shop_assignments'),
        );
        const workers = calls.filter((call) => call.pathname.endsWith('/rest/v1/workers'));
        if (businesses.length !== 1 || assignments.length !== 1) {
          throw new Error('employee PIN login did not scope the business and assigned shop');
        }
        if (workers.length !== 0) {
          throw new Error(
            'login still looked up legacy workers before verifying employee assignment',
          );
        }
      });

      await test.step('no or conflicting active restaurants fail before PIN lookup', async () => {
        permitScopedShopLookup = true;
        try {
          for (const count of [0, 2]) {
            activeRestaurantCount = count;
            calls.length = 0;
            const response = await postBootstrap(
              body,
              await signedHeaders(body, Math.floor(Date.now() / 1000), crypto.randomUUID()),
            );
            if (response.status !== 503) throw new Error('ambiguous restaurant accepted');
            if (calls.some((call) => call.pathname.endsWith('/rest/v1/business_shops'))) {
              throw new Error('ambiguous restaurant reached PIN lookup');
            }
          }
        } finally {
          activeRestaurantCount = 1;
          permitScopedShopLookup = false;
        }
      });

      await test.step('legacy wrong restaurant ID cannot bypass the sole restaurant', async () => {
        permitScopedShopLookup = true;
        calls.length = 0;
        const wrong: BootstrapBody = { ...body, shopId: SHOP_B };
        try {
          const response = await postBootstrap(
            wrong,
            await signedHeaders(wrong, Math.floor(Date.now() / 1000), crypto.randomUUID()),
          );
          if (response.status !== 401) throw new Error('foreign restaurant accepted');
          if (calls.some((call) => call.pathname.endsWith('/rest/v1/business_shops'))) {
            throw new Error('foreign restaurant reached PIN lookup');
          }
        } finally {
          permitScopedShopLookup = false;
        }
      });

      await test.step('stale signed requests are rejected before Supabase', async () => {
        calls.length = 0;
        const timestamp = Math.floor(Date.now() / 1000) - 600;
        const nonce = crypto.randomUUID();
        const response = await postBootstrap(body, await signedHeaders(body, timestamp, nonce));
        if (response.status !== 401 && response.status !== 403) {
          throw new Error(`expected stale proof rejection, received HTTP ${response.status}`);
        }
        if (calls.length !== 0) throw new Error('stale request reached Supabase before rejection');
      });

      await test.step('replaying the same signed request is rejected after the first claim', async () => {
        calls.length = 0;
        const timestamp = Math.floor(Date.now() / 1000);
        const nonce = crypto.randomUUID();
        const headers = await signedHeaders(body, timestamp, nonce);
        const first = await postBootstrap(body, headers);
        if (first.status !== 429) {
          throw new Error(`expected first trusted request to reach limiter, got ${first.status}`);
        }
        const second = await postBootstrap(body, headers);
        if (second.status !== 409) {
          throw new Error(`expected replay rejection, received HTTP ${second.status}`);
        }
        const nonceClaims = calls.filter((call) =>
          call.pathname.endsWith('/rest/v1/rpc/claim_tux_bootstrap_request_nonce'),
        );
        const rateClaims = calls.filter((call) =>
          call.pathname.endsWith('/rest/v1/rpc/claim_tux_public_worker_pin_bootstrap_attempt_v1'),
        );
        if (nonceClaims.length !== 2 || rateClaims.length !== 1) {
          throw new Error('replayed proof was not stopped before a second rate-limit claim');
        }
      });
    } finally {
      child.kill('SIGTERM');
      await child.status;
      controller.abort();
      await mock.finished;
    }
  },
);
