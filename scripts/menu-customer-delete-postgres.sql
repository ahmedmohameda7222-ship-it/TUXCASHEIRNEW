-- Disposable native PostgreSQL test, real application SQL with provider schema fixture.
begin;
-- The standard smoke harness only provides auth.users(id). Real Auth already
-- owns these provider columns and sessions, so fixture-only stand-ins roll back.
alter table auth.users add column if not exists email text;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
create table if not exists auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id) on delete cascade,created_at timestamptz not null);
do $test$
declare category_id_v uuid:=gen_random_uuid(); product_id_v uuid:=gen_random_uuid(); option_id_v uuid:=gen_random_uuid(); removal jsonb; bundle jsonb; u uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); staff uuid:=gen_random_uuid(); old_session uuid:=gen_random_uuid(); fresh uuid:=gen_random_uuid(); other_session uuid:=gen_random_uuid(); staff_session uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); r uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); token text; proof text:=repeat('a',64); result jsonb; stamp timestamptz:=clock_timestamp(); begin
 insert into auth.users(id,email,email_confirmed_at) values(u,'deleted@example.invalid',stamp),(outsider,'other@example.invalid',stamp),(staff,'staff@example.invalid',stamp);
 insert into auth.sessions(id,user_id,created_at) values(old_session,u,stamp-interval '1 hour'),(other_session,outsider,stamp-interval '1 hour'),(staff_session,staff,stamp-interval '1 hour');
 insert into public.menu_customer_profiles(user_id,name,contact_number) values(u,'Delete me','01012345678'),(outsider,'Keep me','01012345679'),(staff,'Staff test','01012345680');
 insert into public.menu_customer_saved_addresses(id,auth_user_id,address,building_number,apartment_number,landmark,latitude,longitude) values(a,u,'Delete Street','5','6','Private landmark',30,31);
 insert into public.shops(id,name) values(s,'Account deletion QA');
 -- Combined release: the customer's immutable customization is a legitimate
 -- historical food choice, not private free text to be deleted.
 insert into public.menu_categories(id,shop_id,name,slug,sort_order,active) values(category_id_v,s,'QA Burger','qa-burger',0,true);
 insert into public.products(id,shop_id,category_id,name,slug,price_minor,active,sold_out,is_combo,sort_order) values(product_id_v,s,category_id_v,'QA Burger','qa-burger',94000,true,false,false,0);
 removal:=jsonb_build_array(jsonb_build_object('id',option_id_v,'label','Onion','inventoryItemId',null));
 bundle:=private.build_admin_catalog_bundle_v1(s,1,now());
 select jsonb_set(bundle,'{snapshot,products}',jsonb_agg(case when value->>'id'=product_id_v::text then value||jsonb_build_object('removableIngredients',removal) else value end order by ord)) into bundle from jsonb_array_elements(bundle#>'{snapshot,products}') with ordinality as a(value,ord);
 perform private.validate_admin_catalog_bundle_v1(s,bundle);
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json,published_at) values(s,1,bundle,now());
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,staff,'OPERATIONS_DEVICE',false);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'QA',staff,false);
 if has_function_privilege('authenticated','public.prepare_tux_menu_customer_deletion_v1(uuid,uuid,text)','execute') or has_function_privilege('anon','public.complete_tux_menu_customer_deletion_v1(uuid,uuid,text,text)','execute') then raise exception 'Deletion RPC public';end if;
 begin perform public.prepare_tux_menu_customer_deletion_v1(staff,staff_session,repeat('b',64));raise exception 'Staff deletion allowed';exception when insufficient_privilege then null;end;
 result:=public.prepare_tux_menu_customer_deletion_v1(u,old_session,proof);
 if result->>'status'<>'PREPARED' then raise exception 'No challenge';end if;
 insert into auth.sessions(id,user_id,created_at) values(fresh,u,clock_timestamp());
 begin perform public.complete_tux_menu_customer_deletion_v1(u,old_session,proof,'password');raise exception 'Old session accepted';exception when insufficient_privilege then null;end;
 begin perform public.complete_tux_menu_customer_deletion_v1(outsider,other_session,proof,'password');raise exception 'Foreign subject accepted';exception when insufficient_privilege then null;end;
 begin perform public.complete_tux_menu_customer_deletion_v1(u,fresh,proof,'recovery');raise exception 'Recovery-only method accepted';exception when insufficient_privilege then null;end;
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor,requested_total_minor,payment_allocations,customer_auth_user_id,order_note) values(p,s,gen_random_uuid(),repeat('c',64),repeat('d',64),'PICKUP','CASH','Delete me','01012345678',jsonb_build_array(jsonb_build_object('productId',product_id_v,'productName','Burger','quantity',1,'itemNote','private note','removedIngredients',removal)),94000,94000,'[{"method":"CASH","amountMinor":94000}]',u,'Phonenumber 01012345678');
 token:=(public.read_tux_online_order_receipt_v2(p,s,(select idempotency_key from public.online_order_requests where id=p),repeat('c',64),u))->>'trackingToken';
 result:=public.complete_tux_menu_customer_deletion_v1(u,fresh,proof,'password');if result->>'status'<>'ORDER_IN_PROGRESS' then raise exception 'Pending order did not block deletion';end if;
 if not exists(select 1 from auth.users where id=u) then raise exception 'Account erased while pending';end if;
 update public.online_order_requests set status='REJECTED',rejection_reason='Private text',resolved_at=now() where id=p;
 begin update public.online_order_requests set customer_account_deleted_at=now() where id=p;raise exception 'Generic SQL redaction allowed';exception when insufficient_privilege then null;end;
 result:=public.complete_tux_menu_customer_deletion_v1(u,fresh,proof,'password');if result->>'status'<>'DELETED' then raise exception 'Deletion failed';end if;
 if exists(select 1 from auth.users where id=u) or exists(select 1 from auth.sessions where user_id=u) or exists(select 1 from public.menu_customer_profiles where user_id=u) or exists(select 1 from public.menu_customer_saved_addresses where auth_user_id=u) then raise exception 'Personal account facts survived';end if;
 if not exists(select 1 from auth.users where id=outsider) or not exists(select 1 from public.menu_customer_profiles where user_id=outsider) then raise exception 'Outsider removed';end if;
 if not exists(select 1 from public.online_order_requests where id=p and status='REJECTED' and customer_auth_user_id is null and customer_name='Deleted customer' and normalized_phone is null and order_note is null and customer_account_deleted_at is not null and requested_total_minor=94000 and payment_allocations='[{"method":"CASH","amountMinor":94000}]') then raise exception 'Economic request changed or identity retained';end if;
 if (select trusted_items#>'{0,removedIngredients}' from public.online_order_requests where id=p) is distinct from removal or (select trusted_items#>'{0,itemNote}' from public.online_order_requests where id=p) is not null then raise exception 'Deletion changed legitimate customization or retained private item note';end if;
 if public.read_tux_online_order_tracking_v1(token,repeat('e',64)) is not null then raise exception 'Deleted tracking token survived';end if;
 if public.read_tux_online_order_receipt_v1(p,s,(select idempotency_key from public.online_order_requests where id=p),repeat('c',64)) is not null then raise exception 'Deleted receipt converted to guest';end if;
 if public.read_tux_menu_customer_deletion_status_v1(proof)->>'status'<>'DELETED' then raise exception 'Lost ACK receipt missing';end if;
 if public.read_tux_menu_customer_deletion_status_v1(repeat('f',64))->>'status'<>'UNKNOWN' then raise exception 'Outsider status';end if;
 perform set_config('request.jwt.claim.sub',u::text,true);if private.menu_customer_has_verified_email_v1() then raise exception 'Stale JWT can access customer';end if;
 raise notice 'PASS verified customer only; fresh session; pending guard; exact redaction; cascades; stale token/guest replay revoked; lost ACK; economic facts and removal snapshot; other customer and staff untouched';
end $test$;
rollback;
-- Additional preexisting accepted order: even Done cannot be deleted while undo is available.
begin;
alter table auth.users add column if not exists email text;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
create table if not exists auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id) on delete cascade,created_at timestamptz not null);
do $accepted$
declare u uuid:=gen_random_uuid(); device_user uuid:=gen_random_uuid(); original uuid:=gen_random_uuid(); fresh uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid(); ot uuid:=gen_random_uuid(); r uuid:=gen_random_uuid(); o uuid; stamp timestamptz:=now()-interval '10 minutes'; proof text:=repeat('b',64); result jsonb; order_before jsonb; begin
 insert into auth.users(id,email,email_confirmed_at) values(u,'accepted@example.invalid',now()),(device_user,'device@example.invalid',now());
 insert into auth.sessions(id,user_id,created_at) values(original,u,stamp);
 insert into public.menu_customer_profiles(user_id,name,contact_number) values(u,'Historic customer','01012345678');
 insert into public.shops(id,name) values(s,'Accepted QA');insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,device_user,'OPERATIONS_DEVICE',true);insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'QA Device',device_user,true);insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA Worker','fake',true);insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values(bd,s,'OPEN',stamp,w,1);insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take Away','TAKE_AWAY',0);
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor,customer_auth_user_id) values(r,s,gen_random_uuid(),repeat('a',64),repeat('b',64),'PICKUP','CASH','Historic customer','01012345678','[{}]',94000,u);
 o:=(public.claim_tux_online_order_request_v3(device_user,d,r)->>'processingOrderId')::uuid;
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,snapshot_json) values(o,s,bd,1,r::text,'ONLINE','ACTIVE',w,'QA Worker',ot,'Take Away','TAKE_AWAY',94000,0,94000,stamp,stamp,0,'{}');
 perform public.prepare_tux_menu_customer_deletion_v1(u,original,proof);insert into auth.sessions(id,user_id,created_at) values(fresh,u,clock_timestamp());
 if public.complete_tux_menu_customer_deletion_v1(u,fresh,proof,'oauth')->>'status'<>'ORDER_IN_PROGRESS' then raise exception 'Active accepted order deletion allowed';end if;
 -- Existing legacy direct terminal materialization uses ready timestamp before Done.
 update public.orders set status='DONE',done_at=stamp+interval '2 minutes',operational_revision=1,snapshot_json='{"lifecycle":{"readyForPickupAt":"2026-12-27T15:00:00Z"}}' where id=o;
 if public.complete_tux_menu_customer_deletion_v1(u,fresh,proof,'oauth')->>'status'<>'ORDER_IN_PROGRESS' then raise exception 'Open-day Done account deletion allowed';end if;
 update public.business_days set status='CLOSED',ended_at=stamp+interval '3 minutes',ended_by_worker_id=w where id=bd;
 select to_jsonb(x) into order_before from public.orders x where id=o;
 result:=public.complete_tux_menu_customer_deletion_v1(u,fresh,proof,'oauth');if result->>'status'<>'DELETED' then raise exception 'Closed-day completed account deletion failed';end if;
 if (select to_jsonb(x) from public.orders x where id=o) is distinct from order_before then raise exception 'Historic canonical order rewritten';end if;
 if not exists(select 1 from public.online_order_requests where id=r and accepted_order_id=o and status='ACCEPTED' and customer_account_deleted_at is not null and customer_auth_user_id is null) then raise exception 'Accepted order linkage damaged';end if;
 raise notice 'PASS accepted ACTIVE, undo-capable DONE/open day blocked; closed day success and canonical historical order byte-preserved';
end $accepted$;
rollback;
