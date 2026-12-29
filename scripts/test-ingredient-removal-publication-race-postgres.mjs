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
const [business, shop, employee, category, product, option] = Array.from({ length: 6 }, randomUUID);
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
    publisher.stdin.end(shouldCommit ? 'commit;\n' : 'rollback;\n');
    assert.equal(await finished, 0, 'Publisher failed: ' + errors);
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
  'PASS native pickup removal publication commit/rollback fencing; fresh plain pickup and valid old selection preserved.',
);
