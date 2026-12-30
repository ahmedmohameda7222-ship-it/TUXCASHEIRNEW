/** Disposable integration runner. Supply a local PG17 bin directory and pg entrypoint. */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:net';

const bin = process.env.TUX_POSTGRES_BIN;
const modulePath = process.env.TUX_DELIVERY_PG_MODULE;
if (!bin || !modulePath)
  throw Error(
    'Set TUX_POSTGRES_BIN and TUX_DELIVERY_PG_MODULE to local native PostgreSQL and pg module.',
  );
const pg = (await import(pathToFileURL(modulePath).href)).default;
const pgVersion = spawnSync(join(bin, 'postgres'), ['--version'], { encoding: 'utf8' }).stdout;
if (!/PostgreSQL\) 17\./.test(pgVersion))
  throw Error('Use native PostgreSQL 17 for this audit: ' + pgVersion);
const domain = spawnSync('npm', ['run', 'build:domain'], { stdio: 'inherit' });
if (domain.status !== 0) throw Error('Domain build failed');
const lease = createServer();
await new Promise((resolve) => lease.listen(0, '127.0.0.1', resolve));
const port = lease.address().port;
await new Promise((resolve) => lease.close(resolve));
const datadir = mkdtempSync(join(tmpdir(), 'tux-delivery-native-'));
let processHandle;
let client;
try {
  const init = spawnSync(
    join(bin, 'initdb'),
    ['-D', datadir, '-A', 'trust', '-U', 'postgres', '--no-locale'],
    { stdio: 'inherit' },
  );
  if (init.status !== 0) throw Error('initdb failed');
  processHandle = spawn(
    join(bin, 'postgres'),
    ['-D', datadir, '-h', '127.0.0.1', '-p', String(port), '-k', ''],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  const url = `postgresql://postgres@127.0.0.1:${port}/postgres`;
  for (let i = 0; i < 80; i++) {
    try {
      client = new pg.Client({ connectionString: url });
      await client.connect();
      break;
    } catch {
      await client?.end().catch(() => {});
      client = undefined;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  if (!client) throw Error('Loopback PostgreSQL did not come up');
  await client.query(
    `create schema auth;create schema storage;create table storage.buckets(id text primary key,name text not null unique,public boolean not null default false);create role anon noinherit;create role authenticated noinherit;create role service_role noinherit;grant usage on schema public to anon,authenticated,service_role;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;`,
  );
  const root = 'supabase/migrations';
  const migrations = readdirSync(root)
    .filter((x) => x.endsWith('.sql'))
    .sort();
  for (const name of migrations) {
    try {
      await client.query(readFileSync(join(root, name), 'utf8'));
    } catch (e) {
      throw Error(name + ': ' + e.message);
    }
  }
  console.log('APPLIED ' + migrations.length + ' exact migrations in disposable PG');
  // The public route and POS must agree with the database geometric authority,
  // including exact top/right edges and vertices (previously ray-cast only).
  const { deliveryZoneContains, isDeliveryRoutingOpen } = await import('@tux/domain');
  const points = [
    { latitude: 30, longitude: 31 },
    { latitude: 30, longitude: 31.02 },
    { latitude: 30.02, longitude: 31.02 },
    { latitude: 30.02, longitude: 31 },
  ];
  const zone = { active: true, boundary: { kind: 'POLYGON', points } };
  const polygon = JSON.stringify({ kind: 'POLYGON', points });
  const probes = [
    ...points,
    { latitude: 30.02, longitude: 31.01 },
    { latitude: 30.01, longitude: 31.02 },
    { latitude: 30.01, longitude: 31.01 },
    { latitude: 30.0201, longitude: 31.01 },
    { latitude: 30.020000001, longitude: 31.01 },
    { latitude: 29.999999999, longitude: 31.01 },
  ];
  for (const point of probes) {
    const { rows } = await client.query(
      'select private.delivery_polygon_contains_v2($3::jsonb,$2::double precision,$1::double precision) as inside',
      [point.longitude, point.latitude, polygon],
    );
    if (rows[0].inside !== deliveryZoneContains(zone, point))
      throw Error('Delivery polygon disagreement at ' + JSON.stringify(point));
  }
  const weeklyHours = [
    {
      serviceKind: 'DELIVERY',
      dayOfWeek: 3,
      active: true,
      opensLocal: '15:00:00',
      closesLocal: '23:00:00',
    },
  ];
  const scheduleProbes = [
    { at: '2026-12-30T12:59:59.999Z', weeklyHours, specialHours: [] },
    { at: '2026-12-30T13:00:00Z', weeklyHours, specialHours: [] },
    { at: '2026-12-30T21:00:00Z', weeklyHours, specialHours: [] },
    {
      at: '2026-12-30T10:00:00Z',
      weeklyHours,
      specialHours: [
        {
          serviceKind: 'DELIVERY',
          serviceDate: '2026-12-30',
          closed: false,
          opensLocal: '12:00:00',
          closesLocal: '13:00:00',
        },
      ],
    },
    {
      at: '2026-12-30T13:00:00Z',
      weeklyHours,
      specialHours: [
        {
          serviceKind: 'DELIVERY',
          serviceDate: '2026-12-30',
          closed: true,
          opensLocal: null,
          closesLocal: null,
        },
      ],
    },
    {
      at: '2026-12-31T00:59:59Z',
      weeklyHours: [],
      specialHours: [
        {
          serviceKind: 'DELIVERY',
          serviceDate: '2026-12-30',
          closed: false,
          opensLocal: '23:00:00',
          closesLocal: '03:00:00',
        },
      ],
    },
  ];
  for (const { at, weeklyHours, specialHours } of scheduleProbes) {
    const { rows } = await client.query(
      "select private.catalog_public_service_kind_open_v1($1::jsonb,'DELIVERY',$2::timestamptz) as opened",
      [JSON.stringify({ weeklyHours, specialHours }), at],
    );
    if (rows[0].opened !== isDeliveryRoutingOpen(weeklyHours, at, specialHours))
      throw Error('Delivery schedule disagreement at ' + at);
  }
  console.log('PASS SQL/TypeScript delivery parity: 10 geometry, 6 schedule cases');

  for (const name of [
    'menu-customer-saved-addresses-postgres.sql',
    'menu-owned-delivery-quote-postgres.sql',
    'operations-online-history-and-legacy-delivery-postgres.sql',
    'operations-modern-online-delivery-postgres.sql',
    'menu-customer-directory-postgres.sql',
    'operations-previous-delivery-contact-postgres.sql',
    'menu-customer-thermal-receipt-postgres.sql',
    'menu-customer-owned-tracking-postgres.sql',
  ]) {
    await client.query(readFileSync(join('scripts', name), 'utf8'));
    console.log('PASS ' + name);
  }
  await client.query(
    readFileSync(join('supabase', 'tests', 'operations_pos_delivery_location.sql'), 'utf8'),
  );
  console.log('PASS operations_pos_delivery_location.sql');
  const browser = spawnSync(
    process.execPath,
    [
      'node_modules/@playwright/test/cli.js',
      'test',
      '--config',
      'playwright.menu-account.config.ts',
      'e2e/menu-account/delivery-checkout.e2e.ts',
      '-g',
      'Native PostgreSQL',
    ],
    { stdio: 'inherit', env: { ...process.env, TUX_DELIVERY_NATIVE_DATABASE_URL: url } },
  );
  if (browser.status !== 0) throw Error('Native Edge/browser delivery integration failed');
  console.log('PASS Native PostgreSQL + actual Edge + browser delivery integration');
} finally {
  await client?.end().catch(() => {});
  if (processHandle) {
    processHandle.kill('SIGTERM');
    await new Promise((resolve) => processHandle.once('exit', resolve));
  }
  rmSync(datadir, { recursive: true, force: true });
}
