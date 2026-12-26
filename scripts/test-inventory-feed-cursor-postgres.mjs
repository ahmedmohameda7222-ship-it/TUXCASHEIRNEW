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
const ids=['40100000-0000-4000-8000-000000000001','40100000-0000-4000-8000-000000000002'];
const mids=['40200000-0000-4000-8000-000000000001','40200000-0000-4000-8000-000000000002'];
// Reuse the canonical setup in a freshly migrated database.
const setup=spawnSync('psql',[...args,'-f','supabase/tests/inventory_order_concurrency_setup.sql'],{encoding:'utf8'});
if(setup.status!==0) throw Error(setup.stderr);
query(`insert into public.inventory_items(id,shop_id,name,unit_label,tracking_mode,active) values('${ids[0]}','${s}','Feed race A','g','RECIPE_TRACKED',true),('${ids[1]}','${s}','Feed race B','g','RECIPE_TRACKED',true)`);
const page=(cursor,limit=251)=>JSON.parse(query(`select coalesce(jsonb_agg(x order by x.sequence),'[]') from public.read_operations_inventory_feed_page_v1('${s}',${cursor},${limit}) x`));
const add=i=>`insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,idempotency_key,created_at) values('${mids[i]}','${s}','${d}','${ids[i]}','BULK_STOCK_RECEIVED',1000000,'${w}','qa-feed-race-${i}',now());`;
let cursor=page(0).at(-1)?.sequence??0;
const a=spawn('psql',args,{stdio:['pipe','pipe','pipe']});
let out='',err='';
a.stdout.on('data',d=>out+=d);a.stderr.on('data',d=>err+=d);
const done=new Promise((resolve,reject)=>a.on('close',code=>code===0?resolve():reject(Error(err))));
try {
  a.stdin.write('begin;\n'+add(0)+"\nselect 'FIRST_READY';\n");
  for(let i=0;!out.includes('FIRST_READY');i++) {
    if(i>100||a.exitCode!==null) throw Error('first uncommitted write not ready '+err);
    await new Promise(r=>setTimeout(r,20));
  }
  query(add(1));
  let rows=page(cursor,1);assert.deepEqual(rows.map(x=>x.movement_id),[mids[1]]);
  cursor=rows[0].sequence;
  a.stdin.end('commit;\n');await done;
  rows=page(cursor,1);assert.deepEqual(rows.map(x=>x.movement_id),[mids[0]],'late commit skipped');
  assert.deepEqual(page(cursor,1),rows,'exact replay changed');
  assert.deepEqual(page(rows[0].sequence,1),[],'unexpected duplicate');
  assert.equal(query("select has_function_privilege('authenticated','public.read_operations_inventory_feed_page_v1(uuid,bigint,integer)','execute') or has_function_privilege('anon','public.read_operations_inventory_feed_page_v1(uuid,bigint,integer)','execute')"),'f');
  console.log('PASS commit-safe cursor across out-of-order independent transactions, pagination, exact replay and service-only grants');
} finally {if(a.exitCode===null){a.stdin.end('rollback;\n');a.kill();}}
