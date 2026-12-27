import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (
  !databaseUrl ||
  !['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(databaseUrl).hostname)
) {
  throw new Error(
    'Simple reports full migration chain requires a disposable loopback TEST_DATABASE_URL',
  );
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
if (!migrations.includes(target) || !migrations.includes('20261226210000_simple_owner_reports.sql'))
  throw new Error('Simple reports or payroll fixture migration missing');
for (const filename of migrations) {
  if (filename === target)
    psql(
      ['-f', resolve('scripts/fixtures/staff-monthly-payroll-backfill.sql')],
      'pre-migration historical attendance fixture',
    );
  psql(['-f', resolve('supabase/migrations', filename)], filename);
}
psql(
  [
    '-c',
    `do $$ declare a uuid:='b1000000-0000-4000-8000-000000000003'; s uuid:='b1000000-0000-4000-8000-000000000002'; area text; r jsonb; begin
 foreach area in array array['sales','products','profit','inventory-consumption'] loop
  r:=public.simple_report_v1(a,s,area,'2026-02-01','2026-02-28');
  if r->>'ok'<>'true' then raise exception 'Actual migration chain report failed: %',r; end if;
 end loop;
 r:=public.simple_report_orders_v1(a,s,'2026-02-01','2026-02-28','all',null,0);
 if r->>'ok'<>'true' then raise exception 'Actual migration chain drill failed: %',r;end if;
 r:=public.read_admin_home_v1(a,s);
 if r->>'ok'<>'true' or r->>'shopId'<>s::text then raise exception 'Actual migration chain Home failed: %',r;end if;
end $$;`,
  ],
  'all four canonical reports and order drill over full migration chain',
);
console.log('Real PostgreSQL: full migration chain and all four simple report schemas passed.');
psql(
  ['-f', resolve('supabase/tests/admin_report_recipe_coverage.sql')],
  'set-wise recipe coverage equivalence',
);
console.log('Real PostgreSQL: historical recipe coverage equivalence passed.');
// Reuse the same isolated full migration chain instead of repeating all migrations.
psql(
  ['-f', resolve('scripts/fixtures/whatsapp-manual-inbox-assertions.sql')],
  'manual inbox assertions',
);
console.log(
  'Real PostgreSQL: signed-channel callback ordering, Business App echoes, quick replies and read watermark passed.',
);
