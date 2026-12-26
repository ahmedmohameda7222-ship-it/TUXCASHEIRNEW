import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const dbUrl = process.env.TEST_DATABASE_URL;
if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) {
  throw new Error('Restaurant control assertions require isolated loopback PostgreSQL.');
}
const fixture = readFileSync(
  new URL('./fixtures/restaurant-control-publication.sql', import.meta.url),
  'utf8',
);
// Actual migrations and staff backfill fixture must already be applied by the
// isolated integration runner. All test-specific settings writes roll back.
const result = spawnSync('psql', [dbUrl, '-X', '-v', 'ON_ERROR_STOP=1'], {
  encoding: 'utf8',
  input: ['begin;', fixture, 'rollback;'].join('\n'),
});
if (result.status !== 0) {
  console.error(result.stderr);
  process.exitCode = 1;
} else console.log('Restaurant control publication assertions passed.');
