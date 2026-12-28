-- Disposable PostgreSQL fixture; no production rows or credentials.
begin;
do $snapshot_test$
declare
  b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); other_shop uuid:=gen_random_uuid();
  employee uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); a2 uuid:=gen_random_uuid();
  d uuid:=gen_random_uuid(); d2 uuid:=gen_random_uuid(); w uuid:=gen_random_uuid();
  bd uuid:=gen_random_uuid(); ws uuid:=gen_random_uuid(); ot uuid:=gen_random_uuid();
  cat uuid:=gen_random_uuid(); product uuid:=gen_random_uuid(); method uuid:=gen_random_uuid();
  o uuid:=gen_random_uuid(); line uuid:=gen_random_uuid(); payment uuid:=gen_random_uuid();
  exp uuid:=gen_random_uuid(); recon uuid:=gen_random_uuid(); refund_reason uuid:=gen_random_uuid();
  stamp timestamptz:=now()-interval '10 minutes'; item_json jsonb; expense_json jsonb;
  order_json jsonb; snap jsonb; repeat_snap jsonb; second_snap jsonb; msg text;
begin
  insert into public.businesses(id,name) values(b,'Recovery QA');
  insert into public.shops(id,name) values(s,'Recovery QA'),(other_shop,'Unauthorized QA');
  insert into public.business_shops(business_id,shop_id) values(b,s);
  insert into public.business_employees(id,business_id,display_name,role,active) values(employee,b,'Owner QA','OWNER',true);
  insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,employee,s);
  insert into auth.users(id) values(a),(a2);
  insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values
    (gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true),(gen_random_uuid(),other_shop,a2,'OPERATIONS_DEVICE',true);
  insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'Recovery device',a,true),(d2,other_shop,'Other device',a2,true);
  insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'Worker QA','NEVER_EXPOSE_THIS_FIXTURE',true);
  insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no)
    values(bd,s,'OPEN',stamp,w,1);
  insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,device_id,started_at,ended_at)
    values(ws,s,bd,w,d,stamp,stamp+interval '2 minutes');
  insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take Away','TAKE_AWAY',0);
  insert into public.menu_categories(id,shop_id,slug,name,sort_order,active) values(cat,s,'recovery','Recovery',0,true);
  insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller)
    values(product,s,cat,'recovery-burger','Recovery Burger',94000,'TUX',true,false,false,0,false);
  insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order)
    values(method,s,'Cash','CASH',true,true,0);
  item_json:=jsonb_build_object('id',line,'productId',product,'productName','Recovery Burger',
    'unitPriceMinor',94000,'quantity',1,'modifiers','[]'::jsonb,'comboBeverages','[]'::jsonb,'itemNote',null);
  order_json:=jsonb_build_object('id',o,'shopId',s,'businessDayId',bd,'displayOrderNo',1,
    'idempotencyKey','recover-940','source','POS','status','DONE','operatorWorkerId',w,'operatorName','Worker QA',
    'createdAt',stamp,'fulfillment',jsonb_build_object('orderTypeId',ot,'orderTypeLabel','Take Away','behavior','TAKE_AWAY','delivery',null),
    'items',jsonb_build_array(item_json),'orderNote',null,'itemsSubtotalMinor',94000,'discountMinor',0,'deliveryFeeMinor',0,
    'totalMinor',94000,'payments',jsonb_build_array(jsonb_build_object('id',payment,
      'method',jsonb_build_object('id',method,'label','Cash','logicType','CASH'),
      'allocatedMinor',94000,'receivedMinor',100000,'changeMinor',6000)),
    'lifecycle',jsonb_build_object('revision',1,'doneAt',stamp+interval '1 minute','cancellation',null,'returned',null));
  insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,
    operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,
    items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,done_at,snapshot_json)
    values(o,s,bd,1,'recover-940','POS','DONE',w,'Worker QA',ot,'Take Away','TAKE_AWAY',
      94000,0,94000,stamp,stamp+interval '1 minute',1,stamp+interval '1 minute',order_json);
  insert into public.order_items(id,shop_id,order_id,product_id,product_name_snapshot,unit_price_minor,quantity,line_position,snapshot_json)
    values(line,s,o,product,'Recovery Burger',94000,1,0,item_json);
  insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,
    allocated_minor,received_minor,change_minor,created_at)
    values(payment,s,o,1,method,'Cash','CASH',94000,100000,6000,stamp);

  snap:=public.read_tux_operations_business_day_snapshot_v3(a,d,null);
  repeat_snap:=public.read_tux_operations_business_day_snapshot_v3(a,d,null);
  if snap->>'openDayId' is distinct from bd::text or snap->>'openWorkerCount' is distinct from '0'
    or snap #>> '{snapshot,dayId}' is distinct from bd::text
    or snap #>> '{snapshot,orders,0,totalMinor}' is distinct from '94000'
    or snap #>> '{snapshot,orders,0,payments,0,allocatedMinor}' is distinct from '94000'
    or snap #>> '{snapshot,sessions,0,deviceId}' is distinct from d::text
    or snap #> '{snapshot,reconciliation}' is distinct from 'null'::jsonb
    or snap #> '{snapshot,expenses}' is distinct from '[]'::jsonb
    or jsonb_array_length(snap #> '{snapshot,orders}')<>1
    or snap::text like '%NEVER_EXPOSE_THIS_FIXTURE%'
    or snap #>> '{snapshot,fingerprint}' is distinct from repeat_snap #>> '{snapshot,fingerprint}'
    or snap #>> '{snapshot,revision}' !~ '^[0-9]+$'
    or jsonb_array_length(snap #> '{snapshot,workers}')<>1 then
    raise exception 'Exact 940 EGP recovery read mismatch: %',snap;
  end if;
  raise notice 'PASS: fresh device gets exact DONE order/payment/line/session, no PIN, no reconciliation, stable fingerprint';

  -- Scope comes from authenticated device, not caller-chosen day.
  second_snap:=public.read_tux_operations_business_day_snapshot_v3(a2,d2,bd);
  if second_snap->>'shopId' is distinct from other_shop::text or second_snap->>'localDayStatus' is not null
    or second_snap->'snapshot' is distinct from 'null'::jsonb then raise exception 'Cross-shop data disclosed'; end if;
  begin
    perform public.read_tux_operations_business_day_snapshot_v3(a2,d,null);
    raise exception 'Expected mismatched device refusal';
  exception when raise_exception then if sqlerrm<>'TUX_DEVICE_NOT_AUTHORIZED' then raise; end if; end;
  begin
    update public.devices set active=false where id=d;
    perform public.read_tux_operations_business_day_snapshot_v3(a,d,null);
    raise exception 'Expected disabled device refusal';
  exception when raise_exception then if sqlerrm<>'TUX_DEVICE_NOT_AUTHORIZED' then raise; end if; end;
  begin
    update public.shop_memberships set active=false where auth_user_id=a and shop_id=s;
    perform public.read_tux_operations_business_day_snapshot_v3(a,d,null);
    raise exception 'Expected disabled membership refusal';
  exception when raise_exception then if sqlerrm<>'TUX_DEVICE_NOT_AUTHORIZED' then raise; end if; end;
  if has_function_privilege('anon','public.read_tux_operations_business_day_snapshot_v3(uuid,uuid,uuid)','EXECUTE')
    or has_function_privilege('authenticated','public.read_tux_operations_business_day_snapshot_v3(uuid,uuid,uuid)','EXECUTE')
    or not has_function_privilege('service_role','public.read_tux_operations_business_day_snapshot_v3(uuid,uuid,uuid)','EXECUTE')
    then raise exception 'Unsafe RPC grants'; end if;
  raise notice 'PASS: authorized shop isolation, device/membership gating, service-role-only grants';

  -- Explicit amount drift must block, never silently accept gross/partial figures.
  begin
    update public.orders set snapshot_json=jsonb_set(order_json,'{payments,0,allocatedMinor}','50000'::jsonb) where id=o;
    perform public.read_tux_operations_business_day_snapshot_v3(a,d,null);
    raise exception 'Expected payment mismatch refusal';
  exception when raise_exception then if sqlerrm<>'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:payments' then raise; end if; end;
  begin
    update public.orders set snapshot_json=jsonb_set(order_json,'{lifecycle,revision}','0'::jsonb) where id=o;
    perform public.read_tux_operations_business_day_snapshot_v3(a,d,null);
    raise exception 'Expected revision mismatch refusal';
  exception when raise_exception then if sqlerrm<>'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:order_snapshot' then raise; end if; end;
  begin
    update public.orders set snapshot_json=null where id=o;
    perform public.read_tux_operations_business_day_snapshot_v3(a,d,null);
    raise exception 'Expected missing snapshot refusal';
  exception when raise_exception then if sqlerrm<>'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:order_snapshot' then raise; end if; end;
  begin
    update public.orders set snapshot_json=jsonb_set(order_json,'{items,0,quantity}','2'::jsonb) where id=o;
    perform public.read_tux_operations_business_day_snapshot_v3(a,d,null);
    raise exception 'Expected item mismatch refusal';
  exception when raise_exception then if sqlerrm<>'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:order_items' then raise; end if; end;
  -- Fresh ACTIVE recovery blocked: inventory reservation/movement state is not imported.
  begin
    update public.orders set status='ACTIVE',done_at=null,operational_revision=2 where id=o;
    perform public.read_tux_operations_business_day_snapshot_v3(a,d,null);
    raise exception 'Expected ACTIVE recovery refusal';
  exception when raise_exception then if sqlerrm<>'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:active_orders_need_original_device' then raise; end if; end;
  raise notice 'PASS: missing/stale order, mismatched items/payment, fresh ACTIVE fail closed';
  -- Same original laptop carries the exact local day identity through reboot.
  -- Existing Active order and its immutable tender must be readable, unlike
  -- an empty/new installation. Roll back only this synthetic lifecycle branch.
  begin
    update public.orders set status='ACTIVE',done_at=null,operational_revision=2,
      snapshot_json=jsonb_set(jsonb_set(jsonb_set(order_json,'{status}','"ACTIVE"'::jsonb),'{lifecycle,doneAt}','null'::jsonb),'{lifecycle,revision}','2'::jsonb)
      where id=o;
    update public.worker_sessions set ended_at=null where id=ws;
    second_snap:=public.read_tux_operations_business_day_snapshot_v4(a,d,bd);
    if second_snap->>'openDayId' is distinct from bd::text or second_snap->>'openWorkerCount' is distinct from '1'
      or second_snap#>>'{snapshot,orders,0,status}' is distinct from 'ACTIVE'
      or second_snap#>>'{snapshot,orders,0,payments,0,allocatedMinor}' is distinct from '94000'
      or second_snap#>>'{snapshot,sessions,0,deviceId}' is distinct from d::text
      or second_snap#>>'{snapshot,fingerprint}' is distinct from public.read_tux_operations_business_day_snapshot_v4(a,d,bd)#>>'{snapshot,fingerprint}'
      then raise exception 'Original-device ACTIVE restart snapshot mismatch'; end if;
    raise exception 'fixture_active_replay_rollback';
  exception when raise_exception then if sqlerrm<>'fixture_active_replay_rollback' then raise; end if; end;
  raise notice 'PASS: original-device Active order and exact immutable tender survives canonical v4 restart read';

  begin
    insert into public.admin_reason_codes(id,business_id,shop_id,reason_key,family,label,active,version,updated_by_employee_id)
      values(refund_reason,b,s,'RECOVERY_REFUND','REFUND_RETURN','Recovery refund',true,1,employee);
    insert into public.admin_order_refunds(id,business_id,shop_id,order_id,payment_id,amount_minor,
      reason_code_id,reason_code_key,reason_label_snapshot,reason_family_snapshot,
      reason_config_version,state,command_id,created_by_employee_id,created_at)
      values(gen_random_uuid(),b,s,o,payment,1000,refund_reason,'RECOVERY_REFUND','Recovery refund','REFUND_RETURN',
        1,'POSTED','recovery-refund',employee,stamp+interval '2 minutes');
    perform public.read_tux_operations_business_day_snapshot_v3(a,d,null);
    raise exception 'Expected posted refund refusal';
  exception when raise_exception then if sqlerrm<>'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:unsupported_financial_history' then raise; end if; end;
  begin
    insert into public.cashier_reconciliations(id,business_id,shop_id,business_day_id,cashier_worker_id,
      expected_minor,actual_minor,reviewed_by_employee_id,posted_at)
      values(gen_random_uuid(),b,s,bd,w,94000,94000,employee,stamp+interval '2 minutes');
    perform public.read_tux_operations_business_day_snapshot_v3(a,d,null);
    raise exception 'Expected Admin-only cashier reconciliation refusal';
  exception when raise_exception then if sqlerrm<>'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:unsupported_financial_history' then raise; end if; end;
  raise notice 'PASS: posted refund and Admin-only cashier reconciliation fail closed';


  expense_json:=jsonb_build_object('id',exp,'shopId',s,'businessDayId',bd,'kind','MANUAL',
    'description','Packaging QA','amountMinor',1200,'paidFrom','CASH','note',null,'orderId',null,
    'createdByWorkerId',w,'createdAt',stamp,'lifecycle',jsonb_build_object('revision',0,
      'updatedAt',null,'updatedByWorkerId',null,'deletedAt',null,'deletedByWorkerId',null));
  insert into public.expenses(id,shop_id,business_day_id,kind,description,amount_minor,paid_from,
    created_by_worker_id,created_at,updated_at,snapshot_json)
    values(exp,s,bd,'MANUAL','Packaging QA',1200,'CASH',w,stamp,stamp,expense_json);
  second_snap:=public.read_tux_operations_business_day_snapshot_v3(a,d,bd);
  if second_snap #>> '{snapshot,expenses,0,amountMinor}' is distinct from '1200'
    or second_snap #>> '{snapshot,fingerprint}' is not distinct from snap #>> '{snapshot,fingerprint}'
    or (second_snap #>> '{snapshot,revision}')::numeric<(snap #>> '{snapshot,revision}')::numeric
    then raise exception 'Expense/fingerprint recovery mismatch'; end if;
  insert into public.reconciliations(id,shop_id,business_day_id,created_by_worker_id,created_at)
    values(recon,s,bd,w,stamp+interval '3 minutes');
  insert into public.reconciliation_lines(shop_id,reconciliation_id,payment_method_id,payment_method_label_snapshot,
    logic_type_snapshot,expected_minor,actual_minor,difference_minor)
    values(s,recon,method,'Cash','CASH',92800,92800,0);
  second_snap:=public.read_tux_operations_business_day_snapshot_v3(a,d,bd);
  if second_snap #>> '{snapshot,reconciliation,id}' is distinct from recon::text
    or second_snap #>> '{snapshot,reconciliation,lines,0,expectedMinor}' is distinct from '92800'
    or second_snap #>> '{snapshot,reconciliation,lines,0,actualMinor}' is distinct from '92800'
    then raise exception 'Reconciliation recovery mismatch'; end if;
  if (select count(*) from public.orders where shop_id=s)<>1 or
     (select count(*) from public.operations_sync_event_receipts where shop_id=s)<>0 then
    raise exception 'Read changed canonical orders or receipts'; end if;
  raise notice 'PASS: expense and reconciliation facts, nondecreasing revision horizon, no read mutation';
end
$snapshot_test$;
rollback;
