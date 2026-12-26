import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL must point to a dedicated migrated local QA database.');
if (!['127.0.0.1', 'localhost', '::1'].includes(new URL(url).hostname)) {
  throw new Error('Direct catalog mutation fixture refuses non-loopback PostgreSQL.');
}
const fixture = readFileSync(new URL('../supabase/tests/admin_catalog_direct_publish.sql', import.meta.url), 'utf8');
const result = spawnSync('psql', [url, '-X', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
  input: fixture,
  encoding: 'utf8',
});
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.status !== 0) throw new Error('Direct catalog publication fixture failed', { cause: result.error });
