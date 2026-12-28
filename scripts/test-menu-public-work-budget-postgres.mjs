import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
// Dedicated disposable, pre-migrated local database only; never a hosted URL.
const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) throw new Error('Isolated TEST_DATABASE_URL required');
const url = new URL(rawUrl);
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
  url.pathname !== '/tux_menu_work_budget_qa'
)
  throw new Error('Dedicated loopback tux_menu_work_budget_qa database required');
const psql = process.env.PSQL_BINARY || 'psql';
const args = [rawUrl, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c'];
const run = (sql) => execFileSync(psql, [...args, sql], { encoding: 'utf8' }).trim();
const claimSql = (kind) =>
  `set role service_role;select allowed::text||':'||retry_after_seconds from public.claim_tux_menu_public_work_budget_v1('${kind}');`;
const claim = (kind) => run(claimSql(kind));
function parallelClaim(kind) {
  return new Promise((resolve, reject) => {
    const child = spawn(psql, [...args, claimSql(kind)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let result = '',
      error = '';
    child.stdout.on('data', (d) => (result += d));
    child.stderr.on('data', (d) => (error += d));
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
  run('select count(*) from private.menu_public_work_budget'),
  '0',
  'fresh database required',
);
// Fill most of each fixed budget within one short DB transaction, then test
// atomic boundary concurrent claims through separate native connections.
run(
  `set role service_role;do $$ declare granted boolean;begin for i in 1..230 loop select allowed into strict granted from public.claim_tux_menu_public_work_budget_v1('INTAKE');if not granted then raise exception 'early synthetic throttle';end if;end loop;end $$;`,
);
const intake = await Promise.all(Array.from({ length: 20 }, () => parallelClaim('INTAKE')));
assert.equal(intake.length, 20, 'Every synthetic intake claim must return a complete response');
assert.equal(intake.filter((x) => x === 'true:0').length, 10);
assert.equal(intake.filter((x) => /^false:[1-9][0-9]*$/.test(x)).length, 10);
assert.equal(claim('QUOTE'), 'true:0', 'INTAKE saturation must not block quote budget');
run(
  `set role service_role;do $$ declare granted boolean;begin for i in 1..109 loop select allowed into strict granted from public.claim_tux_menu_public_work_budget_v1('QUOTE');if not granted then raise exception 'early quote throttle';end if;end loop;end $$;`,
);
const quotes = await Promise.all(Array.from({ length: 20 }, () => parallelClaim('QUOTE')));
assert.equal(quotes.length, 20, 'Every synthetic quote claim must return a complete response');
assert.equal(quotes.filter((x) => x === 'true:0').length, 10);
assert.equal(quotes.filter((x) => /^false:[1-9][0-9]*$/.test(x)).length, 10);
const stamp = run(
  "select window_started_at::text from private.menu_public_work_budget where kind='INTAKE'",
);
assert.match(claim('INTAKE'), /^false:[1-9][0-9]*$/);
assert.equal(
  run("select window_started_at::text from private.menu_public_work_budget where kind='INTAKE'"),
  stamp,
);
assert.equal(
  run("select attempt_count from private.menu_public_work_budget where kind='INTAKE'"),
  '240',
);
assert.equal(
  run("select attempt_count from private.menu_public_work_budget where kind='QUOTE'"),
  '120',
);
run(
  "update private.menu_public_work_budget set window_started_at=clock_timestamp()-interval '61 seconds' where kind='INTAKE'",
);
assert.equal(claim('INTAKE'), 'true:0');
assert.match(claim('QUOTE'), /^false:[1-9][0-9]*$/);
for (const role of ['anon', 'authenticated']) {
  assert.equal(
    run(
      `select has_function_privilege('${role}','public.claim_tux_menu_public_work_budget_v1(text)','EXECUTE')`,
    ),
    'f',
  );
  assert.equal(
    run(`select has_table_privilege('${role}','private.menu_public_work_budget','SELECT')`),
    'f',
  );
}
assert.equal(
  run(
    "select has_function_privilege('service_role','public.claim_tux_menu_public_work_budget_v1(text)','EXECUTE')",
  ),
  't',
);
assert.equal(
  run("select has_table_privilege('service_role','private.menu_public_work_budget','SELECT')"),
  'f',
);
assert.throws(() => claim('OTHER'), /TUX_MENU_PUBLIC_WORK_KIND_INVALID/);
console.log(
  'PASS native PostgreSQL public-work budget: exact 240/120 independent ceilings under concurrent claims; fixed reset; invalid kind and browser ACL. Synthetic only.',
);
