import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
const url=process.env.TEST_DATABASE_URL;
if(!url||!['127.0.0.1','localhost','::1'].includes(new URL(url).hostname)) throw Error('Disposable localhost database required');
const args=[url,'-X','-qAt','-v','ON_ERROR_STOP=1'];
function query(sql) {
  const r=spawnSync('psql',[...args,'-c',sql],{encoding:'utf8'});
  if(r.status!==0) throw Error(r.stderr||r.error);
  return r.stdout.trim();
}
const s='32000000-0000-4000-8000-000000000999',w='33000000-0000-4000-8000-000000000999',d='34000000-0000-4000-8000-000000000999';
const auth='41100000-0000-4000-8000-000000000001',device='41100000-0000-4000-8000-000000000002',member='41100000-0000-4000-8000-000000000003';
const mids=['41200000-0000-4000-8000-000000000001','41200000-0000-4000-8000-000000000002'];
const order=i=>`36000000-0000-4000-8000-00000000000${i+1}`;
const setup=spawnSync('psql',[...args,'-f','supabase/tests/inventory_order_concurrency_setup.sql'],{encoding:'utf8'});
if(setup.status!==0) throw Error(setup.stderr);
query(`insert into auth.users(id) values('${auth}');insert into public.shop_memberships(id,shop_id,auth_user_id,role) values('${member}','${s}','${auth}','OPERATIONS_DEVICE');insert into public.devices(id,shop_id,label,auth_user_id) values('${device}','${s}','QA fixture','${auth}');`);
const page=(cursor,limit=500)=>JSON.parse(query(`select coalesce(jsonb_agg(x order by x.sequence),'[]') from public.read_order_lifecycle_feed_v1('${auth}','${device}','${s}',${cursor},${limit}) x`));
const add=i=>`insert into public.order_status_events(id,shop_id,business_day_id,order_id,event_type,worker_id,idempotency_key,created_at) values('${mids[i]}','${s}','${d}','${order(i)}','PLACED','${w}','qa-order-feed-race-${i}',now());`;
let cursor=page(0).at(-1)?.sequence??0;
const a=spawn('psql',args,{stdio:['pipe','pipe','pipe']});
let out='',err='';
a.stdout.on('data',d=>out+=d);a.stderr.on('data',d=>err+=d);
const done=new Promise((resolve,reject)=>a.on('close',code=>code===0?resolve():reject(Error(err))));
try {
  a.stdin.write('begin;\n'+add(0)+"\nselect 'FIRST_READY';\n");
  for(let i=0;!out.includes('FIRST_READY');i++) {
    if(i>100||a.exitCode!==null) throw Error('first uncommitted lifecycle write not ready '+err);
    await new Promise(r=>setTimeout(r,20));
  }
  query(add(1));
  let rows=page(cursor,1);assert.deepEqual(rows.map(x=>x.status_event_id),[mids[1]]);
  cursor=rows[0].sequence;
  a.stdin.end('commit;\n');await done;
  rows=page(cursor,1);assert.deepEqual(rows.map(x=>x.status_event_id),[mids[0]],'late lifecycle commit skipped');
  assert.deepEqual(page(cursor,1),rows,'exact replay changed');
  assert.deepEqual(page(rows[0].sequence,1),[],'unexpected duplicate');
  const afterRace = rows[0].sequence;
  query(`insert into public.order_status_events(id,shop_id,business_day_id,order_id,event_type,worker_id,idempotency_key,created_at,operational_revision,from_status,to_status)
    values(gen_random_uuid(),'${s}','${d}','${order(2)}','MARKED_DONE','${w}','qa-done-history',now(),1,'ACTIVE','DONE'),
    (gen_random_uuid(),'${s}','${d}','${order(2)}','DONE_UNDONE','${w}','qa-undone-history',now(),2,'DONE','ACTIVE')`);
  const donePage=page(afterRace,1);
  assert.equal(donePage[0].status,'DONE','historical event must represent its own status, not current order state');
  const undonePage=page(donePage[0].sequence,1);
  assert.equal(undonePage[0].status,'ACTIVE','undo event status');

  assert.throws(()=>query(`select * from public.read_order_lifecycle_feed_v1('${auth}',gen_random_uuid(),'${s}',0,1)`),/TUX_DEVICE_NOT_AUTHORIZED/);
  console.log('PASS commit-safe order lifecycle cursor, pagination, replay and device authorization');
} finally {if(a.exitCode===null){a.stdin.end('rollback;\n');a.kill();}}
