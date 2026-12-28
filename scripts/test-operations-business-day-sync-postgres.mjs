import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
const url = process.env.TEST_DATABASE_URL;
if (!url || !['127.0.0.1','localhost','::1'].includes(new URL(url).hostname)) throw new Error('Isolated loopback TEST_DATABASE_URL required.');
function sql(source, name) {
  const r = spawnSync('psql',[url,'-X','-v','ON_ERROR_STOP=1','-f','-'],{input:source,encoding:'utf8',maxBuffer:8388608});
  if (r.status !== 0) throw new Error(name + ': ' + r.stderr + r.stdout);
  return r.stdout;
}
sql([
'drop schema if exists public cascade;','drop schema if exists private cascade;',
'drop schema if exists auth cascade;','drop schema if exists storage cascade;','drop schema if exists realtime cascade;',
'create schema public; create schema private; create schema auth; create schema storage;',
'create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz);',
'create table storage.buckets(id text primary key,name text not null unique,public boolean not null default false);',
'create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text not null,name text not null);',
"do $body$ begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon noinherit; end if; if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated noinherit; end if; if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role noinherit; end if; end $body$;",
'grant usage on schema public to anon,authenticated,service_role;',
"create function auth.uid() returns uuid language sql stable as $body$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $body$;"
].join('\n'),'schema bootstrap');
const receiptCounterMigration = '20261228013000_operations_receipt_counter_authority.sql';
let receiptCounterPreflightRan = false;
sql(readFileSync(resolve('scripts/tux-admin-realtime-native-bootstrap.sql'),'utf8'),'test-only realtime boundary');
for (const name of readdirSync(resolve('supabase/migrations')).filter((x)=>/^\d+_.+\.sql$/.test(x)).sort()) {
  const source = readFileSync(resolve('supabase/migrations',name),'utf8');
  if (name === receiptCounterMigration) {
    // Exercise existing OPEN and CLOSED days before the new migration. The
    // fixture and its temporary IDs must share one psql session; rollback
    // both the test data and trial DDL before the real migration is applied.
    if (!/^begin;\s/i.test(source) || !/\bcommit;\s*$/i.test(source)) {
      throw new Error('Receipt counter migration must have an explicit transaction wrapper.');
    }
    const migrationBody = source.replace(/^begin;\s*/i,'').replace(/\s*commit;\s*$/i,'');
    console.log(sql([
      'begin;',
      readFileSync(resolve('scripts/operations-receipt-counter-backfill-postgres.sql'),'utf8'),
      migrationBody,
      readFileSync(resolve('scripts/operations-receipt-counter-edge-postgres.sql'),'utf8'),
      "select 'PASS receipt counter backfill, historical isolation, bounds and shop scope';",
      'rollback;',
    ].join('\n'),'receipt counter pre-migration/backfill acceptance'));
    receiptCounterPreflightRan = true;
  }
  sql(source,name);
}
if (!receiptCounterPreflightRan) throw new Error('Receipt counter migration or preflight missing.');
console.log(sql(readFileSync(resolve('scripts/operations-receipt-counter-postgres.sql'),'utf8'),'receipt counter full End Day acceptance'));
console.log(sql(readFileSync(resolve('scripts/operations-business-day-sync-postgres.sql'),'utf8'),'business-day RPC acceptance'));

console.log(sql(readFileSync(resolve("scripts/operations-sync-conflicts-postgres.sql"),"utf8"),"sync conflict RPC acceptance"));

console.log(sql(readFileSync(resolve("scripts/offline-conflict-owner-review-postgres.sql"),"utf8"),"offline Owner review RPC acceptance"));

console.log(sql(readFileSync(resolve("scripts/bulk-stock-capacity-postgres.sql"),"utf8"),"Bulk Stock capacity RPC acceptance"));

console.log(sql(readFileSync(resolve("scripts/operations-canonical-day-snapshot-postgres.sql"),"utf8"),"canonical OPEN day snapshot acceptance"));

console.log(sql(readFileSync(resolve("scripts/operations-end-day-financial-fence-postgres.sql"),"utf8"),"End Day financial fence acceptance"));

const concurrentFence = spawnSync(process.execPath, ['scripts/test-operations-end-day-financial-concurrency.mjs'], {
  encoding: 'utf8',
  env: process.env,
  timeout: 60_000,
});
if (concurrentFence.status !== 0)
  throw new Error('native End Day concurrency acceptance: ' + concurrentFence.stderr + concurrentFence.stdout);
console.log(concurrentFence.stdout);
console.log(sql(readFileSync(resolve('scripts/tux-revision-probe-postgres.sql'),'utf8'),'revision probe acceptance'));

console.log(sql(readFileSync(resolve("scripts/operations-canonical-day-wire-postgres.sql"),"utf8"),"canonical snapshot exact UTC wire acceptance"));

