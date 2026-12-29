-- Disposable PostgreSQL only. Real canonical closing transition, independent ON scopes and owner/guest identity.
begin;
do $counter$
declare
 s uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); device_user uuid:=gen_random_uuid();
 d uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); day1 uuid:=gen_random_uuid(); day2 uuid:=gen_random_uuid();
 owner_a uuid:=gen_random_uuid(); owner_b uuid:=gen_random_uuid();
 r1 uuid:=gen_random_uuid(); r2 uuid:=gen_random_uuid(); r3 uuid:=gen_random_uuid();
 r4 uuid:=gen_random_uuid(); r5 uuid:=gen_random_uuid(); failed uuid:=gen_random_uuid();
 k1 uuid:=gen_random_uuid(); k2 uuid:=gen_random_uuid(); k3 uuid:=gen_random_uuid();
 k4 uuid:=gen_random_uuid(); k5 uuid:=gen_random_uuid(); kf uuid:=gen_random_uuid();
 event_id uuid:=gen_random_uuid(); started timestamptz; ended timestamptz;
 service_start timestamptz;
 first_receipt jsonb; next_receipt jsonb; old_scope text; new_scope text;
 envelope jsonb; plan jsonb; history jsonb; guest_status jsonb;
begin
 insert into public.businesses(id,name) values(b,'Daily online number QA');
 insert into public.shops(id,name) values(s,'Daily online number QA');
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into auth.users(id,email,email_confirmed_at) values
 (device_user,'device@example.invalid',now()),(owner_a,'a@example.invalid',now()),(owner_b,'b@example.invalid',now());
 insert into public.menu_customer_profiles(user_id,name,contact_number) values(owner_a,'Owner A','01012345678'),(owner_b,'Owner B','01012345678');
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,device_user,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'QA device',device_user,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA Worker','fake',true);
 -- Pre-open request becomes the next legitimate day's first customer-visible number.
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor,customer_auth_user_id)
 values(r1,s,k1,repeat('a',64),repeat('b',64),'PICKUP','CASH','Owner A','01012345678','[{"productName":"Burger A","quantity":1}]',100,owner_a);
 first_receipt:=public.read_tux_online_order_receipt_v2(r1,s,k1,repeat('a',64),owner_a);
 if first_receipt->>'orderNumber' is distinct from 'ON-1' then raise exception 'pre-open first number failed';end if;
 service_start:=((date_trunc('day',(clock_timestamp() at time zone 'Africa/Cairo')-interval '6 hours')+interval '6 hours') at time zone 'Africa/Cairo');
 started:=greatest(service_start,clock_timestamp()-interval '10 minutes');
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no)
 values(day1,s,'OPEN',started,w,0);
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor,customer_auth_user_id)
 values(r2,s,k2,repeat('a',64),repeat('b',64),'PICKUP','CASH','Owner B','[{"productName":"Burger B","quantity":1}]',200,owner_b);
 if public.read_tux_online_order_receipt_v2(r2,s,k2,repeat('a',64),owner_b)->>'orderNumber' is distinct from 'ON-2' then raise exception 'opening reset the pre-open sequence';end if;
 begin
  insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor)
  values(failed,s,kf,repeat('a',64),repeat('b',64),'PICKUP','CASH','Rollback','[{}]',100);
  raise exception 'rollback fixture' using errcode='P0002';
 exception when no_data_found then null;end;
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor)
 values(r3,s,k3,repeat('a',64),repeat('b',64),'PICKUP','CASH','Guest','[{}]',100);
 if public.read_tux_online_order_receipt_v1(r3,s,k3,repeat('a',64))->>'orderNumber' is distinct from 'ON-3' then raise exception 'transaction rollback consumed number';end if;
 if (select last_allocated_display_order_no from public.business_days where id=day1)<>0 then raise exception 'Online numbering changed POS counter';end if;
 select number_scope into old_scope from private.tux_online_order_public_tracking where request_id=r1;
 -- Actual canonical close event, not deleting or resetting tables.
 ended:=clock_timestamp();
 envelope:=jsonb_build_object('eventId',event_id,'shopId',s,'businessDayId',day1,'aggregateType','BUSINESS_DAY','aggregateId',day1,'idempotencyKey','daily-online-close','eventType','BUSINESS_DAY_CLOSED','payloadVersion',1,'payload',jsonb_build_object('eventType','BUSINESS_DAY_CLOSED'),'createdAt',ended);
 plan:=jsonb_build_object('eventId',event_id,'shopId',s,'idempotencyKey','daily-online-close','eventType','BUSINESS_DAY_CLOSED','mutations',jsonb_build_array(jsonb_build_object('table','business_days','mode','UPDATE','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',day1,'shop_id',s,'status','CLOSED','started_at',started,'started_by_worker_id',w,'ended_at',ended,'ended_by_worker_id',w,'last_allocated_display_order_no',0),'guard',jsonb_build_object('kind','STATE_RANK','column','status','incomingStatus','CLOSED','rank',jsonb_build_object('OPEN',0,'CLOSED',1)))));
 if public.ingest_tux_operations_materialization_v1(device_user,d,envelope,repeat('c',64),plan)<>'APPLIED'
 or public.ingest_tux_operations_materialization_v1(device_user,d,envelope,repeat('c',64),plan)<>'REPLAY' then raise exception 'Close/replay not accepted';end if;
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor,customer_auth_user_id)
 values(r4,s,k4,repeat('a',64),repeat('b',64),'PICKUP','CASH','Owner A','[{"productName":"Burger second day","quantity":1}]',200,owner_a);
 next_receipt:=public.read_tux_online_order_receipt_v2(r4,s,k4,repeat('a',64),owner_a);
 if next_receipt->>'orderNumber' is distinct from 'ON-1' or next_receipt->>'trackingToken'=first_receipt->>'trackingToken' then raise exception 'End Day did not safely reset ON numbering';end if;
 select number_scope into new_scope from private.tux_online_order_public_tracking where request_id=r4;
 if old_scope=new_scope then raise exception 'Repeated display number not separately scoped';end if;
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no)
 values(day2,s,'OPEN',clock_timestamp(),w,0);
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor)
 values(r5,s,k5,repeat('a',64),repeat('b',64),'PICKUP','CASH','Guest','[{}]',100);
 if public.read_tux_online_order_receipt_v1(r5,s,k5,repeat('a',64))->>'orderNumber' is distinct from 'ON-2' then raise exception 'next opening reset again';end if;
 if first_receipt is distinct from public.read_tux_online_order_receipt_v2(r1,s,k1,repeat('a',64),owner_a) then raise exception 'old idempotent retry identity changed';end if;
 guest_status:=public.read_tux_online_order_tracking_v1(first_receipt->>'trackingToken',repeat('d',64));
 if guest_status->>'orderNumber' is distinct from 'ON-1' or guest_status?'requestId' then raise exception 'guest reference/capability regression';end if;
 -- owner identifiers, not display numbers, resolve each distinct request.
 perform set_config('request.jwt.claim.sub',owner_a::text,true);
 if public.read_tux_menu_customer_order_tracking_v1('ON-1') is not null or public.read_tux_menu_customer_thermal_receipt_v1('ON-1') is not null then raise exception 'legacy ambiguity did not fail closed';end if;
 if public.read_tux_menu_customer_order_tracking_v2(r1)->>'requestId' is distinct from r1::text
 or public.read_tux_menu_customer_order_tracking_v2(r4)->>'requestId' is distinct from r4::text
 or public.read_tux_menu_customer_order_tracking_v2(r2) is not null then raise exception 'request-ID tracking ownership failed';end if;
 if public.read_tux_menu_customer_thermal_receipt_v2(r1) is not null then raise exception 'pending order returned receipt';end if;
 history:=public.read_tux_menu_customer_history_v1(null,null,20);
 if jsonb_array_length(history->'orders')<>2 or not exists(select 1 from jsonb_array_elements(history->'orders') x where x->>'requestId'=r1::text and x->>'orderNumber'='ON-1') or not exists(select 1 from jsonb_array_elements(history->'orders') x where x->>'requestId'=r4::text and x->>'orderNumber'='ON-1') then raise exception 'duplicate reference history lost identity';end if;
 perform set_config('request.jwt.claim.sub',owner_b::text,true);
 if public.read_tux_menu_customer_order_tracking_v2(r1) is not null or public.read_tux_menu_customer_thermal_receipt_v2(r1) is not null then raise exception 'same-phone outsider leaked order';end if;
 if has_function_privilege('anon','public.read_tux_menu_customer_order_tracking_v2(uuid)','execute') or has_function_privilege('service_role','public.read_tux_menu_customer_thermal_receipt_v2(uuid)','execute') or not has_function_privilege('authenticated','public.read_tux_menu_customer_thermal_receipt_v2(uuid)','execute') then raise exception 'owner RPC grants incorrect';end if;
 raise notice 'PASS daily online reference: pre-open, canonical close/replay, same-day reset, new opening continuity, rollback, stable old retry, POS independence, immutable owner IDs, guest token, outsider denial';
