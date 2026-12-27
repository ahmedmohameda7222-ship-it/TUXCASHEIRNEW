-- Real PostgreSQL, rollback only. Payment time (not receipt time) owns
-- historical account attribution, including deferred delivery settlement.
begin;
do $$
declare
 b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid(); w uuid:=gen_random_uuid();
 d uuid:=gen_random_uuid(); typ uuid:=gen_random_uuid(); delivery uuid:=gen_random_uuid(); zone uuid:=gen_random_uuid();
 method uuid:=gen_random_uuid(); first_method uuid:=gen_random_uuid(); first_pay uuid:=gen_random_uuid(); first_order uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); z uuid:=gen_random_uuid(); reason uuid:=gen_random_uuid();
 old_pay uuid:=gen_random_uuid(); old_order uuid:=gen_random_uuid(); new_pay uuid:=gen_random_uuid(); unknown_pay uuid:=gen_random_uuid(); unknown_order uuid:=gen_random_uuid(); unknown_refund uuid:=gen_random_uuid(); unknown_delivery uuid:=gen_random_uuid(); unknown_delivery_pay uuid:=gen_random_uuid();
 dp uuid:=gen_random_uuid(); delivery_order uuid:=gen_random_uuid(); refund uuid:=gen_random_uuid();
 o uuid; p uuid; n integer; at_time timestamptz; t0 timestamptz:=now()-interval '2 hours'; remapped timestamptz; r jsonb; snapshot jsonb;