console.log(sql(readFileSync(resolve("scripts/menu-guest-tracking-postgres.sql"),"utf8"),"Menu guest tracking acceptance"));
console.log(sql(readFileSync(resolve('scripts/operations-ready-for-pickup-postgres.sql'),'utf8'),'Online pickup Ready acceptance'));
console.log(sql(readFileSync(resolve('scripts/menu-customer-accounts-postgres.sql'),'utf8'),'Menu account ownership acceptance'));
console.log(sql(readFileSync(resolve('scripts/operations-online-order-reference-postgres.sql'),'utf8'),'Online order reference acceptance'));
console.log(sql(readFileSync(resolve('scripts/menu-unreviewed-expiry-postgres.sql'),'utf8'),'Menu unreviewed expiry acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-immutable-order-snapshot-postgres.sql'),'utf8'),'immutable lifecycle snapshot conflict acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-order-line-subtotal-postgres.sql'),'utf8'),'immutable order line subtotal acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-clock-before-day-postgres.sql'),'utf8'),'backward device clock receipt acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-duplicate-payment-postgres.sql'),'utf8'),'immutable receipt part identity acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-online-payment-on-collection-postgres.sql'),'utf8'),'online payment collection acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-online-history-and-legacy-delivery-postgres.sql'),'utf8'),'online intent, rejected history and legacy delivery acceptance'));
console.log(sql(readFileSync(resolve('scripts/operations-legacy-online-intent-fence-postgres.sql'),'utf8'),'legacy Operations protocol fence acceptance'));

console.log(sql(readFileSync(resolve('scripts/tux-admin-realtime-hints-postgres.sql'),'utf8'),'private Admin Realtime lease acceptance'));

console.log(sql(readFileSync(resolve("scripts/tux-operations-realtime-hints-postgres.sql"),"utf8"),"private Operations Realtime lease acceptance"));

console.log(sql(readFileSync(resolve('scripts/operations-reconciliation-opening-configuration-postgres.sql'),'utf8'),'opening reconciliation configuration authority acceptance'));

console.log(sql(readFileSync(resolve('scripts/menu-customer-saved-addresses-postgres.sql'),'utf8'),'Owned saved address acceptance'));

console.log(sql(readFileSync(resolve('scripts/menu-owned-delivery-quote-postgres.sql'),'utf8'),'Owned polygon quote and manual zone acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-modern-online-delivery-postgres.sql'),'utf8'),'Modern owned delivery lifecycle and reconciliation acceptance'));

console.log(sql(readFileSync(resolve('scripts/menu-customer-directory-postgres.sql'),'utf8'),'Owner-scoped account directory acceptance'));

console.log(sql(readFileSync(resolve('scripts/menu-customer-thermal-receipt-postgres.sql'),'utf8'),'Owned thermal receipt acceptance'));

console.log(sql(readFileSync(resolve('scripts/menu-customer-owned-tracking-postgres.sql'),'utf8'),'Owned cross-device tracking acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-previous-delivery-contact-postgres.sql'),'utf8'),'Authenticated prior POS delivery contact acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-modifier-historical-replay-postgres.sql'),'utf8'),'Historical POS modifier authority acceptance'));
console.log(sql(readFileSync(resolve('supabase/tests/admin_catalog_direct_publish.sql'),'utf8'),'Admin catalog direct publication and Menu/Operations projection'));

console.log(sql(readFileSync(resolve('scripts/operations-multidevice-protocol-postgres.sql'),'utf8'),'inert multi-device protocol acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-multidevice-presence-postgres.sql'),'utf8'),'inert multi-device authenticated presence acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-multidevice-ready-atomic-postgres.sql'),'utf8'),'inert multi-device atomic Ready materialization acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-multidevice-ready-claim-postgres.sql'),'utf8'),'inert multi-device authenticated Ready first claim acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-multidevice-secondary-read-postgres.sql'),'utf8'),'inert multi-device private PIN/canonical secondary read acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-multidevice-done-postgres.sql'),'utf8'),'inert multi-device exact first collection acceptance'));

console.log(sql(readFileSync(resolve('scripts/operations-multidevice-expense-purchase-postgres.sql'),'utf8'),'typed expense and purchase authority acceptance'));
console.log(sql(readFileSync(resolve('scripts/operations-multidevice-delivery-postgres.sql'),'utf8'),'typed owned online delivery and rejection acceptance'));
console.log(sql(readFileSync(resolve('scripts/operations-multidevice-enrollment-recovery-postgres.sql'),'utf8'),'designated primary enrollment and prepared recovery acceptance'));
console.log(sql(readFileSync(resolve('scripts/operations-multidevice-attendance-admission-postgres.sql'),'utf8'),'attendance admission and exact empty recovery close acceptance'));

console.log(sql(readFileSync(resolve('scripts/catalog-admin-receipt-role-hardening-postgres.sql'),'utf8'),'catalog receipt role and RLS metadata invariants'));

// Opt-in only: requires installed pg client, Chromium, openssl and workspace
// dependencies. TEST_DATABASE_URL is loopback-only above and schemas were
// recreated by this disposable runner. Never run this against a shared DB.
if (process.env.TUX_NATIVE_READY_BROWSER_FIXTURE === '1') {
  if (!process.env.TUX_TEST_PG_MODULE || !process.env.TUX_TEST_CHROMIUM) {
    throw new Error('TUX_TEST_PG_MODULE and TUX_TEST_CHROMIUM required for the native Ready browser fixture.');
  }
  sql('create table private.tux_fixture_only(marker boolean primary key); insert into private.tux_fixture_only values(true);','disposable native fixture marker');
  const browserFixture = spawnSync(process.execPath, [
    'node_modules/vitest/vitest.mjs','run','apps/operations-desktop/src/main/primaryReadyBrowserNativeFixture.test.ts','apps/operations-desktop/src/main/primarySettlementBrowserNativeFixture.test.ts','--maxWorkers=1',
  ], { encoding:'utf8', env:{...process.env,TUX_TEST_POSTGRES_URL:url}, timeout:145000 });
  if(browserFixture.status!==0) throw new Error('Native Ready browser acceptance failed: '+browserFixture.stderr+browserFixture.stdout);
  console.log(browserFixture.stdout);
}
