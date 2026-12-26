import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
const url = process.env.TEST_DATABASE_URL;
if (!url || !['127.0.0.1','localhost','::1'].includes(new URL(url).hostname)) throw Error('Disposable localhost database required');
const args = [url,'-X','-qAt','-v','ON_ERROR_STOP=1'];
function query(sql) {
  const r = spawnSync('psql',[...args,'-c',sql],{encoding:'utf8'});
  if(r.status !== 0) throw Error(r.stderr || r.error);
  return r.stdout.trim();
}
const setup=spawnSync('psql',[...args,'-f','supabase/tests/inventory_order_concurrency_setup.sql'],{encoding:'utf8'});
if(setup.status!==0) throw Error(setup.stderr);
const shop='32000000-0000-4000-8000-000000000999', worker='33000000-0000-4000-8000-000000000999', day='34000000-0000-4000-8000-000000000999';
const item=query(`select id from public.inventory_items where shop_id='${shop}' and name='Race Sauce'`);
const order=i=>`36000000-0000-4000-8000-00000000000${i}`;
const reserve=(i,c)=>`select public.reserve_inventory_for_order_v1('${shop}','${order(i)}','${day}','${worker}','[{"inventoryItemId":"${item}","quantityMicros":1000000}]','${c}');`;
const transition=(name,i,c)=>`select public.${name}('${shop}','${order(i)}','${worker}','${c}');`;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function race(a,b,expected) {
  const first=spawn('psql',args,{stdio:['pipe','pipe','pipe']});
  let firstout='',err='';
  first.stdout.on('data',d=>firstout+=d);
  first.stderr.on('data',d=>err+=d);
  const firstDone=new Promise((resolve,reject)=>first.on('close',code=>code===0?resolve():reject(Error(err))));
  first.stdin.write('begin;\n'+a+"\nselect 'FIRST_READY';\n");
  try {
    for(let i=0;!firstout.includes('FIRST_READY');i++) {
      if(i>100||first.exitCode!==null) throw Error('first transaction did not acquire lock '+err);
      await sleep(20);
    }
    const second=spawn('psql',[...args,'-c',"set application_name='tux_race_second'; "+b],{stdio:['ignore','pipe','pipe']});
    let out='',e='';
    second.stdout.on('data',d=>out+=d);second.stderr.on('data',d=>e+=d);
    const secondDone=new Promise((resolve,reject)=>second.on('close',code=>code===0?resolve():reject(Error(e))));
    try {
      let observed=false;
      for(let i=0;i<100;i++){
        if(query("select count(*) from pg_stat_activity where application_name='tux_race_second' and wait_event_type='Lock'")==='1'){observed=true;break;}
        if(second.exitCode!==null) break;
        await sleep(20);
      }
      assert.equal(observed,true,'second request must overlap and await database lock');
      first.stdin.end('commit;\n');
      await Promise.all([firstDone,secondDone]);
      assert.equal(JSON.parse(firstout.split('\n')[0]).ok,true);
      assert.deepEqual(JSON.parse(out.trim()),expected);
      console.log('PASS concurrent: '+b.split('(')[0]+' '+JSON.stringify(expected));
    } finally { if(second.exitCode===null) second.kill(); }
  } finally { if(first.exitCode===null){first.stdin.end('rollback;\n');first.kill();} }
}
await race(reserve(1,'qa-race-reserve-1'),reserve(2,'qa-race-reserve-2'),{ok:false,code:'insufficient_stock',inventoryItemId:item,availableMicros:0});
assert.equal(query(`select count(*) from public.inventory_reservations where shop_id='${shop}'`),'1');
await race(transition('consume_inventory_for_order_v1',1,'qa-race-consume'),transition('consume_inventory_for_order_v1',1,'qa-race-consume'),{ok:true,idempotentReplay:true});
await race(transition('restore_order_reservation_v1',1,'qa-race-restore'),transition('restore_order_reservation_v1',1,'qa-race-restore'),{ok:true,idempotentReplay:true});
await race(transition('release_inventory_for_order_v1',1,'qa-race-release'),transition('release_inventory_for_order_v1',1,'qa-race-release'),{ok:true,idempotentReplay:true});
await race(reserve(3,'qa-race-reserve-3'),reserve(3,'qa-race-reserve-3'),{ok:true,idempotentReplay:true});
assert.deepEqual(JSON.parse(query(transition('consume_inventory_for_order_v1',1,'qa-race-consume'))),{ok:true,idempotentReplay:true});
assert.deepEqual(JSON.parse(query(transition('restore_order_reservation_v1',1,'qa-race-restore'))),{ok:true,idempotentReplay:true});
assert.deepEqual(JSON.parse(query(transition('release_inventory_for_order_v1',1,'qa-race-release'))),{ok:true,idempotentReplay:true});
assert.equal(query(`select count(*) from public.inventory_movements where order_id='${order(1)}'`),'4');
assert.equal(query(`select count(*) from public.inventory_movements where order_id='${order(3)}'`),'1');
assert.equal(query(`select available_micros from private.inventory_balance_v1('${shop}','${item}')`),'0');
console.log('PASS 5 concurrent scenarios, exact immutable ledger counts and ending stock');