begin
 insert into public.businesses(id,name) values(b,'Historical mapping QA');
 insert into public.shops(id,name,active) values(s,'Historical mapping QA',true);
 insert into public.business_shops values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'QA owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'One cashier','qa-fake',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values(d,s,'OPEN',t0-interval '2 hours',w);
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values(typ,s,'Pickup','TAKE_AWAY',0),(delivery,s,'Delivery','DELIVERY',1);
 insert into public.delivery_zones(id,shop_id,name,fee_minor,active,sort_order) values(zone,s,'QA zone',0,true,0);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(method,s,'InstaPay','DIGITAL',true,true,0);
 insert into public.finance_accounts(id,business_id,shop_id,account_type,name) values(a,b,s,'WALLET','Original account'),(z,b,s,'WALLET','New account');
 insert into public.payment_method_finance_accounts(business_id,shop_id,payment_method_id,finance_account_id,created_at,updated_at) values(b,s,method,a,t0,t0);
 r:=public.finance_link_payment_method_account_v1(e,s,method,a,1,'no-op');
 if r->>'ok' is distinct from 'true' then raise exception 'mapping no-op %',r;end if;
 if (select updated_at from public.payment_method_finance_accounts where business_id=b and shop_id=s and payment_method_id=method) is distinct from t0 then raise exception 'no-op destroyed effective time';end if;
 r:=public.finance_link_payment_method_account_v1(e,s,method,z,(r->>'version')::bigint,'remap');
 if r->>'ok' is distinct from 'true' then raise exception 'mapping remap %',r;end if;
 select updated_at into remapped from public.payment_method_finance_accounts where business_id=b and shop_id=s and payment_method_id=method;
 if remapped<=t0 then raise exception 'invalid mapping boundary';end if;
 -- Later old account archival does not erase the proven attribution.
 update public.finance_accounts set active=false where id=a;
 -- Three previously captured orders arrive after remapping: before, exact
 -- boundary, and before any provable mapping. A prior closure is immutable.
 update public.business_days set status='CLOSED',ended_at=remapped,ended_by_worker_id=w where id=d;
 select to_jsonb(d0) into snapshot from public.business_days d0 where id=d;
 for n in 1..3 loop
  o:=case n when 1 then old_order when 3 then unknown_order else gen_random_uuid() end;
  p:=case n when 1 then old_pay when 2 then new_pay else unknown_pay end;
  at_time:=case n when 1 then remapped-interval '1 microsecond' when 2 then remapped else t0-interval '1 minute' end;
  insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,
   order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,total_minor,created_at,updated_at,done_at)
  values(o,s,d,n,'qa-order-'||o::text,'POS','DONE',w,'One cashier',typ,'Pickup','TAKE_AWAY',10000,10000,at_time,at_time,at_time);
  insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,created_at,refund_allowed_snapshot)
  values(p,s,o,1,method,'InstaPay','DIGITAL',10000,at_time,true) on conflict do nothing;
  -- Same source must not apply a second money effect.
  insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,created_at,refund_allowed_snapshot)
  values(p,s,o,1,method,'InstaPay','DIGITAL',10000,at_time,true) on conflict do nothing;
 end loop;
 if (select count(*) from public.finance_movements where business_id=b and source_kind='PAYMENT' and source_id=old_pay::text and finance_account_id=a and amount_minor=10000)<>1 then raise exception 'late original payment lost or misattributed';end if;
 if (select count(*) from public.finance_movements where business_id=b and source_kind='PAYMENT' and source_id=new_pay::text and finance_account_id=z and amount_minor=10000)<>1 then raise exception 'exact new boundary misattributed';end if;
 if exists(select 1 from public.finance_movements where business_id=b and source_kind='PAYMENT' and source_id=unknown_pay::text) then raise exception 'invented pre-known historical account';end if;
 if snapshot is distinct from (select to_jsonb(d0) from public.business_days d0 where id=d) then raise exception 'closed day rewritten';end if;
 -- A refund always follows the immutable original SALE account, including an archived account.
 insert into public.admin_reason_codes(id,business_id,shop_id,reason_key,family,label,updated_by_employee_id) values(reason,b,s,'qa-refund','REFUND_RETURN','QA refund',e);
 insert into public.admin_order_refunds(id,business_id,shop_id,order_id,payment_id,amount_minor,reason_code_id,reason_code_key,reason_label_snapshot,reason_family_snapshot,reason_config_version,state,command_id,created_by_employee_id)
 values(refund,b,s,old_order,old_pay,2000,reason,'qa-refund','QA refund','REFUND_RETURN',1,'POSTED','qa-refund-command',e);
 if (select count(*) from public.finance_movements where business_id=b and source_kind='ADMIN_ORDER_REFUND' and source_id=refund::text and finance_account_id=a and amount_minor=-2000)<>1 then raise exception 'refund did not use original account';end if;
 insert into public.admin_order_refunds(id,business_id,shop_id,order_id,payment_id,amount_minor,reason_code_id,reason_code_key,reason_label_snapshot,reason_family_snapshot,reason_config_version,state,command_id,created_by_employee_id)
 values(unknown_refund,b,s,unknown_order,unknown_pay,1000,reason,'qa-refund','QA refund','REFUND_RETURN',1,'POSTED','qa-unresolved-refund',e);
 if exists(select 1 from public.finance_movements where source_kind='ADMIN_ORDER_REFUND' and source_id=unknown_refund::text) then raise exception 'Unmapped refund invented an account';end if;
 -- Deferred delivery captured before remap, first actually done before remap,
 -- but synchronized afterwards: only the historical settlement time books it.
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json) values(s,1,'{"snapshot":{"recipeLines":[],"modifiers":[]}}');
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,
  order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,customer_name_snapshot,normalized_phone_snapshot,address_snapshot,
  delivery_zone_id,delivery_zone_label_snapshot,items_subtotal_minor,total_minor,created_at,updated_at,configuration_version,dispatched_at)
 values(delivery_order,s,d,4,'qa-delivery','POS','ACTIVE',w,'One cashier',delivery,'Delivery','DELIVERY','QA customer','201000000000','QA address',zone,'QA zone',7000,7000,t0+interval '1 minute',t0+interval '2 minutes',1,t0+interval '2 minutes');
 insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,created_at,refund_allowed_snapshot)
 values(dp,s,delivery_order,1,method,'InstaPay','DIGITAL',7000,t0+interval '1 minute',true);
 if exists(select 1 from public.finance_movements where source_kind='PAYMENT' and source_id=dp::text) then raise exception 'dispatch collected money early';end if;
 update public.orders set status='DONE',done_at=remapped-interval '1 microsecond',updated_at=remapped-interval '1 microsecond',operational_revision=1 where id=delivery_order;
 if (select count(*) from public.finance_movements where business_id=b and source_kind='PAYMENT' and source_id=dp::text and finance_account_id=a and amount_minor=7000)<>1 then raise exception 'late delivery settlement wrong account';end if;
 update public.orders set status='ACTIVE',done_at=null,updated_at=remapped,operational_revision=2 where id=delivery_order;
 update public.orders set status='DONE',done_at=remapped+interval '1 second',updated_at=remapped+interval '1 second',operational_revision=3 where id=delivery_order;
 if (select count(*) from private.delivery_payment_settlement_effects where payment_id=dp and finance_account_id=a)<>3 or (select sum(amount_minor) from private.delivery_payment_settlement_effects where payment_id=dp)<>7000 then raise exception 'delivery undo/redo switched account or duplicated';end if;
 -- If the original deferred settlement was unresolved, Undo/re-Done after
 -- a new mapping must never guess an earlier account.
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,
  order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,customer_name_snapshot,normalized_phone_snapshot,address_snapshot,
  delivery_zone_id,delivery_zone_label_snapshot,items_subtotal_minor,total_minor,created_at,updated_at,configuration_version,dispatched_at)
 values(unknown_delivery,s,d,6,'qa-unknown-delivery','POS','ACTIVE',w,'One cashier',delivery,'Delivery','DELIVERY','QA customer','201000000000','QA address',zone,'QA zone',4000,4000,t0-interval '3 minutes',t0-interval '2 minutes',1,t0-interval '2 minutes');
 insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,created_at,refund_allowed_snapshot)
 values(unknown_delivery_pay,s,unknown_delivery,1,method,'InstaPay','DIGITAL',4000,t0-interval '3 minutes',true);
 update public.orders set status='DONE',done_at=t0-interval '1 minute',updated_at=t0-interval '1 minute',operational_revision=1 where id=unknown_delivery;
 update public.orders set status='ACTIVE',done_at=null,updated_at=remapped,operational_revision=2 where id=unknown_delivery;
 update public.orders set status='DONE',done_at=remapped+interval '1 second',updated_at=remapped+interval '1 second',operational_revision=3 where id=unknown_delivery;
 if exists(select 1 from private.delivery_payment_settlement_effects where payment_id=unknown_delivery_pay) or not exists(select 1 from private.delivery_finance_recognition_attempts where payment_id=unknown_delivery_pay and finance_account_id is null) then raise exception 'Unknown deferred redo guessed a later account';end if;
 -- A first mapping created late inside the transaction cannot credit an
 -- earlier payment just because its DEFAULT now() was the transaction start.
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(first_method,s,'First link','DIGITAL',true,true,1);
 r:=public.finance_link_payment_method_account_v1(e,s,first_method,z,0,'first-late-link');
 if r->>'ok' is distinct from 'true' or (select updated_at from public.payment_method_finance_accounts where business_id=b and shop_id=s and payment_method_id=first_method)<=now() then raise exception 'First link used transaction-time clock %',r;end if;
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,total_minor,created_at,updated_at,done_at)
 values(first_order,s,d,5,'qa-first-link','POS','DONE',w,'One cashier',typ,'Pickup','TAKE_AWAY',3000,3000,now(),now(),now());
 insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,created_at,refund_allowed_snapshot)
 values(first_pay,s,first_order,1,first_method,'First link','DIGITAL',3000,now(),true);
 if exists(select 1 from public.finance_movements where source_kind='PAYMENT' and source_id=first_pay::text) then raise exception 'First mapping retroactively applied';end if;
 r:=public.finance_workspace_v1(e,s);
 if r#>>'{unresolvedFinanceEffects,paymentCount}' is distinct from '3' or r#>>'{unresolvedFinanceEffects,paymentMinor}' is distinct from '17000' or r#>>'{unresolvedFinanceEffects,refundCount}' is distinct from '1' or r#>>'{unresolvedFinanceEffects,refundMinor}' is distinct from '1000' then raise exception 'unresolved historical source not visible %',r;end if;
 if (select sum(amount_minor) from public.finance_movements where business_id=b and finance_account_id=a)<>15000 or (select sum(amount_minor) from public.finance_movements where business_id=b and finance_account_id=z)<>10000 then raise exception 'tracked account ledger totals wrong';end if;
 if has_table_privilege('authenticated','private.finance_payment_mapping_history','SELECT') or has_function_privilege('service_role','private.finance_account_at_event_v1(uuid,uuid,uuid,timestamptz)','EXECUTE') then raise exception 'mapping history privilege leak';end if;
 raise notice 'PASS original 10000 - refund 2000 + deferred 7000=15000, new 10000, unresolved 17000 payment + 1000 refund; immutable closed day and unique sources';
end $$;
rollback;
