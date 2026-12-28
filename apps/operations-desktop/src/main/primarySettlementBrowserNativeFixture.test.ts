// Opt-in only. Disposable local PostgreSQL + two actual browser contexts +
// actual HTTPS + SQLite writer. Never connect to a real Supabase project.
import { createHmac, randomUUID, pbkdf2Sync, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer, request as httpsRequest } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { chromium } from '@playwright/test';
import { build } from 'vite';
import {
  instant,
  moneyMinor,
  parseEntityId,
  createOpenBusinessDay,
  operationsSyncPayloadJson,
  type ShopId,
  type BusinessDayId,
  type DeviceId,
  type WorkerId,
  type OrderId,
  type OrderSnapshot,
  type OrderTypeId,
  type OrderItemId,
  type ProductId,
  type PaymentMethodId,
  type OutboxEventId,
  type MenuCategoryId,
} from '@tux/domain';
import { SqliteOperationsDatabase } from '@tux/persistence/sqlite';
import { OperationsOrdersBoardService, ApplicationCommandCoordinator } from '@tux/application';
import { SupabaseDeviceSessionManager } from '@tux/sync';
import {
  createPrimaryReadyBrokerHandler,
  createSecondaryReadyBrokerHandler,
  verifyReadyWorkerPin,
} from '../../../../packages/sync/src/primaryReadyBrokerHandler';
import { PrimaryReadyHttpGateway, PrimarySettlementConsumer } from './primaryReadyConsumer';
interface PgClient {
  connect(): Promise<void>;
  end(): Promise<void>;
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}
const enabled = process.env['TUX_NATIVE_READY_BROWSER_FIXTURE'] === '1';
const fixture = enabled ? it : it.skip;
fixture(
  'real HTTPS: phone Ready then first collection, exact split and durable lost ACK twice',
  async () => {
    const url = process.env['TUX_TEST_POSTGRES_URL'],
      pgModule = process.env['TUX_TEST_PG_MODULE'],
      chromiumPath = process.env['TUX_TEST_CHROMIUM'];
    if (
      !url ||
      !pgModule ||
      !chromiumPath ||
      !['127.0.0.1', 'localhost', '::1'].includes(new URL(url).hostname)
    )
      throw new Error('Explicit isolated loopback fixture configuration required.');
    const { Client } = createRequire(import.meta.url)(pgModule) as {
      Client: new (input: { connectionString: string }) => PgClient;
    };
    const pg = new Client({ connectionString: url });
    await pg.connect();
    const dir = await mkdtemp(join(tmpdir(), 'tux-ready-browser-native-'));
    const db = new SqliteOperationsDatabase(join(dir, 'writer.sqlite3'));
    await db.initialize();
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let server: ReturnType<typeof createServer> | undefined;
    try {
      browser = await chromium.launch({
        executablePath: chromiumPath,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      });
      const marker = (await pg.query("select to_regclass('private.tux_fixture_only') as marker"))
        .rows[0]?.['marker'];
      if (marker == null) throw new Error('Refusing database without disposable fixture marker.');
      const q = (sql: string, ...args: unknown[]) => pg.query(sql, args);
      const one = async (sql: string, ...args: unknown[]) =>
        (await q(sql, ...args)).rows[0]?.['value'];
      const shopId = parseEntityId<ShopId>(randomUUID()),
        businessDayId = parseEntityId<BusinessDayId>(randomUUID()),
        writerDeviceId = parseEntityId<DeviceId>(randomUUID()),
        phoneId = parseEntityId<DeviceId>(randomUUID());
      const workerId = parseEntityId<WorkerId>(randomUUID()),
        writerAuth = randomUUID(),
        phoneAuth = randomUUID(),
        businessId = randomUUID(),
        activationId = randomUUID(),
        req = randomUUID();
      const orderTypeId = parseEntityId<OrderTypeId>(randomUUID()),
        productId = parseEntityId<ProductId>(randomUUID()),
        categoryId = parseEntityId<MenuCategoryId>(randomUUID()),
        methodId = parseEntityId<PaymentMethodId>(randomUUID()),
        digitalId = parseEntityId<PaymentMethodId>(randomUUID()),
        cashAccount = randomUUID(),
        digitalAccount = randomUUID();
      const at = instant(new Date(Date.now() - 120000).toISOString()),
        pin = '6342',
        salt = '8a'.repeat(16);
      const pinHash = `pbkdf2-sha256$100000$${salt}$${pbkdf2Sync(pin, Buffer.from(salt, 'hex'), 100000, 32, 'sha256').toString('hex')}`;
      await q('insert into public.businesses(id,name) values($1,$2)', businessId, 'Isolated TUX');
      await q('insert into public.shops(id,name) values($1,$2)', shopId, 'Isolated TUX');
      await q(
        'insert into public.business_shops(business_id,shop_id) values($1,$2)',
        businessId,
        shopId,
      );
      for (const [a, d] of [
        [writerAuth, writerDeviceId],
        [phoneAuth, phoneId],
      ]) {
        await q('insert into auth.users(id) values($1)', a);
        await q(
          "insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),$1,$2,'OPERATIONS_DEVICE',true)",
          shopId,
          a,
        );
        await q(
          "insert into public.devices(id,shop_id,label,auth_user_id,active) values($1,$2,'Fixture device',$3,true)",
          d,
          shopId,
          a,
        );
      }
      await q(
        "insert into public.workers(id,shop_id,display_name,pin_hash,active) values($1,$2,'QA Worker',$3,true)",
        workerId,
        shopId,
        pinHash,
      );
      await q(
        "insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values($1,$2,'OPEN',$3,$4)",
        businessDayId,
        shopId,
        at,
        workerId,
      );
      const activated = (await one(
        'select private.tux_ops_protocol_claim_writer_v1($1,$2,$3,$4) value',
        writerAuth,
        writerDeviceId,
        businessDayId,
        activationId,
      )) as { epoch: number };
      const scope = {
        shopId,
        businessDayId,
        writerDeviceId,
        writerEpoch: Number(activated.epoch),
        activationId,
      };
      await q(
        "insert into public.order_types(id,shop_id,name,behavior,sort_order) values($1,$2,'Pickup','TAKE_AWAY',0)",
        orderTypeId,
        shopId,
      );
      await q(
        "insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values($1,$2,'Cash','CASH',true,true,0)",
        methodId,
        shopId,
      );
      await q(
        "insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values($1,$2,'InstaPay','DIGITAL',true,true,1)",
        digitalId,
        shopId,
      );
      await q(
        "insert into public.finance_accounts(id,business_id,shop_id,account_type,name) values($1,$2,$3,'CASH','QA cash'),($4,$2,$3,'WALLET','QA wallet')",
        cashAccount,
        businessId,
        shopId,
        digitalAccount,
      );
      await q(
        'insert into public.payment_method_finance_accounts(business_id,shop_id,payment_method_id,finance_account_id,active,created_at,updated_at) values($1,$2,$3,$4,true,$7,$7),($1,$2,$5,$6,true,$7,$7)',
        businessId,
        shopId,
        methodId,
        cashAccount,
        digitalId,
        digitalAccount,
        at,
      );
      const methods = [
        {
          id: methodId,
          shopId,
          displayName: 'Cash',
          logicType: 'CASH' as const,
          requiresReconciliation: true,
          active: true,
          sortOrder: 0,
        },
        {
          id: digitalId,
          shopId,
          displayName: 'InstaPay',
          logicType: 'DIGITAL' as const,
          requiresReconciliation: true,
          active: true,
          sortOrder: 1,
        },
      ];
      await q(
        'insert into public.operations_configuration_snapshots(shop_id,version,bundle_json) values($1,1,$2::jsonb)',
        shopId,
        JSON.stringify({
          snapshot: {
            products: [{ id: productId, isCombo: false }],
            modifiers: [],
            productModifierLinks: [],
            comboBeverageOptions: [],
            recipeLines: [],
            paymentMethods: methods,
          },
        }),
      );
      await q(
        "insert into public.menu_categories(id,shop_id,slug,name,sort_order,active) values($1,$2,'fixture','Fixture',0,true)",
        categoryId,
        shopId,
      );
      await q(
        "insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller) values($1,$2,$3,'fixture-burger','Burger',10000,'TUX',true,false,false,0,false)",
        productId,
        shopId,
        categoryId,
      );
      await q(
        "insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor,requested_total_minor,payment_allocations) values($1,$2,gen_random_uuid(),repeat('a',64),repeat('b',64),'PICKUP','MIXED','QA Customer','01012345678','[{}]',10000,10000,'[{\"method\":\"CASH\",\"amountMinor\":4001},{\"method\":\"INSTAPAY\",\"amountMinor\":5999}]')",
        req,
        shopId,
      );
      const claim = (await one(
        'select public.claim_tux_online_order_request_v3($1,$2,$3) value',
        writerAuth,
        writerDeviceId,
        req,
      )) as { processingOrderId: string; onlineOrderNumber: string };
      const order: OrderSnapshot = {
        id: parseEntityId<OrderId>(claim.processingOrderId),
        shopId,
        businessDayId,
        displayOrderNo: 1,
        onlineOrderNumber: claim.onlineOrderNumber,
        displayOrderLabel: claim.onlineOrderNumber,
        idempotencyKey: req,
        status: 'ACTIVE',
        source: 'ONLINE',
        operatorWorkerId: workerId,
        operatorName: 'QA Worker',
        createdAt: at,
        lifecycle: { revision: 0, doneAt: null, cancellation: null, returned: null },
        fulfillment: {
          behavior: 'TAKE_AWAY',
          orderTypeId,
          orderTypeLabel: 'Pickup',
          delivery: null,
        },
        items: [
          {
            id: parseEntityId<OrderItemId>(randomUUID()),
            productId,
            productName: 'Burger',
            unitPriceMinor: moneyMinor(10000),
            quantity: 1,
            modifiers: [],
            comboBeverages: [],
            itemNote: null,
          },
        ],
        orderNote: null,
        itemsSubtotalMinor: moneyMinor(10000),
        discountMinor: moneyMinor(0),
        deliveryFeeMinor: moneyMinor(0),
        totalMinor: moneyMinor(10000),
        payments: [],
        onlinePaymentIntent: {
          requestedTotalMinor: 10000,
          paymentPreference: 'MIXED',
          paymentAllocations: [
            { method: 'CASH', amountMinor: 4001 },
            { method: 'INSTAPAY', amountMinor: 5999 },
          ],
        },
        onlineCustomer: { name: 'QA Customer', normalizedPhone: '01012345678' },
      };
      await db.transaction(async (tx) => {
        await tx.shops.put({ id: shopId, name: 'Isolated TUX', active: true });
        await tx.devices.put({
          id: writerDeviceId,
          shopId,
          label: 'Fixture Windows',
          active: true,
        });
        await tx.workers.put({
          id: workerId,
          shopId,
          displayName: 'QA Worker',
          pinHash,
          active: true,
        });
        await tx.configuration.put({
          shopId,
          version: 1,
          updatedAt: at,
          categories: [],
          products: [],
          modifiers: [],
          productModifierLinks: [],
          comboBeverageOptions: [],
          recipeLines: [],
          orderTypes: [],
          deliveryZones: [],
          paymentMethods: methods,
        });
        await tx.businessDays.put(
          createOpenBusinessDay({
            id: businessDayId,
            shopId,
            startedAt: at,
            startedByWorkerId: workerId,
          }),
        );
      });
      await db.persistVerifiedWriterEpoch(scope);
      const placementEvent = parseEntityId<OutboxEventId>(randomUUID());
      const placed = await db.executePrimaryCommand(
        {
          ...scope,
          kind: 'PLACE_ORDER',
          source: 'LOCAL',
          requesterDeviceId: writerDeviceId,
          workerId,
          commandId: randomUUID(),
          serverInputDigest: null,
          input: { orderId: order.id },
          expectedOrderRevision: null,
          expectedConfigurationVersion: 1,
        },
        async (tx) => {
          const day = (await tx.businessDays.getById(businessDayId))!;
          await tx.businessDays.put({ ...day, lastAllocatedDisplayOrderNo: 1 });
          await tx.orders.insert(order);
          await tx.outbox.append({
            id: placementEvent,
            shopId,
            businessDayId,
            aggregateType: 'ORDER',
            aggregateId: order.id,
            aggregateRevision: 0,
            eventType: 'ORDER_PLACED',
            idempotencyKey: randomUUID(),
            payloadVersion: 1,
            payload: operationsSyncPayloadJson({
              eventType: 'ORDER_PLACED',
              version: 1,
              order,
              customerContactUpsert: null,
              inventoryMovements: [],
              configurationVersion: 1,
            }),
            createdAt: at,
            attemptCount: 0,
            nextAttemptAt: null,
            lastError: null,
            deliveredAt: null,
          });
          return { orderId: order.id };
        },
      );
      const placement = await db.readPrimaryJournalEnvelope(placementEvent);
      if (!placement || placement.payload.eventType !== 'ORDER_PLACED')
        throw Error('Missing local placement predecessor');
      // The predecessor is explicitly seeded, not exercising unimplemented V2
      // placement transport. Canonical and local receipt identities are exact.
      const snapshot = placement.payload.order;
      await q(
        'update public.business_days set last_allocated_display_order_no=1 where id=$1',
        businessDayId,
      );
      await q(
        "insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,configuration_version,operational_revision,snapshot_json) values($1,$2,$3,1,$4,'ONLINE','ACTIVE',$5,'QA Worker',$6,'Pickup','TAKE_AWAY',10000,0,10000,$7,$7,1,0,$8::jsonb)",
        order.id,
        shopId,
        businessDayId,
        req,
        workerId,
        orderTypeId,
        at,
        JSON.stringify(snapshot),
      );
      await q(
        "insert into public.order_items(id,shop_id,order_id,product_id,product_name_snapshot,unit_price_minor,quantity,line_position,snapshot_json) values($1,$2,$3,$4,'Burger',10000,1,0,$5::jsonb)",
        order.items[0]!.id,
        shopId,
        order.id,
        productId,
        JSON.stringify(snapshot.items[0]),
      );
      const paymentBefore = await one(
        'select jsonb_agg(to_jsonb(p)) value from public.payments p where order_id=$1',
        order.id,
      );
      await q(
        "insert into public.operations_sync_event_receipts(event_id,shop_id,idempotency_key,event_type,payload_version,payload_sha256,envelope_json) values($1,$2,$3,'ORDER_PLACED',1,$4,$5::jsonb)",
        placementEvent,
        shopId,
        placement.idempotencyKey,
        placed.receipts[0]!.payloadDigest,
        JSON.stringify(placement),
      );
      await one(
        'select private.tux_ops_protocol_register_receipt_v1($1,$2,$3,$4,1,$5) value',
        writerAuth,
        writerDeviceId,
        businessDayId,
        scope.writerEpoch,
        placementEvent,
      );
      await db.transaction((tx) => tx.outbox.markDelivered(placementEvent, at));

      const key = randomUUID();
      const sign = (id: string) => id + '.' + createHmac('sha256', key).update(id).digest('hex');
      const authenticate = async (token: string) => {
        const [id, mac] = token.split('.');
        if (!id || !mac || (id !== writerAuth && id !== phoneAuth)) return null;
        const expected = createHmac('sha256', key).update(id).digest();
        const actual = Buffer.from(mac, 'hex');
        return actual.length === expected.length && timingSafeEqual(actual, expected) ? id : null;
      };
      const primary = createPrimaryReadyBrokerHandler({
        claimSettlement: async (x) =>
          one(
            'select private.tux_ops_claim_settlement_v1($1,$2,$3,$4) value',
            x.authUserId,
            x.deviceId,
            x.dayId,
            x.epoch,
          ),
        materializeDone: async (x) =>
          (await one(
            'select private.tux_ops_materialize_done_v1($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb) value',
            x.authUserId,
            x.deviceId,
            x.dayId,
            x.epoch,
            JSON.stringify(x.envelope),
            x.payloadDigest,
            JSON.stringify(x.plan),
          )) as 'ACKNOWLEDGED',
        authenticate,
        claim: async (x) =>
          one(
            'select private.tux_ops_claim_ready_only_v1($1,$2,$3,$4) value',
            x.authUserId,
            x.deviceId,
            x.dayId,
            x.epoch,
          ),
        materialize: async (x) =>
          (await one(
            'select private.tux_ops_materialize_ready_v1($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb) value',
            x.authUserId,
            x.deviceId,
            x.dayId,
            x.epoch,
            JSON.stringify(x.envelope),
            x.payloadDigest,
            JSON.stringify(x.plan),
          )) as 'ACKNOWLEDGED',
      });
      const secondary = createSecondaryReadyBrokerHandler({
        submitDone: async (x) =>
          one(
            'select private.tux_ops_presence_enqueue_done_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) value',
            x.authUserId,
            x.deviceId,
            x.dayId,
            x.presenceId,
            x.proofDigest,
            x.commandId,
            x.orderId,
            x.revision,
            x.configurationVersion,
          ),
        readCollection: async (x) =>
          one(
            'select private.tux_ops_presence_read_collection_v1($1,$2,$3,$4,$5,$6) value',
            x.authUserId,
            x.deviceId,
            x.dayId,
            x.presenceId,
            x.proofDigest,
            x.orderId,
          ),
        authenticate,
        authenticatePin: async (x, entered) =>
          verifyReadyWorkerPin(
            entered,
            (await one(
              'select private.tux_ops_presence_pin_candidates_v1($1,$2,$3) value',
              x.authUserId,
              x.deviceId,
              x.dayId,
            )) as { workerId: string; pinHash: string }[],
          ),
        login: async (x) =>
          one(
            'select private.tux_ops_presence_pin_login_v1($1,$2,$3,$4,$5,$6,$7) value',
            x.authUserId,
            x.deviceId,
            x.dayId,
            x.workerId,
            x.credentialDigest,
            x.presenceId,
            x.proofDigest,
          ),
        submit: async (x) =>
          one(
            'select private.tux_ops_presence_enqueue_ready_v1($1,$2,$3,$4,$5,$6,$7,$8) value',
            x.authUserId,
            x.deviceId,
            x.dayId,
            x.presenceId,
            x.proofDigest,
            x.commandId,
            x.orderId,
            x.revision,
          ),
        status: async (x) =>
          one(
            'select private.tux_ops_presence_command_status_v1($1,$2,$3,$4,$5,$6) value',
            x.authUserId,
            x.deviceId,
            x.dayId,
            x.presenceId,
            x.proofDigest,
            x.commandId,
          ),
        read: async (x) =>
          one(
            'select private.tux_ops_presence_read_ready_v1($1,$2,$3,$4,$5,$6) value',
            x.authUserId,
            x.deviceId,
            x.dayId,
            x.presenceId,
            x.proofDigest,
            x.orderId,
          ),
        disconnect: async (x) =>
          one(
            'select private.tux_ops_presence_disconnect_v1($1,$2,$3,$4,$5) value',
            x.authUserId,
            x.deviceId,
            x.dayId,
            x.presenceId,
            x.proofDigest,
          ),
      });

      const bundle = (await build({
        configFile: false,
        logLevel: 'error',
        build: {
          write: false,
          minify: false,
          lib: {
            entry: resolve(
              'apps/operations-desktop/src/main/fixtures/primaryReadyBrowserFixture.ts',
            ),
            formats: ['es'],
            fileName: 'fixture',
          },
        },
      })) as unknown as { output: { type: string; code?: string }[] }[];
      const js = (Array.isArray(bundle) ? bundle[0] : bundle)?.output.find(
        (v) => v.type === 'chunk',
      )?.code;
      if (!js) throw Error('Fixture browser bundle missing.');
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-days',
          '1',
          '-subj',
          '/CN=localhost',
          '-addext',
          'subjectAltName=DNS:localhost,IP:127.0.0.1',
          '-keyout',
          join(dir, 'key.pem'),
          '-out',
          join(dir, 'cert.pem'),
        ],
        { stdio: 'ignore' },
      );
      const cert = await readFile(join(dir, 'cert.pem')),
        tlsKey = await readFile(join(dir, 'key.pem'));
      let origin = '',
        dropAck = true,
        claimCalls = 0,
        materializations = 0;
      server = createServer({ key: tlsKey, cert }, async (req, res) => {
        try {
          if (req.url === '/') {
            res
              .writeHead(200, { 'content-type': 'text/html' })
              .end(
                '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><h1>Isolated Ready acceptance fixture</h1><label>Worker PIN <input id="pin" type="password"></label><button id="login">Sign in</button><p id="status">Sign in first</p><button id="ready" disabled>Ready for pickup</button><button id="done" disabled>Mark Done</button><button id="refresh" disabled>Refresh</button><p id="tender"></p><p id="command"></p><p id="error" role="alert"></p><script type="module" src="/fixture.js"></script>',
              );
            return;
          }
          if (req.url === '/fixture.js') {
            res.writeHead(200, { 'content-type': 'text/javascript' }).end(js);
            return;
          }
          if (
            ![
              '/functions/v1/operations-multidevice',
              '/functions/v1/operations-multidevice-secondary',
            ].includes(req.url ?? '')
          ) {
            res.writeHead(404).end();
            return;
          }
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const body = Buffer.concat(chunks).toString('utf8');
          const headers = new Headers();
          for (const [name, value] of Object.entries(req.headers))
            if (typeof value === 'string') headers.set(name, value);
          const isPrimary = req.url === '/functions/v1/operations-multidevice';
          const parsed = JSON.parse(body);
          if (isPrimary && parsed.action === 'CLAIM_SETTLEMENT') claimCalls++;
          const reply = await (isPrimary ? primary : secondary)(
            new Request(origin + req.url, { method: 'POST', headers, body }),
          );
          if (isPrimary && ['MATERIALIZE_READY', 'MATERIALIZE_DONE'].includes(parsed.action)) {
            materializations++;
            if (reply.ok && dropAck) {
              dropAck = false;
              res.destroy();
              return;
            }
          }
          res
            .writeHead(reply.status, Object.fromEntries(reply.headers.entries()))
            .end(await reply.text());
        } catch {
          res.writeHead(500).end();
        }
      });
      await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('Fixture server address missing');
      origin = `https://127.0.0.1:${address.port}`;
      const session = (id: DeviceId, auth: string) => ({
        shopId,
        deviceId: id,
        accessToken: sign(auth),
        refreshToken: 'local-fixture',
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
      });
      const writerSession = session(writerDeviceId, writerAuth),
        phoneSession = session(phoneId, phoneAuth);
      const contextA = await browser.newContext({
          ignoreHTTPSErrors: true,
          viewport: { width: 1280, height: 800 },
        }),
        contextB = await browser.newContext({
          ignoreHTTPSErrors: true,
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
        });
      for (const [ctx, s] of [
        [contextA, writerSession],
        [contextB, phoneSession],
      ] as const)
        await ctx.addInitScript(
          (data) => {
            Object.defineProperty(window, '__TUX_READY_FIXTURE__', { value: data });
          },
          { session: s, dayId: businessDayId, orderId: order.id, collectionEnabled: true },
        );
      const laptop = await contextA.newPage(),
        phone = await contextB.newPage();
      for (const page of [laptop, phone]) {
        page.on('pageerror', (e) => console.log('fixture page error', e.message));
        await page.goto(origin);
        await page.locator('#pin').fill(pin);
        await page.getByRole('button', { name: 'Sign in' }).click();
        await page
          .waitForFunction(
            () => document.querySelector('#status')?.textContent === 'Preparing',
            undefined,
            { timeout: 8000 },
          )
          .catch(async (e) => {
            console.log(
              'fixture login state',
              await page.locator('#status').textContent(),
              await page.locator('#error').textContent(),
            );
            throw e;
          });
      }
      expect(
        Number(
          await one(
            'select count(*) value from public.worker_sessions where business_day_id=$1 and worker_id=$2 and ended_at is null',
            businessDayId,
            workerId,
          ),
        ),
      ).toBe(1);
      await phone.getByRole('button', { name: 'Ready for pickup' }).click();
      await phone.waitForFunction(
        () => document.querySelector('#command')?.textContent === 'QUEUED',
      );
      expect(await phone.locator('#status').textContent()).toBe('Preparing');

      const httpsFetch: typeof fetch = async (input, init) =>
        new Promise((resolve, reject) => {
          const target = String(input);
          const request = httpsRequest(
            target,
            {
              method: init?.method,
              headers: Object.fromEntries(new Headers(init?.headers)),
              ca: cert,
            },
            (reply) => {
              const parts: Buffer[] = [];
              reply.on('data', (x) => parts.push(Buffer.from(x)));
              reply.on('end', () =>
                resolve(
                  new Response(Buffer.concat(parts), {
                    status: reply.statusCode ?? 500,
                    headers: { 'content-type': 'application/json' },
                  }),
                ),
              );
            },
          );
          request.on('error', reject);
          request.end(String(init?.body ?? ''));
        });
      const managed = new SupabaseDeviceSessionManager({
        projectUrl: origin,
        publishableKey: 'local-fixture-key',
        store: { load: async () => writerSession, save: async () => undefined },
      });
      const gateway = new PrimaryReadyHttpGateway({
        projectUrl: origin,
        sessionManager: managed,
        fetcher: httpsFetch,
      });
      const board = new OperationsOrdersBoardService(
        db,
        {
          listActiveShops: async () => [{ id: shopId, name: 'TUX isolated', active: true }],
          listActiveWorkers: async () => [],
          getOpenWorkerSession: async () => {
            throw Error('Must use authenticated secondary actor');
          },
          close: async () => undefined,
        },
        { now: () => instant(new Date().toISOString()), createUuid: randomUUID },
        new ApplicationCommandCoordinator(),
      );
      const consumer = new PrimarySettlementConsumer({
        scope,
        gateway,
        execute: (c) =>
          c.kind === 'MARK_DONE'
            ? board.executeVerifiedPrimaryDone(c)
            : board.executeVerifiedPrimaryReady(c),
        readEnvelope: (id) => db.readPrimaryJournalEnvelope(id),
        readPending: () => db.readPendingSecondarySettlement(scope),
        markDelivered: (id) =>
          db.transaction((tx) =>
            tx.outbox.markDelivered(
              parseEntityId<OutboxEventId>(id),
              instant(new Date().toISOString()),
            ),
          ),
      });
      await expect(consumer.runOnce()).rejects.toThrow();
      expect(await db.readPendingSecondarySettlement(scope)).not.toBeNull();
      expect(claimCalls).toBe(1);
      expect(materializations).toBe(1);
      for (const page of [laptop, phone]) {
        await page.getByRole('button', { name: 'Refresh' }).click();
        await page.waitForFunction(
          () => document.querySelector('#status')?.textContent === 'Ready for pickup',
        );
      }
      await phone.waitForFunction(
        () => document.querySelector('#command')?.textContent === 'ACKNOWLEDGED',
      );
      expect(await phone.locator('#command').textContent()).toBe('ACKNOWLEDGED');
      await expect(consumer.runOnce()).resolves.toBe('ACKNOWLEDGED');
      expect(await db.readPendingSecondarySettlement(scope)).toBeNull();
      expect(claimCalls).toBe(1);
      expect(materializations).toBe(2);
      expect(
        Number(
          await one(
            "select count(*) value from public.order_status_events where order_id=$1 and event_type='READY_FOR_PICKUP'",
            order.id,
          ),
        ),
      ).toBe(1);
      expect(
        Number(
          await one(
            'select count(*) value from private.operations_multidevice_journal_receipts where shop_id=$1 and business_day_id=$2',
            shopId,
            businessDayId,
          ),
        ),
      ).toBe(2);
      expect(
        await one(
          'select jsonb_agg(to_jsonb(p)) value from public.payments p where order_id=$1',
          order.id,
        ),
      ).toEqual(paymentBefore);
      expect(
        await one('select private.read_tux_online_order_public_status_v1($1) value', req),
      ).toMatchObject({ status: 'READY_FOR_PICKUP' });
      expect(await phone.locator('#tender').textContent()).toBe('CASH 40.01 / INSTAPAY 59.99');
      dropAck = true;
      await phone.getByRole('button', { name: 'Mark Done' }).click();
      await phone.waitForFunction(
        () => document.querySelector('#command')?.textContent === 'QUEUED',
      );
      expect(await phone.locator('#status').textContent()).toBe('Ready for pickup');
      await expect(consumer.runOnce()).rejects.toThrow();
      expect(await db.readPendingSecondarySettlement(scope)).toMatchObject({ kind: 'MARK_DONE' });
      expect(claimCalls).toBe(2);
      expect(materializations).toBe(3);
      for (const page of [laptop, phone]) {
        await page.getByRole('button', { name: 'Refresh' }).click();
        await page.waitForFunction(
          () => document.querySelector('#status')?.textContent === 'Collected',
        );
      }
      await phone.waitForFunction(
        () => document.querySelector('#command')?.textContent === 'ACKNOWLEDGED',
      );
      await expect(consumer.runOnce()).resolves.toBe('ACKNOWLEDGED');
      expect(await db.readPendingSecondarySettlement(scope)).toBeNull();
      expect(claimCalls).toBe(2);
      expect(materializations).toBe(4);
      expect(
        Number(
          await one(
            "select count(*) value from public.order_status_events where order_id=$1 and event_type='MARKED_DONE'",
            order.id,
          ),
        ),
      ).toBe(1);
      expect(
        Number(
          await one(
            'select sum(allocated_minor) value from public.payments where order_id=$1',
            order.id,
          ),
        ),
      ).toBe(10000);
      expect(
        Number(
          await one(
            "select sum(amount_minor) value from public.finance_movements where shop_id=$1 and finance_account_id=$2 and source_kind='PAYMENT'",
            shopId,
            cashAccount,
          ),
        ),
      ).toBe(4001);
      expect(
        Number(
          await one(
            "select sum(amount_minor) value from public.finance_movements where shop_id=$1 and finance_account_id=$2 and source_kind='PAYMENT'",
            shopId,
            digitalAccount,
          ),
        ),
      ).toBe(5999);
      expect(
        Number(
          await one(
            'select count(*) value from private.operations_multidevice_journal_receipts where shop_id=$1 and business_day_id=$2',
            shopId,
            businessDayId,
          ),
        ),
      ).toBe(3);
      expect(
        await one('select private.read_tux_online_order_public_status_v1($1) value', req),
      ).toMatchObject({ status: 'COLLECTED' });
      await contextB.setOffline(true);
      await phone.getByRole('button', { name: 'Refresh' }).click();
      await phone.waitForFunction(() =>
        document.querySelector('#error')?.textContent?.includes('No independent local write.'),
      );
      expect(await phone.locator('#status').textContent()).toBe('Collected');
      const evidence = process.env['TUX_READY_BROWSER_EVIDENCE'];
      if (evidence) {
        await laptop.screenshot({ path: join(evidence, 'laptop-collected.png') });
        await phone.screenshot({ path: join(evidence, 'phone-offline-collected.png') });
      }
      await contextA.close();
      await contextB.close();
    } finally {
      await browser?.close();
      await db.close();
      await pg.end();
      await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
      await rm(dir, { recursive: true, force: true });
    }
  },
  120000,
);
