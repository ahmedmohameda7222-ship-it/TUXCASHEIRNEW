import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const url = process.env.TEST_DATABASE_URL;
if (!url || !['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname))
  throw new Error('Use an isolated loopback PostgreSQL instance');
const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const source = read('supabase/migrations/20261226170100_delivery_dispatch_and_settlement.sql');
const recognized = source.slice(
  source.indexOf('create view private.recognized_order_payments_v2'),
  source.indexOf('create index orders_deferred_delivery_done_idx'),
);
const sql = [
  'begin;',
  read('scripts/fixtures/finance-daily-close.sql'),
  recognized,
  read('supabase/migrations/20261226201600_finance_daily_close_read_model.sql'),
  read('scripts/fixtures/finance-daily-close-assertions.sql'),
  read('scripts/fixtures/simple-home-assertions.sql'),
  read('supabase/migrations/20261226214000_simple_home_read_model.sql'),
  read('scripts/fixtures/finance-daily-close-assertions.sql'),
  read('scripts/fixtures/simple-home-result-assertions.sql'),
  'rollback;',
].join('\n');
const result = spawnSync('psql', [url, '-X', '-v', 'ON_ERROR_STOP=1'], {
  input: sql,
  encoding: 'utf8',
});
if (result.status !== 0) {
  console.error(result.stderr);
  process.exitCode = 1;
} else console.log('Home and shared Daily Close SQL assertions passed.');
