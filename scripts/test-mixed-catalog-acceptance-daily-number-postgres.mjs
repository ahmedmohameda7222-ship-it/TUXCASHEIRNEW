import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { URL } from 'node:url';
import { setTimeout } from 'node:timers';
import { log } from 'node:console';

// Existing production RPCs/triggers, explicitly disposable local database only.
const raw = process.env.TEST_DATABASE_URL;
if (!raw) throw new Error('Dedicated local TEST_DATABASE_URL required');
const url = new URL(raw);
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
  url.pathname !== '/tux_ingredient_removal_race_qa'
)
  throw new Error('Dedicated loopback tux_ingredient_removal_race_qa database required');
const psql = process.env.PSQL_BINARY || 'psql';
const args = [raw, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const run = (sql) => execFileSync(psql, [...args, '-c', sql], { encoding: 'utf8' }).trim();
const [business, shop, employee, category, product, option, a, d, w, bd, ot, method, cashAccount] =
  Array.from({ length: 13 }, randomUUID);
const optionSql = `jsonb_build_array(jsonb_build_object('id','${option}','label','Onion','inventoryItemId',null))`;
const patch = (definitions) =>
  `jsonb_build_object('kind','product','create',false,'product',jsonb_build_object('id','${product}','shopId','${shop}','removableIngredients',${definitions}))`;
const publish = (version, definitions) =>
  `public.publish_admin_catalog_change_v1('${employee}','${shop}',${version},gen_random_uuid(),${patch(definitions)})`;
run(`
 insert into public.businesses(id,name) values('${business}','Synthetic publication race QA');
 insert into public.shops(id,name,active) values('${shop}','Synthetic publication race QA',true);
 insert into public.business_shops values('${business}','${shop}');
 insert into public.business_employees(id,business_id,display_name,role,active) values('${employee}','${business}','QA owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values('${business}','${employee}','${shop}');
 insert into auth.users(id) values('${a}');
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),'${shop}','${a}','OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values('${d}','${shop}','QA Device','${a}',true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values('${w}','${shop}','QA Worker','fake',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values('${bd}','${shop}','OPEN',greatest(clock_timestamp()-interval '10 minutes',((date_trunc('day',(clock_timestamp() at time zone 'Africa/Cairo')-interval '6 hours')+interval '6 hours') at time zone 'Africa/Cairo')),'${w}');
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values('${ot}','${shop}','Take Away','TAKE_AWAY',0);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values('${method}','${shop}','Cash','CASH',true,true,0);
 insert into public.finance_accounts(id,business_id,shop_id,account_type,name) values('${cashAccount}','${business}','${shop}','CASH','QA cash');
 insert into public.payment_method_finance_accounts(business_id,shop_id,payment_method_id,finance_account_id,active,created_at,updated_at) values('${business}','${shop}','${method}','${cashAccount}',true,now(),now());
 insert into public.menu_categories(id,shop_id,slug,name,sort_order,active) values('${category}','${shop}','qa','QA',0,true);
 insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller) values('${product}','${shop}','${category}','qa-product','Synthetic burger',10000,'TUX',true,false,false,0,false);
`);
const initial = JSON.parse(
  run(
    `select public.publish_admin_catalog_change_v1('${employee}','${shop}',0,gen_random_uuid(),jsonb_build_object('kind','reorder','collection','products','categoryId','${category}','orderedIds',jsonb_build_array('${product}')))`,
  ),
);
assert.equal(initial.ok, true);
const enabled = JSON.parse(run(`select ${publish(initial.publishVersion, optionSql)}`));
assert.equal(enabled.ok, true);
const insert = (id, definitions) => `
 insert into public.online_order_requests(id,shop_id,requested_shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor,requested_total_minor,payment_allocations) values
 ('${id}','${shop}','${shop}',gen_random_uuid(),repeat('a',64),repeat('b',64),'PICKUP','CASH','QA customer','01012345678',jsonb_build_array(jsonb_build_object('productId','${product}','quantity',1,'removedIngredients',${definitions})),10000,10000,'[{"method":"CASH","amountMinor":10000}]');
`;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function command(sql, applicationName) {
  const child = spawn(psql, [...args, '-c', sql], {
    env: { ...process.env, PGAPPNAME: applicationName },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '',
    stderr = '';
  let done = false;
  const result = new Promise((resolve, reject) => {
    child.stdout.on('data', (data) => (stdout += data));
    child.stderr.on('data', (data) => (stderr += data));
    child.on('error', reject);
    child.on('close', (code) => {
      done = true;
      resolve({ code, stdout, stderr });
    });
  });
  return {
    result,
    get done() {
      return done;
    },
    child,
  };
}
const claimRequest = randomUUID();
const configVersion = enabled.operationsConfigurationVersion;
run(insert(claimRequest, optionSql));
const claimed = JSON.parse(
  run(`select public.claim_tux_online_order_request_v3('${a}','${d}','${claimRequest}')`),
);
assert.equal(
  claimed.processingOrderId,
  JSON.parse(
    run(`select public.claim_tux_online_order_request_v3('${a}','${d}','${claimRequest}')`),
  ).processingOrderId,
);
const oid = claimed.processingOrderId;
const line = randomUUID();
const ev = randomUUID();
const orderPlacement = `do $test$
declare s uuid:='${shop}'; a uuid:='${a}'; d uuid:='${d}'; w uuid:='${w}'; bd uuid:='${bd}'; ot uuid:='${ot}'; product uuid:='${product}'; o uuid:='${oid}'; line uuid:='${line}'; req uuid:='${claimRequest}'; ev uuid:='${ev}'; tracking jsonb:=public.claim_tux_online_order_request_v3(a,d,req); stamp timestamptz:=clock_timestamp(); item_json jsonb; order_json jsonb; row_data jsonb; env jsonb; plan jsonb; intent jsonb;
begin
 intent:=jsonb_build_object('requestedTotalMinor',10000,'paymentPreference','CASH','paymentAllocations',jsonb_build_array(jsonb_build_object('method','CASH','amountMinor',10000)));
 item_json:=jsonb_build_object('id',line,'productId',product,'productName','Synthetic burger','unitPriceMinor',10000,'quantity',1,'modifiers','[]'::jsonb,'comboBeverages','[]'::jsonb,'itemNote',null,'removedIngredients',${optionSql});
 order_json:=jsonb_build_object('id',o,'shopId',s,'businessDayId',bd,'displayOrderNo',1,'idempotencyKey',req::text,'source','ONLINE','status','ACTIVE','operatorWorkerId',w,'operatorName','QA Worker','createdAt',stamp,'fulfillment',jsonb_build_object('orderTypeId',ot,'orderTypeLabel','Take Away','behavior','TAKE_AWAY','delivery',null),'items',jsonb_build_array(item_json),'orderNote',null,'itemsSubtotalMinor',10000,'discountMinor',0,'deliveryFeeMinor',0,'totalMinor',10000,'payments','[]'::jsonb,'onlinePaymentIntent',intent,'onlineCustomer',jsonb_build_object('name','QA customer','normalizedPhone','01012345678'),'onlineOrderNumber',tracking->>'onlineOrderNumber','displayOrderLabel',tracking->>'onlineOrderNumber','lifecycle',jsonb_build_object('revision',0,'doneAt',null,'cancellation',null,'returned',null));
 row_data:=jsonb_build_object('id',o,'shop_id',s,'business_day_id',bd,'display_order_no',1,'idempotency_key',req::text,'source','ONLINE','status','ACTIVE','operator_worker_id',w,'operator_name_snapshot','QA Worker','order_type_id',ot,'order_type_label_snapshot','Take Away','order_type_behavior_snapshot','TAKE_AWAY','items_subtotal_minor',10000,'discount_minor',0,'total_minor',10000,'created_at',stamp,'updated_at',stamp,'configuration_version',${configVersion},'operational_revision',0,'snapshot_json',order_json);
 env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',bd,'idempotencyKey','pending-place','eventType','ORDER_PLACED','payloadVersion',1,'aggregateType','ORDER','aggregateId',o,'createdAt',stamp,'payload',jsonb_build_object('configurationVersion',${configVersion},'order',order_json,'inventoryMovements','[]'::jsonb));
 plan:=jsonb_build_object('eventId',ev,'shopId',s,'eventType','ORDER_PLACED','idempotencyKey','pending-place','mutations',jsonb_build_array(jsonb_build_object('table','orders','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',row_data,'guard',jsonb_build_object('kind','MONOTONIC_REVISION','column','operational_revision','incomingRevision',0)),jsonb_build_object('table','order_items','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',line,'shop_id',s,'order_id',o,'product_id',product,'product_name_snapshot','Synthetic burger','unit_price_minor',10000,'quantity',1,'line_position',0,'snapshot_json',item_json))));
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'APPLIED' or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'REPLAY' then raise exception 'Pending placement failed';end if;
 if exists(select 1 from public.payments where order_id=o) or exists(select 1 from public.finance_movements where shop_id=s and source_kind='PAYMENT') then raise exception 'Premature tender ledger';end if;
end $test$;`;
async function racingPublication(version, shouldCommit) {
  const publisher = spawn(psql, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '',
    errors = '';
  publisher.stdout.on('data', (data) => (output += data));
  publisher.stderr.on('data', (data) => (errors += data));
  const finished = new Promise((resolve, reject) => {
    publisher.on('error', reject);
    publisher.on('close', (code) => resolve(code));
  });
  const request = randomUUID();
  const app = 'tux-ingredient-intake-' + randomUUID();
  let incoming;
  let acceptance;
  let parallelPlain;
  try {
    publisher.stdin.write(
      `begin; set local statement_timeout='15s'; select ${publish(version, "'[]'::jsonb")}; select 'PUBLISH_READY';\n`,
    );
    for (let i = 0; i < 100 && !output.includes('PUBLISH_READY'); i++) await delay(50);
    assert.ok(
      output.includes('PUBLISH_READY'),
      'Publisher did not reach transaction barrier: ' + errors,
    );
    assert.equal(JSON.parse(output.split('\n')[0]).ok, true);
    incoming = command(`set statement_timeout='15s'; ${insert(request, optionSql)}`, app);
    let waited = false;
    for (let i = 0; i < 100; i++) {
      if (incoming.done) break;
      if (
        run(
          `select exists(select 1 from pg_stat_activity where application_name='${app}' and wait_event_type='Lock' and wait_event='advisory')`,
        ) === 't'
      ) {
        waited = true;
        break;
      }
      await delay(50);
    }
    assert.ok(
      waited,
      'Pickup with selected ingredients did not wait for the in-flight authoritative catalog publication.',
    );
    const parallelPlainId = randomUUID();
    if (shouldCommit) {
      const acceptApp = 'tux-mixed-accept-' + randomUUID();
      acceptance = command(`set statement_timeout='15s'; ${orderPlacement}`, acceptApp);
      let held = false;
      for (let i = 0; i < 100 && !acceptance.done; i++) {
        if (
          run(
            `select exists(select 1 from pg_stat_activity x where application_name='${acceptApp}' and wait_event_type='Lock' and exists(select 1 from pg_locks l where l.pid=x.pid and l.locktype='advisory' and l.granted))`,
          ) === 't'
        ) {
          held = true;
          break;
        }
        await delay(50);
      }
      assert.ok(
        held,
        'Acceptance must hold canonical day fence while waiting on in-flight published product FK',
      );
      const parallelApp = 'tux-mixed-ordinary-' + randomUUID();
      parallelPlain = command(
        `set statement_timeout='15s'; ${insert(parallelPlainId, "'[]'::jsonb")}`,
        parallelApp,
      );
      let queued = false;
      for (let i = 0; i < 100 && !parallelPlain.done; i++) {
        if (
          run(
            `select exists(select 1 from pg_stat_activity where application_name='${parallelApp}' and wait_event_type='Lock' and wait_event='advisory')`,
          ) === 't'
        ) {
          queued = true;
          break;
        }
        await delay(50);
      }
      assert.ok(queued, 'Plain request must wait for actual acceptance day fence');
    }
    publisher.stdin.end(shouldCommit ? 'commit;\n' : 'rollback;\n');
    assert.equal(await finished, 0, 'Publisher failed: ' + errors);
    if (shouldCommit) {
      const accepted = await acceptance.result;
      assert.equal(
        accepted.code,
        0,
        'Existing historical selection acceptance failed after publish commit: ' + accepted.stderr,
      );
      const ordinary = await parallelPlain.result;
      assert.equal(ordinary.code, 0, 'Plain request failed after acceptance: ' + ordinary.stderr);
      assert.equal(
        run(`select status from public.online_order_requests where id='${claimRequest}'`),
        'ACCEPTED',
      );
      assert.equal(
        run(
          `select snapshot_json#>>'{items,0,removedIngredients,0,label}' from public.orders where id='${oid}'`,
        ),
        'Onion',
      );
      assert.equal(run(`select count(*) from public.orders where id='${oid}'`), '1');
      assert.equal(
        run(
          `select order_number from private.tux_online_order_public_tracking where request_id='${parallelPlainId}'`,
        ),
        '2',
      );
      assert.equal(
        run(
          `select order_number from private.tux_online_order_public_tracking where request_id='${claimRequest}'`,
        ),
        '1',
      );
      assert.equal(
        run(
          `select count(distinct number_scope) from private.tux_online_order_public_tracking where request_id in ('${claimRequest}','${parallelPlainId}')`,
        ),
        '1',
      );
      assert.equal(
        run(
          `select public.read_tux_online_order_receipt_v1(id,shop_id,idempotency_key,request_sha256)->>'orderNumber' from public.online_order_requests where id='${claimRequest}'`,
        ),
        'ON-1',
      );
    }
    const result = await incoming.result;
    if (shouldCommit) {
      assert.notEqual(result.code, 0, 'Removed option accepted after publication commit');
      assert.match(result.stderr, /TUX_INVALID_REMOVABLE_INGREDIENT/);
      assert.equal(
        run(`select count(*) from public.online_order_requests where id='${request}'`),
        '0',
      );
    } else {
      assert.equal(
        result.code,
        0,
        'Publication rollback must preserve valid removal: ' + result.stderr,
      );
      assert.equal(
        run(`select count(*) from public.online_order_requests where id='${request}'`),
        '1',
      );
    }
  } finally {
    if (!publisher.stdin.destroyed && !publisher.stdin.writableEnded)
      publisher.stdin.end('rollback;\n');
    await finished;
    if (incoming && !incoming.done) await incoming.result;
    if (acceptance && !acceptance.done) await acceptance.result;
    if (parallelPlain && !parallelPlain.done) await parallelPlain.result;
  }
}
await racingPublication(enabled.publishVersion, true);
const plain = randomUUID();
run(insert(plain, "'[]'::jsonb"));
assert.equal(run(`select count(*) from public.online_order_requests where id='${plain}'`), '1');
const currentVersion = Number(
  run(`select max(publish_version) from public.catalog_publish_versions where shop_id='${shop}'`),
);
const restored = JSON.parse(run(`select ${publish(currentVersion, optionSql)}`));
assert.equal(restored.ok, true);
await racingPublication(restored.publishVersion, false);
log(
  'PASS native mixed publication/acceptance/daily numbering: historical selection applied and replayed once, no premature tender, fresh ordinary ON-2, stale option rejected; rollback preserved valid removal.',
);
