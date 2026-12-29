import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// Only disposable loopback native PostgreSQL. All rows are synthetic.
const url = process.env.TEST_DATABASE_URL;
if (!url || !['127.0.0.1', 'localhost', '::1'].includes(new URL(url).hostname))
  throw new Error('Isolated loopback TEST_DATABASE_URL required.');
const args = [url, '-X', '-v', 'ON_ERROR_STOP=1', '-At', '-f', '-'];
function run(sql) {
  const r = spawnSync('psql', args, { input: sql, encoding: 'utf8', timeout: 20_000 });
  if (r.status !== 0) throw new Error(r.stderr || r.error?.message || 'psql failed');
  return r.stdout.trim();
}
const [b, s, a, d, w, day, first, firstKey, ev] = Array.from({ length: 9 }, randomUUID);
const start = run(
  "select greatest(clock_timestamp()-interval '10 minutes',((date_trunc('day',(clock_timestamp() at time zone 'Africa/Cairo')-interval '6 hours')+interval '6 hours') at time zone 'Africa/Cairo'));",
);
const add = (
  id,
  key,
) => `insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor)
values('${id}','${s}','${key}',repeat('a',64),repeat('b',64),'PICKUP','CASH','QA fixture','[{}]',100);
select public.read_tux_online_order_receipt_v1('${id}','${s}','${key}',repeat('a',64))->>'orderNumber';`;
run(`
insert into public.businesses(id,name) values('${b}','Online counter concurrency');
insert into public.shops(id,name) values('${s}','Online counter concurrency');
insert into public.business_shops(business_id,shop_id) values('${b}','${s}');
insert into auth.users(id) values('${a}');
insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),'${s}','${a}','OPERATIONS_DEVICE',true);
insert into public.devices(id,shop_id,label,auth_user_id,active) values('${d}','${s}','QA device','${a}',true);
insert into public.workers(id,shop_id,display_name,pin_hash,active) values('${w}','${s}','QA worker','fake',true);
insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values('${day}','${s}','OPEN','${start}','${w}');
`);
assert.equal(run(add(first, firstKey)).split('\n').at(-1), 'ON-1');

function independently(sql, appName) {
  const child = spawn('psql', args, {
    env: { ...process.env, PGAPPNAME: appName },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '',
    stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve(stdout.trim()) : reject(new Error(stderr || `psql exited ${code}`)),
    );
  });
  child.stdin.end(sql);
  return done;
}
const closingApp = 'tux-online-counter-close-' + randomUUID();
const close = independently(
  `
begin;
select public.ingest_tux_operations_materialization_v1(
 '${a}','${d}',jsonb_build_object('eventId','${ev}','shopId','${s}','businessDayId','${day}','aggregateType','BUSINESS_DAY','aggregateId','${day}','idempotencyKey','online-race-close','eventType','BUSINESS_DAY_CLOSED','payloadVersion',1,'payload',jsonb_build_object('eventType','BUSINESS_DAY_CLOSED'),'createdAt',now()),repeat('c',64),
 jsonb_build_object('eventId','${ev}','shopId','${s}','idempotencyKey','online-race-close','eventType','BUSINESS_DAY_CLOSED','mutations',jsonb_build_array(jsonb_build_object('table','business_days','mode','UPDATE','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id','${day}','shop_id','${s}','status','CLOSED','started_at','${start}'::timestamptz,'started_by_worker_id','${w}','ended_at',now(),'ended_by_worker_id','${w}','last_allocated_display_order_no',0),'guard',jsonb_build_object('kind','STATE_RANK','column','status','incomingStatus','CLOSED','rank',jsonb_build_object('OPEN',0,'CLOSED',1))))));
select pg_sleep(2);
commit;
`,
  closingApp,
);
let observed = false;
for (let i = 0; i < 50; i++) {
  if (
    run(
      `select exists(select 1 from pg_locks l join pg_stat_activity x on x.pid=l.pid where l.locktype='advisory' and l.granted and x.application_name='${closingApp}');`,
    ) === 't'
  ) {
    observed = true;
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 30));
}
assert.equal(observed, true, 'did not observe genuine close lock');
const after = Array.from({ length: 3 }, () => [randomUUID(), randomUUID()]);
const results = await Promise.all(
  after.map(([id, key]) => independently(add(id, key), 'tux-online-counter-request-' + id)),
);
assert.match(await close, /APPLIED/);
assert.deepEqual(results.map((output) => output.split('\n').at(-1)).sort(), [
  'ON-1',
  'ON-2',
  'ON-3',
]);
assert.equal(
  run(
    `select count(distinct number_scope) from private.tux_online_order_public_tracking where shop_id='${s}';`,
  ),
  '2',
);
assert.equal(
  run(
    `select public.read_tux_online_order_receipt_v1('${first}','${s}','${firstKey}',repeat('a',64))->>'orderNumber';`,
  ),
  'ON-1',
);
console.log(
  'PASS actual overlapping End Day and online allocations serialize; no duplicate within new generation, old retry stable',
);
