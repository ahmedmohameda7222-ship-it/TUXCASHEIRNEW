import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';

// Only operate on a dedicated, disposable local database with the canonical
// migrations already applied. No live/remote route and no actual PIN guesses.
const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) throw new Error('Isolated TEST_DATABASE_URL required');
const url = new URL(rawUrl);
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
  url.pathname !== '/tux_admin_pin_rate_qa'
) {
  throw new Error('Expected dedicated disposable tux_admin_pin_rate_qa database on loopback');
}
const args = [rawUrl, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c'];
const psql = process.env.PSQL_BINARY || 'psql';
const run = (sql) => execFileSync(psql, [...args, sql], { encoding: 'utf8' }).trim();
const key = (n) => n.toString(16).padStart(64, '0');
// The baseline public Edge uses the old device-key-only RPC. Keep the red
// regression meaningful before the new public-specific RPC exists.
const publicClaim =
  run(
    "select to_regprocedure('public.claim_tux_public_worker_pin_bootstrap_attempt_v1(text,integer,integer)') is not null",
  ) === 't'
    ? 'claim_tux_public_worker_pin_bootstrap_attempt_v1'
    : 'claim_tux_worker_pin_bootstrap_attempt';
const claimSql = (n) =>
  `set role service_role;select allowed::text||':'||retry_after_seconds from public.${publicClaim}('${key(n)}',8,900);`;
const claim = (n) => run(claimSql(n));
function parallelClaim(n) {
  return new Promise((resolve, reject) => {
    const child = spawn(psql, [...args, claimSql(n)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let result = '',
      error = '';
    child.stdout.on('data', (data) => {
      result += data;
    });
    child.stderr.on('data', (data) => {
      error += data;
    });
    child.on('error', reject);
    // The exit event can precede stdout/stderr EOF. Count only complete responses.
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(error || `psql exited ${code}`));
      const response = result.trim();
      if (!/^(true:0|false:[1-9][0-9]*)$/.test(response)) {
        return reject(new Error('Incomplete or invalid psql response'));
      }
      resolve(response);
    });
  });
}
assert.equal(
  run('select count(*) from private.worker_pin_bootstrap_rate_limits'),
  '0',
  'Fresh disposable database required',
);
// Per-network cap and successful clear remain compatible with existing login, rotation, and reauth service calls.
for (let i = 0; i < 8; i++) assert.equal(claim(2), 'true:0');
assert.match(claim(2), /^false:[1-9][0-9]*$/);
run(`set role service_role;select public.clear_tux_worker_pin_bootstrap_attempts('${key(2)}');`);
assert.equal(claim(2), 'true:0');
// Force only the synthetic existing network windows past the expiry so the
// independent concurrency scenario starts with all fresh budgets.
run(
  `update private.worker_pin_bootstrap_rate_limits set window_started_at=clock_timestamp()-interval '16 minutes';`,
);
if (
  run("select to_regclass('private.worker_pin_bootstrap_audience_rate_limit') is not null") === 't'
) {
  run(
    `update private.worker_pin_bootstrap_audience_rate_limit set window_started_at=clock_timestamp()-interval '16 minutes';`,
  );
}
const concurrent = await Promise.all(
  Array.from({ length: 48 }, (_, index) => parallelClaim(index + 100)),
);
assert.equal(concurrent.length, 48, 'Every synthetic claim must return a complete response');
assert.equal(
  concurrent.filter((r) => r === 'true:0').length,
  40,
  'Audience cap must apply across concurrent distinct networks',
);
assert.equal(concurrent.filter((r) => /^false:[1-9][0-9]*$/.test(r)).length, 8);
// An already-enrolled device must not be locked out by public onboarding abuse.
assert.equal(
  run(
    `set role service_role;select allowed::text||':'||retry_after_seconds from public.claim_tux_worker_pin_bootstrap_attempt('${key(999)}',8,900);`,
  ),
  'true:0',
);
// Clearing one successful network must not wipe the independent global budget.
const origin = 100 + concurrent.findIndex((r) => r === 'true:0');
const before = run(
  'select window_started_at::text from private.worker_pin_bootstrap_audience_rate_limit',
);
run(
  `set role service_role;select public.clear_tux_worker_pin_bootstrap_attempts('${key(origin)}');`,
);
assert.match(claim(origin), /^false:[1-9][0-9]*$/);
assert.equal(
  run('select window_started_at::text from private.worker_pin_bootstrap_audience_rate_limit'),
  before,
  'Rejected attempts must not extend outage window',
);
assert.equal(
  run('select attempt_count from private.worker_pin_bootstrap_audience_rate_limit'),
  '40',
);
// No apparent indefinite lockout: both fixed budgets reset after a full window.
run(
  `update private.worker_pin_bootstrap_audience_rate_limit set window_started_at=clock_timestamp()-interval '16 minutes';update private.worker_pin_bootstrap_rate_limits set window_started_at=clock_timestamp()-interval '16 minutes';`,
);
assert.equal(claim(origin), 'true:0');
for (const role of ['anon', 'authenticated']) {
  assert.equal(
    run(
      `select has_function_privilege('${role}','public.claim_tux_public_worker_pin_bootstrap_attempt_v1(text,integer,integer)','EXECUTE')`,
    ),
    'f',
  );
  assert.equal(
    run(
      `select has_table_privilege('${role}','private.worker_pin_bootstrap_audience_rate_limit','SELECT')`,
    ),
    'f',
  );
}
assert.equal(
  run(
    "select has_function_privilege('service_role','public.claim_tux_public_worker_pin_bootstrap_attempt_v1(text,integer,integer)','EXECUTE')",
  ),
  't',
);
assert.equal(
  run(
    "select has_table_privilege('service_role','private.worker_pin_bootstrap_audience_rate_limit','SELECT')",
  ),
  'f',
);
console.log(
  'PASS native PostgreSQL: public worker bootstrap/enrolled isolation, per-network 8, concurrent global 40/48, clear isolation, fixed-window reset, ACL. Synthetic only.',
);
