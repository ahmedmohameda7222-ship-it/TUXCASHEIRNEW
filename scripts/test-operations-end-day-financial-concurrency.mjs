import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// Disposable native PostgreSQL only. The existing migration runner prepares
// the schema before invoking this independently connected race.
const url = process.env.TEST_DATABASE_URL;
if (!url || !['127.0.0.1', 'localhost', '::1'].includes(new URL(url).hostname))
  throw new Error('Isolated loopback TEST_DATABASE_URL required.');
const args = [url, '-X', '-v', 'ON_ERROR_STOP=1', '-At', '-f', '-'];
function run(sql) {
  const r = spawnSync('psql', args, { input: sql, encoding: 'utf8', timeout: 20_000 });
  if (r.status !== 0) throw new Error(r.stderr || r.error?.message || 'psql failed');
  return r.stdout.trim();
}
const [b, s, a, d, w, bd, ot, method, o, payment, rec, expense, event] = Array.from({
  length: 13,
}, () => randomUUID());
const stamp = '2026-12-27T15:00:00Z';
const ended = '2026-12-27T16:00:00Z';
const appName = `tux_endday_race_${randomUUID().replaceAll('-', '')}`;
run(`
begin;
insert into public.businesses(id,name) values('${b}','End Day race fixture');
insert into public.shops(id,name) values('${s}','End Day race fixture');
insert into public.business_shops(business_id,shop_id) values('${b}','${s}');
insert into auth.users(id) values('${a}');
insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),'${s}','${a}','OPERATIONS_DEVICE',true);
insert into public.devices(id,shop_id,label,auth_user_id,active) values('${d}','${s}','QA device','${a}',true);
insert into public.workers(id,shop_id,display_name,pin_hash,active) values('${w}','${s}','QA worker','fake',true);
insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no)
  values('${bd}','${s}','OPEN','${stamp}','${w}',1);
insert into public.order_types(id,shop_id,name,behavior,sort_order) values('${ot}','${s}','Take Away','TAKE_AWAY',0);
insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order)
  values('${method}','${s}','Cash','CASH',true,true,0);
insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,
  operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,
  items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,done_at)
  values('${o}','${s}','${bd}',1,'race-order','POS','DONE','${w}','QA worker','${ot}','Take Away','TAKE_AWAY',
  94000,0,94000,'${stamp}','${stamp}',1,'${stamp}');
insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,
  allocated_minor,received_minor,change_minor,created_at)
  values('${payment}','${s}','${o}',1,'${method}','Cash','CASH',94000,94000,0,'${stamp}');
insert into public.reconciliations(id,shop_id,business_day_id,created_by_worker_id,created_at)
  values('${rec}','${s}','${bd}','${w}','${stamp}');
insert into public.reconciliation_lines(shop_id,reconciliation_id,payment_method_id,payment_method_label_snapshot,
  logic_type_snapshot,expected_minor,actual_minor,difference_minor)
  values('${s}','${rec}','${method}','Cash','CASH',94000,94000,0);
commit;
`);

const writer = spawn('psql', args, {
  env: { ...process.env, PGAPPNAME: appName },
  stdio: ['pipe', 'pipe', 'pipe'],
});
let writerError = '';
writer.stderr.on('data', chunk => { writerError += chunk.toString(); });
writer.stdout.resume();
const finished = new Promise((resolve, reject) => {
  writer.on('error', reject);
  writer.on('exit', code => resolve(code));
});
// Writer has the real financial table trigger's advisory lock and an
// uncommitted expense while the independent close request arrives.
writer.stdin.end(`
begin;
insert into public.expenses(id,shop_id,business_day_id,kind,description,amount_minor,paid_from,
  created_by_worker_id,created_at,updated_at)
  values('${expense}','${s}','${bd}','MANUAL','Race cash expense',1000,'CASH','${w}','${stamp}','${stamp}');
select pg_sleep(3);
commit;
`);
let observed = false;
for (let i = 0; i < 50; i++) {
  if (
    run(`select exists(select 1 from pg_locks l join pg_stat_activity x on x.pid=l.pid
      where l.locktype='advisory' and l.granted and x.application_name='${appName}');`) === 't'
  ) {
    observed = true;
    break;
  }
  await new Promise(resolve => setTimeout(resolve, 40));
}
if (!observed) {
  writer.kill();
  throw new Error('Did not observe actual financial writer advisory lock.');
}
const envelope = {
  eventId: event, shopId: s, businessDayId: bd, aggregateType: 'BUSINESS_DAY',
  aggregateId: bd, idempotencyKey: 'race-close', eventType: 'BUSINESS_DAY_CLOSED',
  payloadVersion: 1, payload: { eventType: 'BUSINESS_DAY_CLOSED' }, createdAt: ended,
};
const plan = {
  eventId: event, shopId: s, idempotencyKey: 'race-close', eventType: 'BUSINESS_DAY_CLOSED',
  mutations: [{
    table: 'business_days', mode: 'UPDATE', conflictColumns: ['id'],
    row: {id:bd, shop_id:s, status:'CLOSED', started_at:stamp, started_by_worker_id:w,
      ended_at:ended, ended_by_worker_id:w, last_allocated_display_order_no:1},
    guard: {kind:'STATE_RANK',column:'status',incomingStatus:'CLOSED',rank:{OPEN:0,CLOSED:1}},
  }],
};
run(`do $race$ begin
  begin
    perform public.ingest_tux_operations_materialization_v1('${a}','${d}',
      '${JSON.stringify(envelope)}'::jsonb,repeat('e',64),'${JSON.stringify(plan)}'::jsonb);
    raise exception 'Expected stale financial close rejection after concurrent expense commits';
  exception when raise_exception then
    if sqlerrm<>'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:expected_amount' then raise; end if;
  end;
  if (select status from public.business_days where id='${bd}')<>'OPEN'
    or (select expected_minor from public.reconciliation_lines where reconciliation_id='${rec}')<>94000
    or exists(select 1 from public.operations_sync_event_receipts where event_id='${event}')
    or not exists(select 1 from public.expenses where id='${expense}') then
    raise exception 'Stale close committed or writer expense lost'; end if;
end $race$;`);
if ((await finished) !== 0) throw new Error(writerError || 'Concurrent expense writer failed');
console.log('PASS native concurrent writer/close: actual financial lock waited, EGP10 expense committed, stale EGP940 close rejected atomically');
