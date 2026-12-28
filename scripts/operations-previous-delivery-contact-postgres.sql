begin;
alter table auth.users add column if not exists email text;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
do $test$
declare b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); a2 uuid:=gen_random_uuid(); dev uuid:=gen_random_uuid(); dev2 uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid(); sess uuid:=gen_random_uuid(); sess2 uuid:=gen_random_uuid(); ot uuid:=gen_random_uuid(); zone uuid:=gen_random_uuid(); contact uuid:=gen_random_uuid(); cust uuid:=gen_random_uuid(); stamp timestamptz:=now()-interval '10 minutes'; result jsonb;
begin
 insert into public.businesses(id,name) values(b,'Previous delivery QA');
 insert into public.shops(id,name) values(s,'Previous delivery QA');
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into auth.users(id) values(a),(a2),(cust);
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true),(gen_random_uuid(),s,a2,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(dev,s,'QA Device',a,true),(dev2,s,'QA Device 2',a2,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA Worker','fake',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values(bd,s,'OPEN',stamp,w,5);
 insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,device_id,started_at) values(sess,s,bd,w,dev,stamp);
 insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,device_id,started_at,ended_at) values(sess2,s,bd,w,dev2,stamp,stamp+interval '1 minute');
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Delivery','DELIVERY',1);
 insert into public.delivery_zones(id,shop_id,name,fee_minor,active,sort_order) values(zone,s,'QA Zone',2000,true,0);
 insert into public.customer_contacts(id,shop_id,normalized_phone,display_phone,name,latest_address,latest_zone_id,last_order_at) values(contact,s,'01012345678','01012345678','Mutable/Unverified name','Wrong address',zone,stamp);
 -- Public Menu profile with an unrelated unverified phone must never be exposed.
 update auth.users set email='menu-only@example.invalid',email_confirmed_at=now() where id=cust;
 insert into public.menu_customer_profiles(user_id,name,contact_number) values(cust,'Menu Only','01011111111');
 insert into public.menu_customer_saved_addresses(id,auth_user_id,address,building_number,latitude,longitude) values(gen_random_uuid(),cust,'Private online address','9',29,31);
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,customer_contact_id,customer_name_snapshot,normalized_phone_snapshot,address_snapshot,delivery_zone_id,delivery_zone_label_snapshot,configured_delivery_fee_minor,final_delivery_fee_minor,items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,snapshot_json)
 values(gen_random_uuid(),s,bd,1,'known-pos','POS','DONE',w,'QA Worker',ot,'Delivery','DELIVERY',contact,'Verified previous','01012345678','Actual prior address',zone,'QA Zone',2000,2000,94000,0,96000,stamp,stamp,1,'{"displayOrderLabel":"OLD-1"}');
 result:=public.lookup_operations_previous_delivery_contact_v1(a,dev,s,sess,w,bd,'01012345678');
 if result#>>'{contact,name}'<>'Verified previous' or result#>>'{contact,latestAddress}'<>'Actual prior address' or result#>'{contact,latestZoneId}'<>'null'::jsonb then raise exception 'Wrong previous contact %',result;end if;
 -- Simulate a clean device handover after previous POS history has persisted.
 update public.worker_sessions set ended_at=stamp+interval '2 minutes' where id=sess;
 insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,device_id,started_at) values(gen_random_uuid(),s,bd,w,dev2,stamp+interval '2 minutes') returning id into sess2;
 result:=public.lookup_operations_previous_delivery_contact_v1(a2,dev2,s,sess2,w,bd,'01012345678');
 if result#>>'{contact,latestAddress}'<>'Actual prior address' then raise exception 'Second device could not read canonical POS history';end if;
 begin perform public.lookup_operations_previous_delivery_contact_v1(a,dev,s,sess,w,bd,'01012345678');raise exception 'Old device session not fenced';exception when insufficient_privilege then null;end;
 update public.worker_sessions set ended_at=stamp+interval '3 minutes' where id=sess2;
 insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,device_id,started_at) values(gen_random_uuid(),s,bd,w,dev,stamp+interval '3 minutes') returning id into sess;
 result:=public.lookup_operations_previous_delivery_contact_v1(a,dev,s,sess,w,bd,'01011111111');
 if result->>'status'<>'NO_MATCH' or result::text like '%Private online%' then raise exception 'Menu-only account leaked';end if;
 begin perform public.lookup_operations_previous_delivery_contact_v1(gen_random_uuid(),dev,s,sess,w,bd,'01012345678');raise exception 'foreign auth bypass';exception when insufficient_privilege then null;end;
 begin perform public.lookup_operations_previous_delivery_contact_v1(a2,dev2,s,sess,w,bd,'01012345678');raise exception 'foreign session device bypass';exception when insufficient_privilege then null;end;
 begin perform public.lookup_operations_previous_delivery_contact_v1(a2,dev2,s,sess2,w,bd,'01012345678');raise exception 'ended worker bypass';exception when insufficient_privilege then null;end;
 if has_function_privilege('authenticated','public.lookup_operations_previous_delivery_contact_v1(uuid,uuid,uuid,uuid,uuid,uuid,text)','execute') or has_function_privilege('anon','public.lookup_operations_previous_delivery_contact_v1(uuid,uuid,uuid,uuid,uuid,uuid,text)','execute') then raise exception 'public RPC bypass';end if;
 begin perform public.lookup_operations_previous_delivery_contact_v1(a,dev,s,sess,w,bd,'01012');raise exception 'partial phone accepted';exception when invalid_parameter_value then null;end;
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,customer_contact_id,customer_name_snapshot,normalized_phone_snapshot,address_snapshot,delivery_zone_id,delivery_zone_label_snapshot,configured_delivery_fee_minor,final_delivery_fee_minor,items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,snapshot_json)
 values(gen_random_uuid(),s,bd,2,'other-pos','POS','DONE',w,'QA Worker',ot,'Delivery','DELIVERY',contact,'Other name','01012345678','Other prior address',zone,'QA Zone',2000,2000,94000,0,96000,stamp,stamp,1,'{"displayOrderLabel":"OLD-2"}');
 result:=public.lookup_operations_previous_delivery_contact_v1(a,dev,s,sess,w,bd,'01012345678');
 if result->>'status'<>'NO_MATCH' or result ? 'contact' then raise exception 'Ambiguous customer leaked %',result;end if;
 for i in 1..60 loop result:=public.lookup_operations_previous_delivery_contact_v1(a,dev,s,sess,w,bd,'01012345678');end loop;
 if result->>'status'<>'RATE_LIMITED' then raise exception 'Lookup rate not bounded';end if;
end $test$;
rollback;
