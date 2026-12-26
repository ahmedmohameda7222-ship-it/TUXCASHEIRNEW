import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const db = process.env.TEST_DATABASE_URL;
if (!db || !['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(db).hostname))
  throw new Error('Disposable loopback TEST_DATABASE_URL required');
const read = (p) => readFileSync(p, 'utf8');
// Reset only disposable loopback test schema, preserve roles created by preceding tests.
let fixture = read('scripts/fixtures/finance-daily-close.sql')
  .replace('create schema private;', '')
  .replace(/create role (anon|authenticated|service_role);/g, '');
const source = read('supabase/migrations/20261226170100_delivery_dispatch_and_settlement.sql');
const recognized = source.slice(
  source.indexOf('create view private.recognized_order_payments_v2'),
  source.indexOf('create index orders_deferred_delivery_done_idx'),
);
const sql = [
  `drop schema if exists private cascade;drop schema if exists public cascade;create schema public;create schema private;
do $$ begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon;end if;if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated;end if;if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role;end if;end $$;`,
  fixture,
  read('scripts/fixtures/simple-reports.sql'),
  recognized,
  read('supabase/migrations/20261226210000_simple_owner_reports.sql'),
  read('scripts/fixtures/simple-reports-assertions.sql'),
].join('\n');
const result = spawnSync('psql', [db, '-X', '-v', 'ON_ERROR_STOP=1'], {
  input: sql,
  encoding: 'utf8',
});
if (result.status !== 0) throw new Error(result.stderr ?? 'psql failed');
console.log(
  'Real PostgreSQL: recognized sales, grouped orders, product discounts, incomplete cost, paid salary, normalized purchases and tenant boundaries passed.',
);
