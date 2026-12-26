-- Real PostgreSQL verification, isolated and rolled back.
begin;
-- Drive actual SQL ingestion with the lifecycle and optional movement/expense
-- mutations emitted by the materializer, retaining every existing constraint.
create function pg_temp.delivery_event(p_auth uuid,p_device uuid,p_shop uuid,p_day uuid,p_order uuid,p_worker uuid,
 p_event text,p_revision bigint,p_from text,p_to text,p_dispatch timestamptz,p_done timestamptz,p_item uuid default null)
 returns text language plpgsql as $$
declare ev uuid:=gen_random_uuid();t timestamptz:=now();ek text:=p_event||':'||p_order||':'||p_revision;envelope jsonb;plan jsonb;movements jsonb:='[]';expense jsonb:='null';m jsonb;rowdata jsonb;etype text;eid uuid;mid uuid;
begin
 etype:=case p_event when 'ORDER_DISPATCHED' then 'DISPATCHED' when 'ORDER_MARKED_DONE' then 'MARKED_DONE' when 'ORDER_DONE_UNDONE' then 'DONE_UNDONE' else 'DELIVERY_RETURNED' end;
 rowdata:=jsonb_build_object('id',p_order,'shop_id',p_shop,'status',p_to,'operational_revision',p_revision,'dispatched_at',p_dispatch,'done_at',p_done,'updated_at',t);
 if p_to='RETURNED' then
  eid:=gen_random_uuid();
  rowdata:=rowdata||jsonb_build_object('returned_at',t,'returned_by_worker_id',p_worker,'returned_by_worker_name_snapshot','Worker','return_reason','Failed');
  expense:=jsonb_build_object('id',eid,'kind','DELIVERY_FAILED','orderId',p_order);
 end if;
 if p_item is not null then
  mid:=gen_random_uuid();
  movements:=jsonb_build_array(jsonb_build_object('id',mid,'itemId',p_item,'movementType','ORDER_CONSUMPTION','quantityDeltaMicros',-1000000,'reservedDeltaMicros',-1000000));
 end if;
 envelope:=jsonb_build_object('eventId',ev,'shopId',p_shop,'idempotencyKey',ek,'eventType',p_event,'payloadVersion',1,'aggregateType','ORDER','aggregateId',p_order,
 'payload',jsonb_build_object('order',jsonb_build_object('id',p_order,'status',p_to,'lifecycle',jsonb_build_object('dispatchedAt',p_dispatch)),
 'transition',jsonb_build_object('fromStatus',p_from,'toStatus',p_to,'revision',p_revision,'at',t),'inventoryMovements',movements,'deliveryFailedExpense',expense));
 m:=jsonb_build_array(
  jsonb_build_object('table','orders','mode','UPDATE','conflictColumns',jsonb_build_array('id'),'row',rowdata,'guard',jsonb_build_object('kind','COMPARE_AND_SWAP_REVISION','column','operational_revision','statusColumn','status','incomingRevision',p_revision,'expectedRevision',p_revision-1,'expectedStatus',p_from)),
  jsonb_build_object('table','order_status_events','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',ev,'shop_id',p_shop,'business_day_id',p_day,'order_id',p_order,'event_type',etype,'worker_id',p_worker,'worker_name_snapshot','Worker','from_status',p_from,'to_status',p_to,'operational_revision',p_revision,'idempotency_key',ek,'created_at',t)));
 if p_item is not null then
 m:=m||jsonb_build_array(jsonb_build_object('table','inventory_movements','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',
 jsonb_build_object('id',mid,'shop_id',p_shop,'business_day_id',p_day,'inventory_item_id',p_item,'movement_type','ORDER_CONSUMPTION',
 'quantity_delta_micros',-1000000,'reserved_delta_micros',-1000000,'worker_id',p_worker,'order_id',p_order,'idempotency_key',ek||':movement','source_kind','OPERATIONS','created_at',t,'unit_cost_minor',0)));
 end if;
 if p_to='RETURNED' then
 m:=m||jsonb_build_array(jsonb_build_object('table','expenses','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',
 jsonb_build_object('id',eid,'shop_id',p_shop,'business_day_id',p_day,'kind','DELIVERY_FAILED','description','Delivery failed','order_id',p_order,'created_by_worker_id',p_worker,'created_at',t,'updated_at',t)));
 end if;
 plan:=jsonb_build_object('eventId',ev,'shopId',p_shop,'idempotencyKey',ek,'eventType',p_event,'mutations',m);
 return public.ingest_tux_operations_materialization_v1(p_auth,p_device,envelope,repeat('b',64),plan);
