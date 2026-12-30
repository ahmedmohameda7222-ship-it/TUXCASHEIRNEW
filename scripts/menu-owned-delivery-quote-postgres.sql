begin;
do $$
declare b uuid:=gen_random_uuid();s uuid:=gen_random_uuid();e uuid:=gen_random_uuid();u uuid:=gen_random_uuid();a uuid:=gen_random_uuid();z uuid;manual uuid;overlap uuid;r jsonb;v bigint;request_id uuid:=gen_random_uuid();
 boundary jsonb:='{"kind":"POLYGON","points":[{"latitude":30,"longitude":31},{"latitude":30.02,"longitude":31},{"latitude":30,"longitude":31.02}]}';snapshot jsonb;
begin
 if not private.valid_delivery_polygon_v1(boundary) then raise exception 'valid triangle rejected';end if;
 if private.valid_delivery_polygon_v1('{"kind":"POLYGON","points":[{"latitude":0,"longitude":0},{"latitude":1,"longitude":1},{"latitude":0,"longitude":1},{"latitude":1,"longitude":0}]}') then raise exception 'self crossing accepted';end if;
 insert into public.businesses(id,name) values(b,'Polygon QA');
 insert into public.shops(id,name,active) values(s,'Polygon QA',true);
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'Owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json,published_at)
 values(s,1,jsonb_build_object('snapshot',jsonb_build_object('shopId',s,'version',1,'updatedAt',now(),'deliveryZones','[]'::jsonb)),now());
 r:=public.manage_admin_delivery_zone_v3(e,s,null,null,'Polygon',3000,true,false,boundary);
 if r->>'ok'<>'true' then raise exception 'polygon write failed %',r;end if;z:=(r->>'zoneId')::uuid;
 r:=public.manage_admin_delivery_zone_v3(e,s,null,null,'Manual',2500,true,false,null);
 if r->>'ok'<>'true' then raise exception 'manual write failed';end if;manual:=(r->>'zoneId')::uuid;v:=(r->>'configurationVersion')::bigint;
 r:=public.manage_admin_delivery_zone_v3(e,s,null,null,'Overlap',3100,true,false,boundary);
 if r->>'ok'<>'true' then raise exception 'overlap write failed';end if;overlap:=(r->>'zoneId')::uuid;v:=(r->>'configurationVersion')::bigint;
 if (select boundary_json from public.delivery_zones where id=manual) is not null then raise exception 'manual zone is geographic';end if;
 if (select boundary_json from public.delivery_zones where id=z) is distinct from boundary then raise exception 'polygon not persisted';end if;
 insert into auth.users(id,email,email_confirmed_at) values(u,'qa@example.test',now()); insert into public.menu_customer_profiles(user_id,name,contact_number) values(u,'QA','01012345678');
 insert into public.menu_customer_saved_addresses(id,auth_user_id,address,building_number,latitude,longitude) values(a,u,'Street','1',30.005,31.005);
 snapshot:=jsonb_build_object('deliveryAddressId',a,'deliveryAddressRevision',1,'zoneVersion',1,'configurationVersion',v);
 -- Default closed even for fully valid saved address and quote; never disable a trigger.
 if public.read_tux_public_delivery_release_v1(s) then raise exception 'delivery default opened';end if;
 if has_function_privilege('anon','public.set_admin_public_delivery_release_v1(uuid,uuid,bigint,boolean)','EXECUTE') or has_function_privilege('authenticated','public.set_admin_public_delivery_release_v1(uuid,uuid,bigint,boolean)','EXECUTE') then raise exception 'untrusted gate writer';end if;
 begin
 insert into public.online_order_requests(id,shop_id,requested_shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,customer_auth_user_id,delivery_address,delivery_latitude,delivery_longitude,delivery_zone_id,delivery_zone_name,delivery_fee_minor,delivery_minimum_order_minor,delivery_fallback_used,delivery_routing_snapshot,requested_total_minor,payment_allocations,trusted_items,items_subtotal_minor)
 values(request_id,s,s,gen_random_uuid(),repeat('a',64),repeat('b',64),'DELIVERY','CASH','QA','01012345678',u,'Street, Building 1',30.005,31.005,z,'Polygon',3000,0,false,snapshot,8000,'[{"method":"CASH","amountMinor":8000}]','[{}]',5000);
 raise exception 'closed gate inserted'; exception when raise_exception then if sqlerrm<>'TUX_PUBLIC_DELIVERY_TEMPORARILY_DISABLED' then raise;end if;end;
 r:=public.set_admin_public_delivery_release_v1(e,s,0,true);
 if r->>'ok'<>'true' or (r->>'version')::bigint<>1 or not public.read_tux_public_delivery_release_v1(s) then raise exception 'gate did not open';end if;
 r:=public.set_admin_public_delivery_release_v1(e,s,0,false);
 if r->>'code' is distinct from 'stale_public_delivery_release' then raise exception 'stale close accepted';end if;
 insert into public.online_order_requests(id,shop_id,requested_shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,customer_auth_user_id,delivery_address,delivery_latitude,delivery_longitude,delivery_zone_id,delivery_zone_name,delivery_fee_minor,delivery_minimum_order_minor,delivery_fallback_used,delivery_routing_snapshot,requested_total_minor,payment_allocations,trusted_items,items_subtotal_minor)
 values(request_id,s,s,gen_random_uuid(),repeat('a',64),repeat('b',64),'DELIVERY','CASH','QA','01012345678',u,'Street, Building 1',30.005,31.005,z,'Polygon',3000,0,false,snapshot,8000,'[{"method":"CASH","amountMinor":8000}]','[{}]',5000);
 begin
  insert into public.online_order_requests(id,shop_id,requested_shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,customer_auth_user_id,delivery_address,delivery_latitude,delivery_longitude,delivery_zone_id,delivery_zone_name,delivery_fee_minor,delivery_minimum_order_minor,delivery_fallback_used,delivery_routing_snapshot,requested_total_minor,payment_allocations,trusted_items,items_subtotal_minor)
  values(gen_random_uuid(),s,s,gen_random_uuid(),repeat('a',64),repeat('b',64),'DELIVERY','CASH','QA','01012345678',u,'Street, Building 1',30.005,31.005,overlap,'Overlap',3100,0,false,snapshot,8100,'[{"method":"CASH","amountMinor":8100}]','[{}]',5000);
  raise exception 'lower precedence overlap inserted';exception when raise_exception then if sqlerrm<>'TUX_DELIVERY_QUOTE_CHANGED' then raise;end if;end;
 begin update public.online_order_requests set delivery_fee_minor=9999 where id=request_id;raise exception 'unexpected mutation';exception when raise_exception then if sqlerrm<>'TUX_DELIVERY_QUOTE_CHANGED' then raise;end if;end;
 begin
  insert into public.online_order_requests(id,shop_id,requested_shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,customer_auth_user_id,delivery_address,delivery_latitude,delivery_longitude,delivery_zone_id,delivery_zone_name,delivery_fee_minor,delivery_minimum_order_minor,delivery_fallback_used,delivery_routing_snapshot,requested_total_minor,payment_allocations,trusted_items,items_subtotal_minor)
  values(gen_random_uuid(),s,s,gen_random_uuid(),repeat('a',64),repeat('b',64),'DELIVERY','CASH','QA','01012345678',u,'Street, Building 1',30.005,31.005,manual,'Manual',2500,0,false,snapshot,8000,'[{"method":"CASH","amountMinor":8000}]','[{}]',5000);
  raise exception 'manual zone inserted';exception when raise_exception then if sqlerrm<>'TUX_DELIVERY_QUOTE_CHANGED' then raise;end if;end;
 begin
  insert into public.online_order_requests(id,shop_id,requested_shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,customer_auth_user_id,delivery_address,delivery_latitude,delivery_longitude,delivery_zone_id,delivery_zone_name,delivery_fee_minor,delivery_minimum_order_minor,delivery_fallback_used,delivery_routing_snapshot,requested_total_minor,payment_allocations,trusted_items,items_subtotal_minor)
  values(gen_random_uuid(),s,s,gen_random_uuid(),repeat('a',64),repeat('b',64),'DELIVERY','CASH','QA','01012345678',u,'Street, Building 1',30.08,31.08,z,'Polygon',3000,0,false,snapshot,8000,'[{"method":"CASH","amountMinor":8000}]','[{}]',5000);
  raise exception 'out of polygon inserted';exception when raise_exception then if sqlerrm<>'TUX_DELIVERY_QUOTE_CHANGED' then raise;end if;end;
 begin
  insert into public.online_order_requests(id,shop_id,requested_shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,customer_auth_user_id,delivery_address,delivery_latitude,delivery_longitude,delivery_zone_id,delivery_zone_name,delivery_fee_minor,delivery_minimum_order_minor,delivery_fallback_used,delivery_routing_snapshot,requested_total_minor,payment_allocations,trusted_items,items_subtotal_minor)
  values(gen_random_uuid(),s,s,gen_random_uuid(),repeat('a',64),repeat('b',64),'DELIVERY','CASH','QA','01012345678',u,'Street, Building 1',30.005,31.005,z,'Polygon',3000,0,false,jsonb_set(snapshot,'{deliveryAddressId}',to_jsonb(gen_random_uuid())),8000,'[{"method":"CASH","amountMinor":8000}]','[{}]',5000);
  raise exception 'wrong address owner inserted';exception when raise_exception then if sqlerrm<>'TUX_DELIVERY_QUOTE_CHANGED' then raise;end if;end;
 begin
  insert into public.online_order_requests(id,shop_id,requested_shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,customer_auth_user_id,delivery_address,delivery_latitude,delivery_longitude,delivery_zone_id,delivery_zone_name,delivery_fee_minor,delivery_minimum_order_minor,delivery_fallback_used,delivery_routing_snapshot,requested_total_minor,payment_allocations,trusted_items,items_subtotal_minor)
  values(gen_random_uuid(),s,s,gen_random_uuid(),repeat('a',64),repeat('b',64),'DELIVERY','CASH','QA','01012345678',u,'Street, Building 1',30.005,31.005,z,'Polygon',3000,0,false,jsonb_set(snapshot,'{deliveryAddressRevision}','2'),8000,'[{"method":"CASH","amountMinor":8000}]','[{}]',5000);
  raise exception 'stale address revision inserted';exception when raise_exception then if sqlerrm<>'TUX_DELIVERY_QUOTE_CHANGED' then raise;end if;end;
 r:=public.manage_admin_delivery_zone_v3(e,s,z,1,'Polygon',4000,true,false,boundary);
 if r->>'ok'<>'true' then raise exception 'update failed';end if;
 begin
  insert into public.online_order_requests(id,shop_id,requested_shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,customer_auth_user_id,delivery_address,delivery_latitude,delivery_longitude,delivery_zone_id,delivery_zone_name,delivery_fee_minor,delivery_minimum_order_minor,delivery_fallback_used,delivery_routing_snapshot,requested_total_minor,payment_allocations,trusted_items,items_subtotal_minor)
  values(gen_random_uuid(),s,s,gen_random_uuid(),repeat('a',64),repeat('b',64),'DELIVERY','CASH','QA','01012345678',u,'Street, Building 1',30.005,31.005,z,'Polygon',3000,0,false,snapshot,8000,'[{"method":"CASH","amountMinor":8000}]','[{}]',5000);
  raise exception 'stale quote inserted';exception when raise_exception then if sqlerrm<>'TUX_DELIVERY_QUOTE_CHANGED' then raise;end if;end;
 r:=public.set_admin_public_delivery_release_v1(e,s,1,false);
 if r->>'ok'<>'true' or public.read_tux_public_delivery_release_v1(s) then raise exception 'gate did not close';end if;
 if not exists(select 1 from public.online_order_requests where id=request_id) then raise exception 'historical request deleted';end if;
 -- Rolling/native compatibility: omitted geometry invokes v2. A stale
 -- old client cannot overwrite geometry, while v3 explicit null removes it.
 r:=public.manage_admin_delivery_zone_v2(e,s,z,1,'Stale native',5000,true,false);
 if r->>'code' is distinct from 'stale_delivery_zone_version' then raise exception 'stale native update succeeded';end if;
 r:=public.manage_admin_delivery_zone_v2(e,s,z,2,'Native fee update',5000,false,false);
 if r->>'ok' is distinct from 'true' or (select boundary_json from public.delivery_zones where id=z) is distinct from boundary or (select fee_minor from public.delivery_zones where id=z)<>5000 or (select active from public.delivery_zones where id=z) then raise exception 'native update lost geometry or state %',r;end if;
 r:=public.manage_admin_delivery_zone_v3(e,s,z,3,'Manual converted',5000,true,false,null);
 if r->>'ok' is distinct from 'true' or (select boundary_json from public.delivery_zones where id=z) is not null then raise exception 'explicit null did not remove geometry %',r;end if;
end $$;
rollback;
