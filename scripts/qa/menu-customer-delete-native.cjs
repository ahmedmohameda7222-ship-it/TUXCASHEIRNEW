const fs = require('fs'),
  path = require('path'),
  crypto = require('crypto'),
  { spawn, spawnSync } = require('child_process'); // Run against disposable local binaries only: node scripts/qa/menu-customer-delete-native.cjs <Postgres bin dir> <GoTrue release dir> <pg module dir>
if (process.argv.length !== 5)
  throw new Error(
    'Provide local PostgreSQL bin, official GoTrue release and pg module directories',
  );
const repo = path.resolve(__dirname, '../..'),
  bin = path.resolve(process.argv[2]),
  authdir = path.resolve(process.argv[3]),
  data = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tux-delete-gotrue-db-'));
const { Client } = require(path.resolve(process.argv[4]));
const env = { ...process.env, LD_LIBRARY_PATH: path.resolve(bin, '../lib') };
const init = spawnSync(
  bin + '/initdb',
  ['-D', data, '-A', 'trust', '-U', 'postgres', '--no-locale', '--encoding=UTF8'],
  { env, encoding: 'utf8' },
);
if (init.status !== 0) throw Error(init.stderr);
const pg = spawn(bin + '/postgres', ['-D', data, '-h', '127.0.0.1', '-p', '55985', '-k', ''], {
  env,
  stdio: ['ignore', 'ignore', 'inherit'],
});
let c, server;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const jwt = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
(async () => {
  for (let i = 0; i < 100; i++) {
    try {
      c = new Client({ host: '127.0.0.1', port: 55985, user: 'postgres', database: 'postgres' });
      await c.connect();
      break;
    } catch {
      c = null;
      await delay(100);
    }
  }
  if (!c) throw Error('PG startup');
  console.log((await c.query('show server_version')).rows);
  await c.query(
    `create role anon;create role authenticated;create role service_role;create schema auth;create schema storage;create schema private;create table storage.buckets(id text primary key,name text not null unique,public boolean not null default false);create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text not null,name text not null);grant usage on schema public to anon,authenticated,service_role;`,
  );
  const cfg = {
    ...process.env,
    GOTRUE_DB_DRIVER: 'postgres',
    GOTRUE_DB_DATABASE_URL:
      'postgresql://postgres@127.0.0.1:55985/postgres?sslmode=disable&search_path=auth,public',
    GOTRUE_DB_NAMESPACE: 'auth',
    GOTRUE_DB_MIGRATIONS_PATH: authdir + '/migrations',
    API_EXTERNAL_URL: 'http://127.0.0.1:55986',
    GOTRUE_API_HOST: '127.0.0.1',
    GOTRUE_API_PORT: '55986',
    GOTRUE_SITE_URL: 'http://127.0.0.1:55986',
    GOTRUE_JWT_SECRET: crypto.randomBytes(64).toString('hex'),
    GOTRUE_JWT_EXP: '3600',
    GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated',
    GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true',
    GOTRUE_DISABLE_SIGNUP: 'false',
    GOTRUE_MAILER_AUTOCONFIRM: 'true',
    GOTRUE_LOG_LEVEL: 'error',
  };
  const m = spawnSync(authdir + '/auth', ['migrate'], { cwd: authdir, env: cfg, encoding: 'utf8' });
  if (m.status !== 0) throw Error('GoTrue migration ' + m.stderr);
  await c.query(
    `create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;`,
  );
  await c.query(fs.readFileSync(repo + '/scripts/tux-admin-realtime-native-bootstrap.sql', 'utf8'));
  const files = fs
    .readdirSync(repo + '/supabase/migrations')
    .filter((x) => /^\d+_.+\.sql$/.test(x))
    .sort();
  for (const f of files) {
    try {
      await c.query(fs.readFileSync(repo + '/supabase/migrations/' + f, 'utf8'));
    } catch (e) {
      throw Error(f + ': ' + e.message + ' ' + e.where);
    }
  }
  console.log('PASS real GoTrue Auth schema + exact app migrations', files.length);
  server = spawn(authdir + '/auth', ['serve'], {
    cwd: authdir,
    env: cfg,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch('http://127.0.0.1:55986/health')).ok) break;
    } catch {}
    await delay(100);
  }
  const req = async (p, b, t) => {
    const r = await fetch('http://127.0.0.1:55986' + p, {
      method: b ? 'POST' : 'GET',
      headers: {
        'content-type': 'application/json',
        ...(t ? { authorization: 'Bearer ' + t } : {}),
      },
      ...(b ? { body: JSON.stringify(b) } : {}),
    });
    return [r.status, await r.json()];
  };
  const email = 'fixture-delete@example.invalid',
    password = 'fixture-delete-pass';
  let [status, old] = await req('/signup', { email, password });
  if (status !== 200 || !old.access_token) throw Error('actual signup failed ' + status);
  const oldClaims = jwt(old.access_token),
    id = old.user.id;
  await c.query(
    'insert into public.menu_customer_profiles(user_id,name,contact_number) values($1,$2,$3)',
    [id, 'Synthetic Delete', '01012345678'],
  );
  await c.query(
    'insert into public.menu_customer_saved_addresses(id,auth_user_id,address,building_number,latitude,longitude) values(gen_random_uuid(),$1,$2,$3,30,31)',
    [id, 'Synthetic Street', '5'],
  );
  const proof = crypto.randomBytes(32).toString('hex');
  if (
    (
      await c.query('select public.prepare_tux_menu_customer_deletion_v1($1,$2,$3) as r', [
        id,
        oldClaims.session_id,
        proof,
      ])
    ).rows[0].r.status !== 'PREPARED'
  )
    throw Error('prepare');
  let [s2, fresh] = await req('/token?grant_type=password', { email, password });
  if (s2 !== 200) throw Error('fresh auth');
  const freshClaims = jwt(fresh.access_token);
  if (
    freshClaims.session_id === oldClaims.session_id ||
    !(freshClaims.amr || []).some((a) => a.method === 'password')
  )
    throw Error('actual fresh AMR');
  if ((await req('/user', null, fresh.access_token))[0] !== 200)
    throw Error('actual user verification');
  const completed = (
    await c.query('select public.complete_tux_menu_customer_deletion_v1($1,$2,$3,$4) as r', [
      id,
      freshClaims.session_id,
      proof,
      'password',
    ])
  ).rows[0].r;
  if (completed.status !== 'DELETED') throw Error('delete');
  const counts = (
    await c.query(
      'select (select count(*) from auth.users where id=$1) users,(select count(*) from auth.sessions where user_id=$1) sessions,(select count(*) from auth.identities where user_id=$1) identities,(select count(*) from auth.refresh_tokens where user_id=$1::text) refresh,(select count(*) from public.menu_customer_profiles where user_id=$1) profile,(select count(*) from public.menu_customer_saved_addresses where auth_user_id=$1) addresses',
      [id],
    )
  ).rows[0];
  console.log('Deletion cascade counts', counts);
  if (Object.values(counts).some((v) => Number(v) !== 0)) throw Error('cascade');
  for (const token of [old.access_token, fresh.access_token])
    if ((await req('/user', null, token))[0] === 200) throw Error('stale access succeeded');
  for (const token of [old.refresh_token, fresh.refresh_token])
    if ((await req('/token?grant_type=refresh_token', { refresh_token: token }))[0] === 200)
      throw Error('stale refresh succeeded');
  if ((await req('/token?grant_type=password', { email, password }))[0] === 200)
    throw Error('password still active');
  let [s3, newUser] = await req('/signup', { email, password });
  if (s3 !== 200 || newUser.user.id === id) throw Error('signup re-created old subject');
  console.log(
    'PASS actual GoTrue hard-delete cascades, stale access/refresh denied, same-email new identity distinct, no email sent',
  );
  await c.query(fs.readFileSync(repo + '/scripts/menu-customer-delete-postgres.sql', 'utf8'));
  console.log('PASS native SQL deletion suite');
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await c?.end();
    if (server && server.exitCode === null) {
      server.kill('SIGTERM');
      await new Promise((r) => server.once('exit', r));
    }
    if (pg.exitCode === null) {
      pg.kill('SIGTERM');
      await new Promise((r) => pg.once('exit', r));
    }
    fs.rmSync(data, { recursive: true, force: true });
  });