end $$;
do $$
declare b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid(); a uuid:=gen_random_uuid();
 z uuid; z2 uuid; r jsonb; bundle jsonb; ver bigint; w uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid();
 ot uuid:=gen_random_uuid(); pm uuid:=gen_random_uuid(); cash uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); pay uuid:=gen_random_uuid();
 auth_user uuid:=gen_random_uuid(); dev uuid:=gen_random_uuid(); ev uuid; envelope jsonb; plan jsonb; stamp timestamptz:=now();
 old_quote jsonb; status_text text; rev bigint; amount bigint; recognized bigint; o2 uuid:=gen_random_uuid(); pay2 uuid:=gen_random_uuid(); item uuid;balance bigint;reserved bigint;
begin
 insert into public.businesses(id,name) values(b,'Delivery QA');
 insert into public.shops(id,name,active) values(s,'Delivery QA',true);
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'Owner','OWNER',true),(a,b,'Admin','ADMIN',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s),(b,a,s);
 insert into public.admin_employee_permissions(business_id,employee_id,permission_key,effect) values(b,a,'delivery.manage','ALLOW');
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json,published_at)
 values(s,1,jsonb_build_object('snapshot',jsonb_build_object('shopId',s,'version',1,'updatedAt',stamp,'deliveryZones','[]'::jsonb,
 'settings',jsonb_build_object('values',jsonb_build_object('checkout.allowDeliveryFeeOverride',true))),'unchanged','keep'),stamp);
 r:=public.manage_admin_delivery_zone_v2(a,s,null,null,'Not owner',2500,true,false);
 if r->>'code' is distinct from 'delivery_zone_owner_required' then raise exception 'nonowner zone write %',r;end if;
 r:=public.manage_admin_delivery_zone_v2(e,s,null,null,'Maadi',2500,true,false);
 if r->>'ok' is distinct from 'true' then raise exception 'zone creation %',r;end if;z:=(r->>'zoneId')::uuid;ver:=(r->>'configurationVersion')::bigint;
 select bundle_json into bundle from public.operations_configuration_snapshots where shop_id=s and version=ver;
 if bundle#>>'{snapshot,deliveryZones,0,feeMinor}' is distinct from '2500' or bundle#>>'{snapshot,settings,values,checkout.allowDeliveryFeeOverride}' is distinct from 'false' or bundle->>'unchanged' is distinct from 'keep' then raise exception 'canonical snapshot %',bundle;end if;
 r:=public.manage_admin_delivery_zone_v2(e,s,null,null,'maadi',3000,true,false);
 if r->>'code' is distinct from 'delivery_zone_name_conflict' then raise exception 'duplicate zone %',r;end if;
 r:=public.manage_admin_delivery_zone_v2(e,s,z,99,'Maadi',3000,true,false);
 if r->>'code' is distinct from 'stale_delivery_zone_version' then raise exception 'stale zone %',r;end if;
 old_quote:=jsonb_build_object('payload',jsonb_build_object('configurationVersion',ver,'order',jsonb_build_object('source','POS','fulfillment',jsonb_build_object('behavior','DELIVERY','delivery',jsonb_build_object('zoneId',z,'zoneLabel','Maadi','configuredFeeMinor',2500,'finalFeeMinor',2500)))));
 perform private.assert_pos_delivery_fee_v2(s,old_quote);
 begin
  perform private.assert_pos_delivery_fee_v2(s,jsonb_set(old_quote,'{payload,order,fulfillment,delivery,finalFeeMinor}','3000'));
  raise exception 'override accepted';
 exception when raise_exception then if sqlerrm<>'TUX_POS_DELIVERY_ZONE_FEE_MISMATCH' then raise;end if;end;
 r:=public.manage_admin_delivery_zone_v2(e,s,z,1,'Maadi updated',3000,true,false);
 if r->>'ok' is distinct from 'true' then raise exception 'zone update %',r;end if;
 -- Historical offline orders keep actual originally published quote instead of reprice.
 perform private.assert_pos_delivery_fee_v2(s,old_quote);
 r:=public.manage_admin_delivery_zone_v2(e,s,z,2,null,null,null,true);
 if r->>'ok' is distinct from 'true' or (select active from public.delivery_zones where id=z) then raise exception 'zone deletion %',r;end if;
 r:=public.manage_admin_delivery_zone_v2(e,s,null,null,'Maadi updated',3500,true,false);
 if r->>'ok' is distinct from 'true' then raise exception 'zone name reutilization %',r;end if;z2:=(r->>'zoneId')::uuid;
 select bundle_json into bundle from public.operations_configuration_snapshots where shop_id=s order by version desc limit 1;
 if jsonb_array_length(bundle#>'{snapshot,deliveryZones}')<>1 or bundle#>>'{snapshot,deliveryZones,0,id}' is distinct from z2::text then raise exception 'deleted zone leaked';end if;
 if not exists(select 1 from public.delivery_zones where id=z and deleted_at is not null) then raise exception 'historical identity deleted';end if;
 -- Direct service insertion cannot bypass public Edge's pickup-only policy.
 begin
  insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,delivery_address,trusted_items,items_subtotal_minor)
  values(gen_random_uuid(),s,gen_random_uuid(),repeat('a',64),repeat('b',64),'DELIVERY','CASH','QA','01012345678','Maadi','[{}]',5000);
  raise exception 'public delivery accepted';
 exception when raise_exception then if sqlerrm<>'TUX_PUBLIC_DELIVERY_TEMPORARILY_DISABLED' then raise;end if;end;
 insert into auth.users(id) values(auth_user);
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,auth_user,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(dev,s,'Delivery test device',auth_user,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'Worker','testhash',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values(bd,s,'OPEN',now()-interval '10 minutes',w);
 insert into public.order_types(id,shop_id,name,behavior,active,sort_order) values(ot,s,'Delivery','DELIVERY',true,1);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(pm,s,'Cash','CASH',true,true,1);
 insert into public.finance_accounts(id,business_id,shop_id,account_type,name) values(cash,b,s,'CASH','QA Till');
 insert into public.payment_method_finance_accounts(business_id,shop_id,payment_method_id,finance_account_id,active,updated_at) values(b,s,pm,cash,true,now()-interval '1 hour');
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,
 operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,
 customer_name_snapshot,normalized_phone_snapshot,address_snapshot,delivery_zone_id,delivery_zone_label_snapshot,
 configured_delivery_fee_minor,final_delivery_fee_minor,items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,configuration_version,operational_revision)
 values(o,s,bd,1,'delivery-1','POS','ACTIVE',w,'Worker',ot,'Delivery','DELIVERY','Customer','01012345678','Maadi',z,'Maadi',2500,2500,5000,0,7500,stamp,stamp,ver,0),
 (o2,s,bd,2,'delivery-2','POS','ACTIVE',w,'Worker',ot,'Delivery','DELIVERY','Customer','01012345678','Maadi',z,'Maadi',2500,2500,5000,0,7500,stamp,stamp,ver,0);
 insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,received_minor,change_minor,created_at)
 values(pay,s,o,1,pm,'Cash','CASH',7500,7500,0,stamp),(pay2,s,o2,1,pm,'Cash','CASH',7500,7500,0,stamp);
 if exists(select 1 from public.finance_movements where shop_id=s and movement_type='SALE') or exists(select 1 from private.recognized_order_payments_v2 where shop_id=s) then raise exception 'premature delivery payment recognized';end if;
 -- Valid real Operations ingest: dispatch first, retaining status ACTIVE, with no ledger effect.
 ev:=gen_random_uuid();
 envelope:=jsonb_build_object('eventId',ev,'shopId',s,'idempotencyKey','dispatch-1','eventType','ORDER_DISPATCHED','payloadVersion',1,'aggregateType','ORDER','aggregateId',o,
  'payload',jsonb_build_object('order',jsonb_build_object('id',o,'status','ACTIVE','lifecycle',jsonb_build_object('dispatchedAt',stamp)),
   'transition',jsonb_build_object('fromStatus','ACTIVE','toStatus','ACTIVE','revision',1,'at',stamp),'inventoryMovements','[]'::jsonb,'deliveryFailedExpense',null));
 plan:=jsonb_build_object('eventId',ev,'shopId',s,'idempotencyKey','dispatch-1','eventType','ORDER_DISPATCHED','mutations',jsonb_build_array(
  jsonb_build_object('table','orders','mode','UPDATE','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',o,'shop_id',s,'status','ACTIVE','operational_revision',1,'dispatched_at',stamp,'updated_at',stamp),'guard',jsonb_build_object('kind','COMPARE_AND_SWAP_REVISION','column','operational_revision','statusColumn','status','incomingRevision',1,'expectedRevision',0,'expectedStatus','ACTIVE')),
  jsonb_build_object('table','order_status_events','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',ev,'shop_id',s,'business_day_id',bd,'order_id',o,'event_type','DISPATCHED','worker_id',w,'worker_name_snapshot','Worker','from_status','ACTIVE','to_status','ACTIVE','operational_revision',1,'idempotency_key','dispatch-1','created_at',stamp))));
 status_text:=public.ingest_tux_operations_materialization_v1(auth_user,dev,envelope,repeat('a',64),plan);
 if status_text<>'APPLIED' or (select dispatched_at from public.orders where id=o) is distinct from stamp or exists(select 1 from private.recognized_order_payments_v2 where shop_id=s) then raise exception 'dispatch %',status_text;end if;
 status_text:=public.ingest_tux_operations_materialization_v1(auth_user,dev,envelope,repeat('a',64),plan);
 if status_text<>'REPLAY' then raise exception 'dispatch replay %',status_text;end if;
 -- Canonical state guards even apply to direct legacy writers.
 begin
  update public.orders set status='DONE',done_at=stamp,operational_revision=1 where id=o2;
  raise exception 'completion before dispatch accepted';
 exception when raise_exception then if sqlerrm<>'TUX_DELIVERY_DISPATCH_REQUIRED' then raise;end if;end;
 begin
  update public.orders set status='CANCELLED',operational_revision=2 where id=o;
  raise exception 'dispatched cancellation accepted';
 exception when raise_exception then if sqlerrm<>'TUX_DELIVERY_DISPATCH_INVALID' then raise;end if;end;
 -- Actual settled delivery: canonical cash sale exactly once; undo and redo
 -- preserve immutable payment records and append explicit compensation.
 if pg_temp.delivery_event(auth_user,dev,s,bd,o,w,'ORDER_MARKED_DONE',2,'ACTIVE','DONE',stamp,stamp)<>'APPLIED' then raise exception 'DONE rejected';end if;
 select sum(amount_minor) into amount from public.finance_movements where shop_id=s;
 if amount<>7500 or (select count(*) from private.recognized_order_payments_v2 where shop_id=s)<>1 then raise exception 'settlement cash %',amount;end if;
 r:=public.admin_orders_kpis_v1(e,s,null,null);
 if r->>'netSalesMinor' is distinct from '7500' or r->>'denominatorPaidOrderCount' is distinct from '1' then raise exception 'KPI premature collection %',r;end if;
 r:=public.finance_day_report_v1(e,s,bd);
 if r->>'allocatedPaymentsMinor' is distinct from '7500' then raise exception 'day report premature collection %',r;end if;
 if pg_temp.delivery_event(auth_user,dev,s,bd,o,w,'ORDER_DONE_UNDONE',3,'DONE','ACTIVE',stamp,null)<>'APPLIED' then raise exception 'UNDO rejected';end if;
 if (select sum(amount_minor) from public.finance_movements where shop_id=s)<>0 then raise exception 'undo cash';end if;
 if pg_temp.delivery_event(auth_user,dev,s,bd,o,w,'ORDER_MARKED_DONE',4,'ACTIVE','DONE',stamp,stamp)<>'APPLIED' then raise exception 'REDO rejected';end if;
 if (select sum(amount_minor) from public.finance_movements where shop_id=s)<>7500 then raise exception 'redo cash';end if;
 -- Active delivery failure never had a sale. The historical allocation survives.
 r:=public.manage_inventory_definition_v1(e,s,'item.create',null,null,'{"name":"Delivery QA stock","unitLabel":"KG","trackingMode":"RECIPE_TRACKED","lowStockThresholdMicros":0}'::jsonb,'delivery-stock');
 if r->>'ok' is distinct from 'true' then raise exception 'inventory setup %',r;end if;item:=(r->>'entityId')::uuid;
 r:=public.post_inventory_adjustment_v2(e,s,item,2000000,'Initial stock',null,'delivery-stock-adjust',false);
 if r->>'ok' is distinct from 'true' then raise exception 'stock adjustment %',r;end if;
 r:=public.reserve_inventory_for_order_v1(s,o2,bd,w,jsonb_build_array(jsonb_build_object('inventoryItemId',item,'quantityMicros',1000000)),'delivery-stock-reserve');
 if r->>'ok' is distinct from 'true' then raise exception 'stock reserve %',r;end if;
 if pg_temp.delivery_event(auth_user,dev,s,bd,o2,w,'ORDER_DISPATCHED',1,'ACTIVE','ACTIVE',stamp,null)<>'APPLIED' then raise exception 'dispatch stock rejected';end if;
 select on_hand_micros,reserved_micros into balance,reserved from private.inventory_balance_v1(s,item);
 if balance<>2000000 or reserved<>1000000 then raise exception 'dispatch prematurely consumed stock';end if;
 if pg_temp.delivery_event(auth_user,dev,s,bd,o2,w,'DELIVERY_RETURNED',2,'ACTIVE','RETURNED',stamp,null,item)<>'APPLIED' then raise exception 'return active rejected';end if;
 select on_hand_micros,reserved_micros into balance,reserved from private.inventory_balance_v1(s,item);
 if balance<>1000000 or reserved<>0 or not exists(select 1 from public.expenses where order_id=o2 and kind='DELIVERY_FAILED') then raise exception 'failure settlement stock % %',balance,reserved;end if;
 if (select sum(amount_minor) from public.finance_movements where shop_id=s)<>7500 or (select count(*) from public.payments where shop_id=s)<>2 then raise exception 'failed allocation counted';end if;
 if pg_temp.delivery_event(auth_user,dev,s,bd,o,w,'DELIVERY_RETURNED',5,'DONE','RETURNED',stamp,stamp)<>'APPLIED' then raise exception 'settled return rejected';end if;
 if (select sum(amount_minor) from public.finance_movements where shop_id=s)<>0 then raise exception 'settled return compensation';end if;
 raise notice 'Delivery zones/dispatch PG PASS: owner, versions, duplicate, delete tombstone, published zone fee, public gate, real dispatch/replay, no early sales, undo/redo/return compensation, KPI and End Day.';
end $$;
set constraints deferred_delivery_failed_expense_v2 immediate;
rollback;
