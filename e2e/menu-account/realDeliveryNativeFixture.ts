import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  resolveDeliveryRouting,
  type DeliveryRoutingZone,
} from '../../packages/domain/src/deliveryRouting';
import {
  handleOrderIntakeRequest,
  type OnlineOrderIntakeStore,
  type OnlineOrderPendingInsert,
  type OnlineOrderStoredRequest,
  type OnlineOrderPublishedCheckoutAuthority,
} from '../../supabase/functions/order-intake/order-intake';
type QueryResult<T> = { rows: T[] };
interface PgClient {
  connect(): Promise<void>;
  end(): Promise<void>;
  query<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<T>>;
}
interface AddressRow {
  id: string;
  auth_user_id: string;
  address: string;
  building_number: string;
  apartment_number: string | null;
  landmark: string | null;
  latitude: number;
  longitude: number;
  revision: number;
}
interface ZoneRow {
  id: string;
  name: string;
  fee_minor: string;
  minimum_order_minor: string;
  priority: number;
  active: boolean;
  boundary_json: DeliveryRoutingZone['boundary'];
  sort_order: number;
  admin_version: string;
}
export async function nativeDeliveryFixture(input: {
  shop: string;
  userId: string;
  token: string;
  addressId: string;
  productId: string;
  productName: string;
}) {
  const databaseUrl = process.env.TUX_DELIVERY_NATIVE_DATABASE_URL;
  const pgModule = process.env.TUX_DELIVERY_PG_MODULE;
  if (
    !databaseUrl ||
    !pgModule ||
    !['localhost', '127.0.0.1', '::1'].includes(new URL(databaseUrl).hostname)
  )
    throw new Error('Disposable loopback PG and pg module required');
  const pg = (await import(pathToFileURL(pgModule).href)) as {
    default: { Client: new (opts: { connectionString: string }) => PgClient };
  };
  const client = new pg.default.Client({ connectionString: databaseUrl });
  await client.connect();
  const q = <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
    client.query<T>(sql, params);
  const business = randomUUID(),
    owner = randomUUID(),
    zoneId = randomUUID(),
    manualZone = randomUUID(),
    category = randomUUID(),
    cash = randomUUID(),
    insta = randomUUID(),
    pickup = randomUUID(),
    delivery = randomUUID();
  const worker = randomUUID(),
    device = randomUUID(),
    deviceUser = randomUUID(),
    day = randomUUID(),
    workerSession = randomUUID(),
    cashAccount = randomUUID(),
    instaAccount = randomUUID();
  const stamp = new Date(Date.now() - 10 * 60_000).toISOString();
  const polygon = {
    kind: 'POLYGON',
    points: [
      { latitude: 29.95, longitude: 31.23 },
      { latitude: 29.99, longitude: 31.23 },
      { latitude: 29.99, longitude: 31.27 },
      { latitude: 29.95, longitude: 31.27 },
    ],
  };
  await q('begin');
  try {
    // The global customer directory deliberately fails closed unless there is
    // exactly one active restaurant. The loopback fixture transaction is
    // rolled back, including temporary suspension of pre-seeded QA shops.
    await q('update public.shops set active=false where active');
    await q("insert into public.businesses(id,name) values($1,'Native QA')", [business]);
    await q("insert into public.shops(id,name) values($1,'Native QA')", [input.shop]);
    await q('insert into public.business_shops(business_id,shop_id) values($1,$2)', [
      business,
      input.shop,
    ]);
    await q(
      "insert into public.business_employees(id,business_id,display_name,role,active) values($1,$2,'QA Owner','OWNER',true)",
      [owner, business],
    );
    await q(
      'insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values($1,$2,$3)',
      [business, owner, input.shop],
    );
    await q(
      "insert into auth.users(id,email,email_confirmed_at) values($1,'delivery@example.invalid',now()),($2,null,null)",
      [input.userId, deviceUser],
    );
    await q(
      "insert into public.menu_customer_profiles(user_id,name,contact_number) values($1,'Delivery customer','01012345678')",
      [input.userId],
    );
    await q(
      "insert into public.menu_customer_saved_addresses(id,auth_user_id,address,building_number,apartment_number,landmark,latitude,longitude) values($1,$2,'Native First Street','12','3','Near the bakery',29.97,31.25)",
      [input.addressId, input.userId],
    );
    await q(
      "insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),$1,$2,'OPERATIONS_DEVICE',true)",
      [input.shop, deviceUser],
    );
    await q(
      "insert into public.devices(id,shop_id,label,auth_user_id,active) values($1,$2,'Native QA Device',$3,true)",
      [device, input.shop, deviceUser],
    );
    await q(
      "insert into public.workers(id,shop_id,display_name,pin_hash,active) values($1,$2,'QA Worker','fixture-only',true)",
      [worker, input.shop],
    );
    await q(
      "insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values($1,$2,'OPEN',$3,$4,0)",
      [day, input.shop, stamp, worker],
    );
    await q(
      'insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,device_id,started_at) values($1,$2,$3,$4,$5,$6)',
      [workerSession, input.shop, day, worker, device, stamp],
    );
    await q(
      "insert into public.order_types(id,shop_id,name,behavior,sort_order) values($1,$3,'Pickup','TAKE_AWAY',0),($2,$3,'Delivery','DELIVERY',1)",
      [pickup, delivery, input.shop],
    );
    await q(
      "insert into public.delivery_zones(id,shop_id,name,fee_minor,active,sort_order,boundary_json,admin_version) values($1,$3,'Native Zone',2500,true,0,$4,1),($2,$3,'Manual Zone',1000,true,1,null,1)",
      [zoneId, manualZone, input.shop, JSON.stringify(polygon)],
    );
    await q(
      "insert into public.menu_categories(id,shop_id,slug,name,sort_order,active) values($1,$2,'native-qa','Native QA',0,true)",
      [category, input.shop],
    );
    await q(
      "insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller) values($1,$2,$3,'native-burger',$4,18000,'TUX',true,false,false,0,false)",
      [input.productId, input.shop, category, input.productName],
    );
    await q(
      "insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values($1,$3,'Cash','CASH',true,true,0),($2,$3,'InstaPay','DIGITAL',true,true,1)",
      [cash, insta, input.shop],
    );
    await q(
      "insert into public.finance_accounts(id,business_id,shop_id,account_type,name) values($1,$3,$4,'CASH','QA cash'),($2,$3,$4,'WALLET','QA wallet')",
      [cashAccount, instaAccount, business, input.shop],
    );
    await q(
      'insert into public.payment_method_finance_accounts(business_id,shop_id,payment_method_id,finance_account_id,active,created_at,updated_at) values($1,$2,$3,$4,true,$7,$7),($1,$2,$5,$6,true,$7,$7)',
      [
        business,
        input.shop,
        cash,
        cashAccount,
        insta,
        instaAccount,
        new Date(Date.parse(stamp) - 60_000).toISOString(),
      ],
    );
    await q(
      'insert into public.operations_configuration_snapshots(shop_id,version,bundle_json) values($1,1,$2)',
      [
        input.shop,
        JSON.stringify({
          snapshot: {
            shopId: input.shop,
            version: 1,
            updatedAt: stamp,
            products: [{ id: input.productId, isCombo: false }],
            modifiers: [],
            productModifierLinks: [],
            comboBeverageOptions: [],
            recipeLines: [],
            deliveryZones: [],
          },
        }),
      ],
    );
    const release = await q<{ result: { ok: boolean } }>(
      'select public.set_admin_public_delivery_release_v1($1,$2,0,true) as result',
      [owner, input.shop],
    );
    if (!release.rows[0]?.result.ok) throw Error('Could not enable native fixture release');
  } catch (error) {
    await q('rollback');
    await client.end();
    throw error;
  }
  const addresses = async () =>
    (
      await q<AddressRow>(
        'select id,auth_user_id,address,building_number,apartment_number,landmark,latitude,longitude,revision::int from public.menu_customer_saved_addresses where auth_user_id=$1 order by created_at,id',
        [input.userId],
      )
    ).rows;
  const asCustomer = async <T>(sql: string, args: readonly unknown[] = []) => {
    await q("select set_config('request.jwt.claim.sub',$1,true)", [input.userId]);
    return (await q<{ result: T }>(sql, args)).rows[0]?.result;
  };
  const saveAddress = async (body: Record<string, unknown>) =>
    asCustomer<AddressRow>(
      'select to_jsonb(public.save_tux_menu_customer_address_v1($1,$2,$3,$4,$5,$6,$7,$8)) result',
      [
        body.p_id,
        body.p_expected_revision,
        body.p_address,
        body.p_building_number,
        body.p_apartment_number,
        body.p_landmark,
        body.p_latitude,
        body.p_longitude,
      ],
    );
  const changeZone = async (fee: number, active = true) => {
    const row = (
      await q<{ admin_version: string }>(
        'select admin_version from public.delivery_zones where id=$1',
        [zoneId],
      )
    ).rows[0]!;
    const result = (
      await q<{ result: { ok: boolean; code?: string } }>(
        'select public.manage_admin_delivery_zone_v3($1,$2,$3,$4,$5,$6,$7,false,$8) result',
        [
          owner,
          input.shop,
          zoneId,
          row.admin_version,
          'Native Zone',
          fee,
          active,
          JSON.stringify(polygon),
        ],
      )
    ).rows[0]?.result;
    if (!result?.ok) throw new Error('Native zone edit failed ' + result?.code);
  };
  let beforeInsert: (() => Promise<void>) | null = null;
  const store: OnlineOrderIntakeStore = {
    async authenticateCustomer(token) {
      if (token !== input.token) return { status: 401 };
      const verified = await q(
        'select 1 from auth.users u join public.menu_customer_profiles p on p.user_id=u.id where u.id=$1 and u.email_confirmed_at is not null',
        [input.userId],
      );
      return verified.rows.length ? { userId: input.userId } : { status: 403 };
    },
    async loadOwnedDeliveryAddress(userId, addressId) {
      const row = (
        await q<AddressRow>(
          'select * from public.menu_customer_saved_addresses where auth_user_id=$1 and id=$2',
          [userId, addressId],
        )
      ).rows[0];
      if (!row || row.latitude == null || row.longitude == null) return null;
      return {
        revision: Number(row.revision),
        apartmentNumber: row.apartment_number,
        address: [
          row.address,
          'Building ' + row.building_number,
          row.apartment_number && 'Apartment ' + row.apartment_number,
          row.landmark,
        ]
          .filter(Boolean)
          .join(', '),
        latitude: Number(row.latitude),
        longitude: Number(row.longitude),
      };
    },
    async loadCatalog(shopId) {
      if (shopId !== input.shop) return null;
      const products = (
        await q<{
          id: string;
          name: string;
          price_minor: string;
          active: boolean;
          sold_out: boolean;
          is_combo: boolean;
          category_id: string;
        }>(
          'select id,name,price_minor,active,sold_out,is_combo,category_id from public.products where shop_id=$1',
          [shopId],
        )
      ).rows;
      return {
        shop: { id: shopId, active: true },
        categories: [{ id: category, shopId, active: true }],
        products: products.map((p) => ({
          id: p.id,
          shopId,
          categoryId: p.category_id,
          name: p.name,
          priceMinor: Number(p.price_minor),
          active: p.active,
          soldOut: p.sold_out,
          isCombo: p.is_combo,
        })),
        modifiers: [],
        productModifierLinks: [],
        comboBeverageOptions: [],
      };
    },
    async readPublicDeliveryRelease(shopId) {
      return (
        (
          await q<{ enabled: boolean }>(
            'select public.read_tux_public_delivery_release_v1($1) as enabled',
            [shopId],
          )
        ).rows[0]?.enabled === true
      );
    },
    async loadPublishedCheckoutAuthority(
      shopId,
    ): Promise<OnlineOrderPublishedCheckoutAuthority | null> {
      if (shopId !== input.shop) return null;
      const v = (
        await q<{ version: string }>(
          'select max(version) version from public.operations_configuration_snapshots where shop_id=$1',
          [shopId],
        )
      ).rows[0]!;
      return {
        shopId,
        configurationVersion: Number(v.version),
        settingsVersion: null,
        lifecycleState: 'ACTIVE',
        temporaryClosed: false,
        onlineOrdersPaused: false,
        minimumOrderMinor: 0,
        orderTypes: [
          { behavior: 'TAKE_AWAY', active: true },
          { behavior: 'DELIVERY', active: true },
        ],
        paymentMethods: [
          {
            id: cash,
            displayName: 'Cash',
            logicType: 'CASH',
            active: true,
            channel: 'BOTH',
            integrationReference: null,
          },
          {
            id: insta,
            displayName: 'InstaPay',
            logicType: 'DIGITAL',
            active: true,
            channel: 'BOTH',
            integrationReference: 'INSTAPAY',
          },
        ],
      };
    },
    async resolveDeliveryRoute(req) {
      const rows = (
        await q<ZoneRow>(
          'select id,name,fee_minor,minimum_order_minor,priority,active,boundary_json,sort_order,admin_version from public.delivery_zones where shop_id=$1 and deleted_at is null',
          [input.shop],
        )
      ).rows;
      const zones = rows.map((z) => ({
        id: z.id,
        name: z.name,
        feeMinor: Number(z.fee_minor),
        minimumOrderMinor: Number(z.minimum_order_minor),
        priority: z.priority,
        active: z.active,
        boundary: z.boundary_json,
        fallbackShopId: null,
        fallbackEnabled: false,
        sortOrder: z.sort_order,
      }));
      const result = resolveDeliveryRouting(
        {
          requestedShopAvailable: true,
          // Fixture's published settings contain no service-hour rows.
          // Preserve the same unrestricted legacy policy as the real authority;
          // equal start/end timestamps are a closed window, not 24-hour service.
          requestedShopHours: (req.publishedAuthority.weeklyHours ?? []).filter(
            (row) => row.serviceKind === 'DELIVERY',
          ),
          requestedShopSpecialHours: (req.publishedAuthority.specialHours ?? []).filter(
            (row) => row.serviceKind === 'DELIVERY',
          ),
          zones,
          fallbackShops: {},
        },
        req,
      );
      return result.ok
        ? {
            ...result,
            zoneVersion: Number(rows.find((z) => z.id === result.zoneId)?.admin_version),
          }
        : result;
    },
    async findByIdempotency(shopId, key) {
      const row = (
        await q<{
          id: string;
          shop_id: string;
          idempotency_key: string;
          request_sha256: string;
          customer_auth_user_id: string | null;
          status: OnlineOrderStoredRequest['status'];
        }>(
          'select id,shop_id,idempotency_key,request_sha256,customer_auth_user_id,status from public.online_order_requests where requested_shop_id=$1 and idempotency_key=$2',
          [shopId, key],
        )
      ).rows[0];
      return row
        ? {
            id: row.id,
            shopId: row.shop_id,
            idempotencyKey: row.idempotency_key,
            requestSha256: row.request_sha256,
            customerAuthUserId: row.customer_auth_user_id,
            status: row.status,
          }
        : null;
    },
    async insertPending(record: OnlineOrderPendingInsert) {
      const hook = beforeInsert;
      beforeInsert = null;
      if (hook) await hook();
      await q('savepoint edge_insert');
      try {
        const columns = [
          'id',
          'requested_shop_id',
          'shop_id',
          'idempotency_key',
          'request_sha256',
          'customer_auth_user_id',
          'source_fingerprint',
          'catalog_revision',
          'status',
          'fulfillment_preference',
          'payment_preference',
          'requested_total_minor',
          'payment_allocations',
          'customer_name',
          'normalized_phone',
          'delivery_address',
          'delivery_latitude',
          'delivery_longitude',
          'delivery_zone_id',
          'delivery_zone_name',
          'delivery_fee_minor',
          'delivery_minimum_order_minor',
          'delivery_fallback_used',
          'delivery_routing_snapshot',
          'trusted_items',
          'items_subtotal_minor',
          'order_note',
          'promotion_id',
          'loyalty_points_to_redeem',
          'accepted_order_id',
        ];
        const val = [
          record.id,
          record.requestedShopId,
          record.shopId,
          record.idempotencyKey,
          record.requestSha256,
          record.customerAuthUserId ?? null,
          record.sourceFingerprint,
          record.catalogRevision,
          record.status,
          record.fulfillmentPreference,
          record.paymentPreference,
          record.requestedTotalMinor ?? null,
          record.paymentAllocations ? JSON.stringify(record.paymentAllocations) : null,
          record.customerName,
          record.normalizedPhone,
          record.deliveryAddress,
          record.deliveryLatitude,
          record.deliveryLongitude,
          record.deliveryZoneId,
          record.deliveryZoneName,
          record.deliveryFeeMinor,
          record.deliveryMinimumOrderMinor,
          record.deliveryFallbackUsed,
          record.deliveryRoutingSnapshot ? JSON.stringify(record.deliveryRoutingSnapshot) : null,
          JSON.stringify(record.trustedItems),
          record.itemsSubtotalMinor,
          record.orderNote,
          record.promotionId,
          record.loyaltyPointsToRedeem,
          record.acceptedOrderId,
        ];
        await q(
          `insert into public.online_order_requests(${columns.join(',')}) values(${columns.map((_, i) => '$' + (i + 1)).join(',')})`,
          val,
        );
        await q('release savepoint edge_insert');
      } catch (e) {
        await q('rollback to savepoint edge_insert');
        await q('release savepoint edge_insert');
        throw e;
      }
    },
    async readTrackingReceipt(i) {
      return (
        await q<{ result: unknown }>(
          'select public.read_tux_online_order_receipt_v2($1,$2,$3,$4,$5) result',
          [i.requestId, i.requestedShopId, i.idempotencyKey, i.requestSha256, i.customerAuthUserId],
        )
      ).rows[0]?.result;
    },
    async trackOnlineOrder(token, fingerprint) {
      return (
        await q<{ result: unknown }>(
          'select public.read_tux_online_order_tracking_v1($1,$2) result',
          [token, fingerprint],
        )
      ).rows[0]?.result;
    },
  };

  const acceptDelivery = async (requestId: string) => {
    const req = (
      await q<{
        id: string;
        customer_name: string;
        normalized_phone: string;
        delivery_address: string;
        delivery_zone_id: string;
        delivery_zone_name: string;
        delivery_fee_minor: string;
        requested_total_minor: string;
        items_subtotal_minor: string;
        payment_preference: string;
        payment_allocations: { method: 'CASH' | 'INSTAPAY'; amountMinor: number }[];
      }>('select * from public.online_order_requests where id=$1 and shop_id=$2', [
        requestId,
        input.shop,
      ])
    ).rows[0]!;
    const claim = (
      await q<{ result: { processingOrderId: string; onlineOrderNumber: string } }>(
        'select public.claim_tux_online_order_request_v3($1,$2,$3) result',
        [deviceUser, device, requestId],
      )
    ).rows[0]!.result;
    const orderId = claim.processingOrderId,
      orderNumber = claim.onlineOrderNumber;
    const line = randomUUID(),
      fee = Number(req.delivery_fee_minor),
      subtotal = Number(req.items_subtotal_minor),
      total = Number(req.requested_total_minor);
    const v = (
      await q<{ version: string }>(
        'select max(version) version from public.operations_configuration_snapshots where shop_id=$1',
        [input.shop],
      )
    ).rows[0]!;
    const version = Number(v.version);
    const item = {
      id: line,
      productId: input.productId,
      productName: input.productName,
      unitPriceMinor: subtotal,
      quantity: 1,
      modifiers: [],
      comboBeverages: [],
      itemNote: null,
    };
    const intent = {
      requestedTotalMinor: total,
      paymentPreference: req.payment_preference,
      paymentAllocations: req.payment_allocations,
    };
    let order: Record<string, unknown> = {
      id: orderId,
      shopId: input.shop,
      businessDayId: day,
      displayOrderNo: 1,
      idempotencyKey: requestId,
      source: 'ONLINE',
      status: 'ACTIVE',
      operatorWorkerId: worker,
      operatorName: 'QA Worker',
      createdAt: stamp,
      fulfillment: {
        orderTypeId: delivery,
        orderTypeLabel: 'Delivery',
        behavior: 'DELIVERY',
        delivery: {
          customerContactId: null,
          customerName: req.customer_name,
          normalizedPhone: req.normalized_phone,
          address: req.delivery_address,
          zoneId: req.delivery_zone_id,
          zoneLabel: req.delivery_zone_name,
          configuredFeeMinor: fee,
          finalFeeMinor: fee,
        },
      },
      items: [item],
      orderNote: null,
      itemsSubtotalMinor: subtotal,
      discountMinor: 0,
      deliveryFeeMinor: fee,
      totalMinor: total,
      payments: [],
      onlinePaymentIntent: intent,
      onlineCustomer: { name: req.customer_name, normalizedPhone: req.normalized_phone },
      onlineOrderNumber: orderNumber,
      displayOrderLabel: orderNumber,
      lifecycle: { revision: 0, doneAt: null, cancellation: null, returned: null },
    };
    const row = {
      id: orderId,
      shop_id: input.shop,
      business_day_id: day,
      display_order_no: 1,
      idempotency_key: requestId,
      source: 'ONLINE',
      status: 'ACTIVE',
      operator_worker_id: worker,
      operator_name_snapshot: 'QA Worker',
      order_type_id: delivery,
      order_type_label_snapshot: 'Delivery',
      order_type_behavior_snapshot: 'DELIVERY',
      customer_name_snapshot: req.customer_name,
      normalized_phone_snapshot: req.normalized_phone,
      address_snapshot: req.delivery_address,
      delivery_zone_id: req.delivery_zone_id,
      delivery_zone_label_snapshot: req.delivery_zone_name,
      configured_delivery_fee_minor: fee,
      final_delivery_fee_minor: fee,
      items_subtotal_minor: subtotal,
      discount_minor: 0,
      total_minor: total,
      created_at: stamp,
      updated_at: stamp,
      configuration_version: version,
      operational_revision: 0,
      snapshot_json: order,
    };
    const apply = async (
      eventType: string,
      eventId: string,
      key: string,
      at: string,
      payload: Record<string, unknown>,
      mutations: unknown[],
      sha: string,
    ) => {
      const env = {
        eventId,
        shopId: input.shop,
        businessDayId: day,
        idempotencyKey: key,
        eventType,
        payloadVersion: 1,
        aggregateType: 'ORDER',
        aggregateId: orderId,
        createdAt: at,
        payload,
      };
      const plan = { eventId, shopId: input.shop, eventType, idempotencyKey: key, mutations };
      const run = () =>
        q<{ result: string }>(
          'select public.ingest_tux_operations_materialization_v1($1,$2,$3,$4,$5) result',
          [deviceUser, device, JSON.stringify(env), sha, JSON.stringify(plan)],
        );
      const first = await run(),
        replay = await run();
      if (first.rows[0]?.result !== 'APPLIED' || replay.rows[0]?.result !== 'REPLAY')
        throw Error('Lifecycle event/replay failed ' + eventType);
    };
    const placementId = randomUUID();
    await apply(
      'ORDER_PLACED',
      placementId,
      'native-place-' + requestId,
      stamp,
      { configurationVersion: version, order, inventoryMovements: [] },
      [
        {
          table: 'orders',
          mode: 'UPSERT',
          conflictColumns: ['id'],
          row,
          guard: {
            kind: 'MONOTONIC_REVISION',
            column: 'operational_revision',
            incomingRevision: 0,
          },
        },
        {
          table: 'order_items',
          mode: 'UPSERT',
          conflictColumns: ['id'],
          row: {
            id: line,
            shop_id: input.shop,
            order_id: orderId,
            product_id: input.productId,
            product_name_snapshot: input.productName,
            unit_price_minor: subtotal,
            quantity: 1,
            line_position: 0,
            snapshot_json: item,
          },
        },
      ],
      'a'.repeat(64),
    );
    let revision = 0;
    async function transition(
      eventType: string,
      status: 'ACTIVE' | 'DONE' | 'RETURNED',
      at: string,
      extraRow: Record<string, unknown>,
      payments: Record<string, unknown>[] = [],
      options: {
        fromStatus?: 'ACTIVE' | 'DONE';
        reason?: string;
        expense?: Record<string, unknown>;
      } = {},
    ) {
      const eventId = randomUUID(),
        key = 'native-' + eventType + '-' + requestId;
      const eventName =
        eventType === 'ORDER_DISPATCHED'
          ? 'DISPATCHED'
          : eventType === 'DELIVERY_RETURNED'
            ? 'DELIVERY_RETURNED'
            : 'MARKED_DONE';
      const fromStatus = options.fromStatus ?? 'ACTIVE';
      const nextRevision = revision + 1;
      const mutations: unknown[] = [
        {
          table: 'orders',
          mode: 'UPDATE',
          conflictColumns: ['id'],
          row: {
            id: orderId,
            shop_id: input.shop,
            status,
            updated_at: at,
            operational_revision: nextRevision,
            snapshot_json: order,
            ...extraRow,
          },
          guard: {
            kind: 'COMPARE_AND_SWAP_REVISION',
            column: 'operational_revision',
            incomingRevision: nextRevision,
            expectedRevision: revision,
            statusColumn: 'status',
            expectedStatus: fromStatus,
          },
        },
        {
          table: 'order_status_events',
          mode: 'UPSERT',
          conflictColumns: ['id'],
          guard: null,
          row: {
            id: eventId,
            shop_id: input.shop,
            business_day_id: day,
            order_id: orderId,
            event_type: eventName,
            worker_id: worker,
            worker_name_snapshot: 'QA Worker',
            operational_revision: nextRevision,
            from_status: fromStatus,
            to_status: status,
            idempotency_key: key,
            created_at: at,
          },
        },
        ...payments,
      ];
      await apply(
        eventType,
        eventId,
        key,
        at,
        {
          eventType,
          order,
          transition: {
            at,
            revision: nextRevision,
            fromStatus,
            toStatus: status,
            workerId: worker,
            workerName: 'QA Worker',
            reason: options.reason ?? null,
            stockRestored: null,
            foodPrepared: null,
          },
          inventoryMovements: [],
          deliveryFailedExpense: options.expense ?? null,
        },
        mutations,
        (nextRevision === 1 ? 'b' : nextRevision === 2 ? 'c' : 'd').repeat(64),
      );
      revision = nextRevision;
    }
    const dispatchedAt = new Date(Date.parse(stamp) + 60_000).toISOString();
    const doneAt = new Date(Date.parse(stamp) + 120_000).toISOString();
    return {
      orderId,
      orderNumber,
      dispatch: async () => {
        order = {
          ...order,
          lifecycle: { ...(order.lifecycle as Record<string, unknown>), revision: 1, dispatchedAt },
        };
        await transition('ORDER_DISPATCHED', 'ACTIVE', dispatchedAt, {
          dispatched_at: dispatchedAt,
        });
      },
      settle: async () => {
        const payments = req.payment_allocations.map((part) => ({
          id: randomUUID(),
          method: {
            id: part.method === 'CASH' ? cash : insta,
            label: part.method === 'CASH' ? 'Cash' : 'InstaPay',
            logicType: part.method === 'CASH' ? 'CASH' : 'DIGITAL',
          },
          allocatedMinor: part.amountMinor,
          receivedMinor: part.method === 'CASH' ? part.amountMinor + 500 : null,
          changeMinor: part.method === 'CASH' ? 500 : null,
        }));
        order = {
          ...order,
          status: 'DONE',
          lifecycle: { ...(order.lifecycle as Record<string, unknown>), revision: 2, doneAt },
          onlinePaymentSettlement: { settledAt: doneAt, workerId: worker },
          payments,
        };
        await transition(
          'ORDER_MARKED_DONE',
          'DONE',
          doneAt,
          { done_at: doneAt },
          payments.map((part, index) => ({
            table: 'payments',
            mode: 'UPSERT',
            conflictColumns: ['id'],
            row: {
              id: part.id,
              shop_id: input.shop,
              order_id: orderId,
              part_index: index + 1,
              payment_method_id: part.method.id,
              payment_method_label_snapshot: part.method.label,
              logic_type_snapshot: part.method.logicType,
              allocated_minor: part.allocatedMinor,
              received_minor: part.receivedMinor,
              change_minor: part.changeMinor,
              created_at: doneAt,
            },
          })),
        );
      },
      returnFailed: async (reason: string) => {
        const returnedAt = new Date(Date.parse(stamp) + 180_000).toISOString();
        const fromStatus = order.status === 'DONE' ? 'DONE' : 'ACTIVE';
        order = {
          ...order,
          status: 'RETURNED',
          lifecycle: {
            ...(order.lifecycle as Record<string, unknown>),
            revision: revision + 1,
            returned: { at: returnedAt, workerId: worker, workerName: 'QA Worker', reason },
          },
        };
        const expense = {
          id: randomUUID(),
          shopId: input.shop,
          businessDayId: day,
          kind: 'DELIVERY_FAILED',
          description: 'Delivery Failed — native QA',
          amountMinor: null,
          paidFrom: null,
          note: reason,
          orderId,
          createdByWorkerId: worker,
          createdAt: returnedAt,
        };
        await transition(
          'DELIVERY_RETURNED',
          'RETURNED',
          returnedAt,
          {
            returned_at: returnedAt,
            returned_by_worker_id: worker,
            returned_by_worker_name_snapshot: 'QA Worker',
            return_reason: reason,
          },
          [
            {
              table: 'expenses',
              mode: 'UPSERT',
              conflictColumns: ['id'],
              row: {
                id: expense.id,
                shop_id: input.shop,
                business_day_id: day,
                kind: expense.kind,
                description: expense.description,
                amount_minor: null,
                paid_from: null,
                note: reason,
                order_id: orderId,
                created_by_worker_id: worker,
                created_at: returnedAt,
                updated_at: returnedAt,
                lifecycle_revision: 0,
                snapshot_json: expense,
              },
            },
          ],
          { fromStatus, reason, expense },
        );
      },
    };
  };
  let ackLoss = false;
  return {
    zoneId,
    manualZone,
    acceptDelivery,
    rejectDelivery: async (requestId: string, reason: string) => {
      const claim = (
        await q<{ result: { processingOrderId: string } }>(
          'select public.claim_tux_online_order_request_v3($1,$2,$3) result',
          [deviceUser, device, requestId],
        )
      ).rows[0]!.result;
      const reject = () =>
        q<{ result: unknown }>(
          'select public.reject_tux_online_order_request_v2($1,$2,$3,$4,$5) result',
          [deviceUser, device, requestId, claim.processingOrderId, reason],
        );
      await reject();
      await reject();
    },
    dayReport: async () =>
      (
        await q<{ result: unknown }>('select public.finance_day_report_v1($1,$2,$3) result', [
          owner,
          input.shop,
          day,
        ])
      ).rows[0]?.result,
    adminAccount: async () =>
      (
        await q<{ result: unknown }>(
          'select public.admin_menu_customer_account_v1($1,$2,$3,0,20) result',
          [owner, input.shop, input.userId],
        )
      ).rows[0]?.result,
    adminOrderReference: async (requestId: string, orderId: string, number: string) =>
      (
        await q<{ result: unknown }>(
          'select public.read_tux_admin_online_order_numbers_v1($1,array[$2]::uuid[],array[$3]::uuid[],$4) result',
          [input.shop, requestId, orderId, number],
        )
      ).rows[0]?.result,
    addresses,
    saveAddress,
    changeZone,
    q,
    asCustomer,
    store,
    beforeNextInsert: (hook: () => Promise<void>) => {
      beforeInsert = hook;
    },
    loseNextAck: () => {
      ackLoss = true;
    },
    consumeAckLoss: () => {
      const lost = ackLoss;
      ackLoss = false;
      return lost;
    },
    handle: (req: Request) =>
      handleOrderIntakeRequest(req, store, {
        publicDeliveryEnabled: true,
        requirePublicDeliveryRelease: true,
        requireRequestedPaymentAllocation: true,
      }),
    pending: async () =>
      (
        await q(
          'select id,status,idempotency_key,customer_auth_user_id,delivery_address,delivery_fee_minor::int,requested_total_minor::int,payment_allocations from public.online_order_requests where shop_id=$1',
          [input.shop],
        )
      ).rows,
    operationInbox: async () =>
      (
        await q<{ result: unknown }>(
          'select public.list_tux_online_order_requests_v3($1,$2,100) result',
          [deviceUser, device],
        )
      ).rows[0]?.result,
    lookupPrevious: async (phone: string) =>
      (
        await q<{ result: unknown }>(
          'select public.lookup_operations_previous_delivery_contact_v1($1,$2,$3,$4,$5,$6,$7) result',
          [deviceUser, device, input.shop, workerSession, worker, day, phone],
        )
      ).rows[0]?.result,
    close: async () => {
      await q('rollback');
      await client.end();
    },
  };
}
