import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const db = process.env.TEST_DATABASE_URL;
if (!db) {
  console.log('Customer spend SQL skipped without isolated TEST_DATABASE_URL');
  process.exit(0);
}
if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(new URL(db).hostname))
  throw new Error('Customer spend tests refuse non-loopback DB');
const read = (path) => readFileSync(path, 'utf8');
const source = read('supabase/migrations/20261226170100_delivery_dispatch_and_settlement.sql');
const recognizedView = source.slice(
  source.indexOf('create view private.recognized_order_payments_v2'),
  source.indexOf('create index orders_deferred_delivery_done_idx'),
);
const sql = [
  'drop schema if exists private cascade; drop schema if exists public cascade; create schema public; create schema private;',
  read('scripts/fixtures/customer-directory-spend.sql'),
  recognizedView,
  read('supabase/migrations/20261226190600_customer_directory_read_indexes.sql'),
  read('scripts/fixtures/customer-directory-spend-assertions.sql'),
].join('\n');
const result = spawnSync('psql', [db, '-X', '-v', 'ON_ERROR_STOP=1'], {
  input: sql,
  encoding: 'utf8',
});
if (result.status !== 0) throw new Error(result.stderr ?? 'psql failed');
console.log(
  'Customer lifetime spend PostgreSQL: six authoritative payment, refund, ranking and scope assertions passed.',
);
