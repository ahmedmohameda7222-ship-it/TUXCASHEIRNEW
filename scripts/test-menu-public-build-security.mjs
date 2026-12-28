import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Synthetic-only bundle test. Never import deployment VITE_* values into a
// fixture artifact; clean every generated directory regardless of outcome.
// A developer's local dotenv may contain real deployment settings even when
// the subprocess environment is sanitized. Refuse rather than inspect them.
for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) {
  if (existsSync(path.join('apps/menu', name)))
    throw new Error('Use a clean fixture checkout without Menu dotenv files.');
}
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('VITE_')),
);
const root = mkdtempSync(path.join(tmpdir(), 'tux-menu-public-build-qa-'));
const fakeSecret = 'sb_secret_synthetic_build_guard_fixture_only';
const jwt = (role) =>
  `${Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ role, test: true })).toString('base64url')}.fixtureSignature`;
const fakeServiceRole = jwt('service_role');
const fakeAnon = jwt('anon');
const fakePublic = 'sb_publishable_synthetic_build_guard_fixture_only';
function build(name, env) {
  const destination = path.join(root, name);
  const result = spawnSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['run', 'build', '-w', '@tux/menu', '--', '--outDir', destination, '--emptyOutDir'],
    {
      env: { ...cleanEnv, VITE_MENU_CUSTOMER_AUTH_ENABLED: 'false', ...env },
      encoding: 'utf8',
      timeout: 120000,
      maxBuffer: 8 * 1024 * 1024,
    },
  );
  if (result.error) throw result.error;
  return { destination, result };
}
function contains(directory, value) {
  return readdirSync(directory).some((entry) => {
    const p = path.join(directory, entry);
    return statSync(p).isDirectory()
      ? contains(p, value)
      : readFileSync(p).includes(Buffer.from(value));
  });
}
try {
  for (const [name, env, marker] of [
    ['secret-prefix', { VITE_SUPABASE_PUBLISHABLE_KEY: fakeSecret }, fakeSecret],
    ['service-role-jwt', { VITE_SUPABASE_PUBLISHABLE_KEY: fakeServiceRole }, fakeServiceRole],
    ['other-public-variable', { VITE_MENU_GEOAPIFY_API_KEY: fakeSecret }, fakeSecret],
  ]) {
    const { result } = build(name, env);
    assert.notEqual(
      result.status,
      0,
      'Unsafe synthetic public configuration must fail before bundling',
    );
    const output = result.stdout + result.stderr;
    assert.match(output, /Unsafe Menu public environment/);
    assert.ok(!output.includes(marker), 'Build error must not echo the unsafe input');
  }
  for (const [name, key] of [
    ['publishable', fakePublic],
    ['legacy-anon', fakeAnon],
    ['guest-no-key', ''],
  ]) {
    const { destination, result } = build(name, { VITE_SUPABASE_PUBLISHABLE_KEY: key });
    assert.equal(result.status, 0, 'Safe fixture configuration must build');
    assert.ok(
      !contains(destination, fakeSecret) && !contains(destination, fakeServiceRole),
      'No synthetic private key in safe assets',
    );
    if (key)
      assert.ok(contains(destination, key), 'Expected only the explicitly public fixture key');
  }
  console.log(
    'PASS actual Menu builds: secret prefix, service_role JWT and other VITE variable denied/redacted; publishable, legacy anon and guest builds accepted.',
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
