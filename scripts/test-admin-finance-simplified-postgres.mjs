import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (
  !databaseUrl ||
  !['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(databaseUrl).hostname)
) {
  throw new Error('Simplified Finance requires a disposable loopback TEST_DATABASE_URL');
}
function psql(args, label) {
  const run = spawnSync('psql', [databaseUrl, '-X', '-v', 'ON_ERROR_STOP=1', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (run.status !== 0) {
    process.stderr.write(run.stderr ?? '');
    throw new Error(`${label}: unexpected exit ${run.status}`);
  }
}
psql(
  [
    '-c',
    `drop schema if exists public cascade; create schema public;
drop schema if exists private cascade; create schema private;
drop schema if exists auth cascade; create schema auth;
drop schema if exists storage cascade; create schema storage;
create table storage.buckets(id text primary key,name text not null unique,public boolean not null default false);
do $$ begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon noinherit; end if;
 if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated noinherit; end if;
 if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role noinherit; end if;end $$;
grant usage on schema public to anon,authenticated,service_role;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;`,
  ],
  'disposable database reset',
);
const target = '20261226193100_staff_monthly_payroll.sql';
const migrations = readdirSync(resolve('supabase/migrations'))
  .filter((x) => /^\d+_.+\.sql$/.test(x))
  .sort();
if (
  !migrations.includes(target) ||
  !migrations.includes('20261226203000_finance_simplified_account_actions.sql')
)
  throw new Error('Finance or prerequisite payroll migration missing');
for (const filename of migrations) {
  if (filename === target)
    psql(
      ['-f', resolve('scripts/fixtures/staff-monthly-payroll-backfill.sql')],
      'pre-migration historical attendance fixture',
    );
  psql(['-f', resolve('supabase/migrations', filename)], filename);
}
psql(
  ['-f', resolve('scripts/fixtures/finance-accounts-distribution-assertions.sql')],
  'payment method, expense facts and profit distribution assertions',
);
console.log(
  'Real PostgreSQL: atomic payment-method publication, canonical mappings, paid-expense facts and immutable profit distribution passed.',
);

// A real concurrent race: two different commands must not both draw the same funds.
// This also verifies that the account row lock protects the read-then-post balance check.
const concurrencyAccount = 'b1000000-0000-4000-8000-000000000099';
const owner = 'b1000000-0000-4000-8000-000000000003';
const shop = 'b1000000-0000-4000-8000-000000000002';
const business = 'b1000000-0000-4000-8000-000000000001';
psql(
  [
    '-c',
    `insert into public.finance_accounts(id,business_id,shop_id,account_type,name,opening_balance_minor)
   values('${concurrencyAccount}','${business}','${shop}','BANK','Concurrent test account',1000)`,
  ],
  'concurrent distribution test funding',
);
const { spawn } = await import('node:child_process');
function draw(command) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'psql',
      [
        databaseUrl,
        '-X',
        '-A',
        '-t',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        `select public.finance_record_distribution_v1('${owner}','${shop}','${concurrencyAccount}',
       '[{"employeeId":"${owner}","amountMinor":700}]'::jsonb,'${command}');`,
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let output = '';
    let errors = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      errors += chunk;
    });
    child.on('error', reject);
    child.on('close', (status) => {
      if (status !== 0) return reject(new Error(`concurrent draw ${status}: ${errors}`));
      try {
        resolve(JSON.parse(output.trim()));
      } catch (error) {
        reject(error);
      }
    });
  });
}
const outcomes = await Promise.all([draw('concurrent-one'), draw('concurrent-two')]);
if (
  outcomes.filter((r) => r.ok === true).length !== 1 ||
  outcomes.filter((r) => r.code === 'finance_insufficient_funds').length !== 1
) {
  throw new Error(`Concurrent distribution did not protect funds: ${JSON.stringify(outcomes)}`);
}
psql(
  [
    '-c',
    `do $$ begin
  if (select count(*) from private.finance_profit_distributions where account_id='${concurrencyAccount}')<>1
    or (select sum(amount_minor) from public.finance_movements where finance_account_id='${concurrencyAccount}')<>-700
  then raise exception 'Concurrent distribution wrote duplicate history or ledger effects';end if;
end $$;`,
  ],
  'concurrent ledger integrity',
);
console.log('Real PostgreSQL: concurrent competing distributions serialized, one draw posted.');