end
$counter$;
-- Deterministic Cairo cutoff, including a forgotten close and its later completion.
do $cutoff$
declare s uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); old_day uuid:=gen_random_uuid(); pre text; after_cutoff text;
begin
 insert into public.shops(id,name) values(s,'Cutoff scope QA');
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA worker','fake',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id)
 values(old_day,s,'OPEN','2026-12-27 15:00:00 Africa/Cairo'::timestamptz,w);
 pre:=private.tux_online_order_number_scope_v1(s,'2026-12-28 05:59:59 Africa/Cairo'::timestamptz);
 after_cutoff:=private.tux_online_order_number_scope_v1(s,'2026-12-28 06:00:00 Africa/Cairo'::timestamptz);
 if pre<>'2026-12-27:initial' or after_cutoff<>'2026-12-28:'||old_day::text then raise exception 'Cairo cutoff scope wrong: %, %',pre,after_cutoff;end if;
 -- Historical scope proof only: the canonical transition trigger still executes.
 update public.business_days set status='CLOSED',ended_at='2026-12-28 07:00:00 Africa/Cairo'::timestamptz,ended_by_worker_id=w where id=old_day;
 if private.tux_online_order_number_scope_v1(s,'2026-12-28 07:00:01 Africa/Cairo'::timestamptz)<>after_cutoff then raise exception 'Late close reset upcoming generation twice';end if;
 raise notice 'PASS Cairo 06:00 stale-day scope and late close preserve upcoming sequence';
end
$cutoff$;
rollback;
