import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (
  !databaseUrl ||
  !['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(databaseUrl).hostname)
) {
  throw new Error(
    'WhatsApp manual inbox full migration chain requires a disposable loopback TEST_DATABASE_URL',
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
if (
  !migrations.includes(target) ||
  !migrations.includes('20261226220000_whatsapp_manual_only_inbox.sql')
)
  throw new Error('WhatsApp or payroll fixture migration missing');
for (const filename of migrations) {
  if (filename === target)
    psql(
      ['-f', resolve('scripts/fixtures/staff-monthly-payroll-backfill.sql')],
      'pre-migration historical attendance fixture',
    );
  psql(['-f', resolve('supabase/migrations', filename)], filename);
}
psql(
  ['-f', resolve('scripts/fixtures/whatsapp-manual-inbox-assertions.sql')],
  'manual inbox assertions',
);
console.log('Real PostgreSQL: full migration chain and manual inbox assertions passed.');
