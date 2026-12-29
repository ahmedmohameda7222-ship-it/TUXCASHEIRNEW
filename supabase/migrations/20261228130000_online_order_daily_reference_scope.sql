-- Online receipt numbers are display references, never order identity.
-- Canonical End Day and the Cairo 06:00 service-date provide the scope.
-- Existing immutable references and guest capabilities are retained.
begin;
lock table public.online_order_requests in share row exclusive mode;
lock table public.business_days in share row exclusive mode;

create function private.tux_online_order_number_scope_v1(p_shop uuid,p_at timestamptz)
returns text language plpgsql volatile strict set search_path=pg_catalog,public,private as $$
declare v_day uuid; v_started timestamptz; v_predecessor uuid;
begin
 -- A request can precede opening the next operational day. The last closed
 -- day identifies that next generation; opening does not reset it again.
 select d.id,d.started_at into v_day,v_started from public.business_days d
 where d.shop_id=p_shop and d.started_at<=p_at
 and (d.ended_at is null or d.ended_at>p_at)
 order by d.started_at desc,d.id desc limit 1;
 if v_day is not null and private.business_day_requires_recovery_v1(v_started,p_at) then
   -- Customer requests after the cutoff belong to the upcoming generation,
   -- even while staff still need to close the stale day.
   v_predecessor:=v_day;
 else
   select d.id into v_predecessor from public.business_days d
   where d.shop_id=p_shop and d.status='CLOSED' and d.ended_at<=p_at
   order by d.ended_at desc,d.id desc limit 1;
 end if;
 return to_char(((p_at at time zone 'Africa/Cairo')-interval '6 hours')::date,'YYYY-MM-DD')
   || ':' || coalesce(v_predecessor::text,'initial');
end $$;
revoke all on function private.tux_online_order_number_scope_v1(uuid,timestamptz) from public,anon,authenticated,service_role;

alter table private.tux_online_order_public_tracking add column number_scope text;
update private.tux_online_order_public_tracking t set number_scope=private.tux_online_order_number_scope_v1(t.shop_id,r.created_at)
 from public.online_order_requests r where r.id=t.request_id;
alter table private.tux_online_order_public_tracking alter column number_scope set not null;
alter table private.tux_online_order_public_tracking
 add constraint tux_online_number_scope_format check(number_scope ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}:(initial|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');
alter table private.tux_online_order_public_tracking drop constraint tux_online_order_public_tracking_shop_id_order_number_key;
alter table private.tux_online_order_public_tracking
 add constraint tux_online_order_number_in_scope_unique unique(shop_id,number_scope,order_number);
create index tux_online_tracking_shop_display_number on private.tux_online_order_public_tracking(shop_id,order_number);
-- Existing numbers are not renumbered, including not-yet-reviewed orders.
-- Seed the maximum for every historical generation instead of starting in
-- the middle of today's open sequence. The old lifetime table remains intact.
create table private.tux_online_order_daily_counters (
 shop_id uuid not null references public.shops(id),
 number_scope text not null,
 last_number bigint not null check(last_number>0),
 primary key(shop_id,number_scope)
);
alter table private.tux_online_order_daily_counters enable row level security;
revoke all on private.tux_online_order_daily_counters from public,anon,authenticated,service_role;
insert into private.tux_online_order_daily_counters(shop_id,number_scope,last_number)
 select shop_id,number_scope,max(order_number)
 from private.tux_online_order_public_tracking group by shop_id,number_scope;

create or replace function private.allocate_tux_online_order_tracking_v1(p_request uuid,p_shop uuid) returns void
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_number bigint; v_scope text;
begin
 if current_setting('transaction_isolation') <> 'read committed' then
  raise exception 'TUX_ONLINE_NUMBER_UNSUPPORTED_ISOLATION';end if;
 -- Use the exact canonical Business Day transition fence. A request
 -- waiting for a close sees the newly committed generation, while a
 -- request holding this lock commits before the close can proceed.
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||p_shop::text,0));
 v_scope:=private.tux_online_order_number_scope_v1(p_shop,clock_timestamp());
 insert into private.tux_online_order_daily_counters(shop_id,number_scope,last_number)
 values(p_shop,v_scope,1)
 on conflict(shop_id,number_scope) do update set last_number=private.tux_online_order_daily_counters.last_number+1
 returning last_number into v_number;
 insert into private.tux_online_order_public_tracking(request_id,shop_id,order_number,tracking_token,number_scope)
 values(p_request,p_shop,v_number,encode(extensions.gen_random_bytes(32),'hex'),v_scope);
end $$;
revoke all on function private.allocate_tux_online_order_tracking_v1(uuid,uuid) from public,anon,authenticated,service_role;

-- Resolve only if the entire verified owner's history has exactly one match.
-- In particular, a pending/cancelled duplicate must not cause legacy receipt
-- lookup to return a different accepted order with the same display number.
create function private.resolve_tux_owned_online_reference_v1(p_order_number text)
returns uuid language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare v_owner uuid:=auth.uid(); v_request uuid; v_number bigint;
begin
 if v_owner is null or not private.menu_customer_has_verified_email_v1()
 or not exists(select 1 from public.menu_customer_profiles where user_id=v_owner) then
  raise exception 'TUX_MENU_ACCOUNT_NOT_VERIFIED' using errcode='42501';end if;
 if p_order_number is null or p_order_number !~ '^ON-[1-9][0-9]{0,18}$'
 or substring(p_order_number from 4)::numeric>9223372036854775807 then return null;end if;
 v_number:=substring(p_order_number from 4)::bigint;
 begin
  select r.id into strict v_request from public.online_order_requests r
  join private.tux_online_order_public_tracking t on t.request_id=r.id
  where r.customer_auth_user_id=v_owner and t.order_number=v_number;
 exception when no_data_found or too_many_rows then return null;end;
 return v_request;
end $$;
revoke all on function private.resolve_tux_owned_online_reference_v1(text) from public,anon,authenticated,service_role;

create function public.read_tux_menu_customer_order_tracking_v2(p_request_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare v_owner uuid:=auth.uid(); v_created_at timestamptz;
begin
 if v_owner is null or not private.menu_customer_has_verified_email_v1()
 or not exists(select 1 from public.menu_customer_profiles where user_id=v_owner) then
  raise exception 'TUX_MENU_ACCOUNT_NOT_VERIFIED' using errcode='42501';end if;
 select r.created_at into v_created_at from public.online_order_requests r
 where r.id=p_request_id and r.customer_auth_user_id=v_owner;
 if not found then return null;end if;
 return private.read_tux_online_order_public_status_v1(p_request_id)
   || jsonb_build_object('requestId',p_request_id,'createdAt',v_created_at);
end $$;
revoke all on function public.read_tux_menu_customer_order_tracking_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.read_tux_menu_customer_order_tracking_v2(uuid) to authenticated;

-- Existing v1 status endpoint still returns exactly the legacy projection.
create or replace function public.read_tux_menu_customer_order_tracking_v1(p_order_number text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare v_request uuid;
begin
 v_request:=private.resolve_tux_owned_online_reference_v1(p_order_number);
 if v_request is null then return null;end if;
 return private.read_tux_online_order_public_status_v1(v_request);
end $$;

create function public.read_tux_menu_customer_thermal_receipt_v2(p_request_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare
 v_owner uuid:=auth.uid();
 v_order public.orders%rowtype;
 v_snapshot jsonb;
 v_intent jsonb;
 v_payments jsonb;
 p_order_number text;
begin
 if v_owner is null or not private.menu_customer_has_verified_email_v1() or not exists(
   select 1 from public.menu_customer_profiles where user_id=v_owner
 ) then raise exception 'TUX_MENU_ACCOUNT_NOT_VERIFIED' using errcode='42501';end if;
 -- Require the immutable request ID and authenticated owner, not a display reference.
 select 'ON-'||t.order_number::text into p_order_number
 from public.online_order_requests r join private.tux_online_order_public_tracking t on t.request_id=r.id
 where r.id=p_request_id and r.customer_auth_user_id=v_owner;
 if not found then return null;end if;
 begin
 select o.* into strict v_order
 from public.online_order_requests r
 join private.tux_online_order_public_tracking t on t.request_id=r.id and t.shop_id=r.shop_id
 join public.orders o on o.id=r.accepted_order_id and o.shop_id=r.shop_id
 where r.id=p_request_id and r.customer_auth_user_id=v_owner
 and r.status='ACCEPTED' and o.source='ONLINE' and o.status in ('ACTIVE','DONE');
 exception when no_data_found or too_many_rows then return null;end;
 v_snapshot:=v_order.snapshot_json;
 if jsonb_typeof(v_snapshot) is distinct from 'object'
    or jsonb_typeof(v_snapshot->'items') is distinct from 'array'
    or v_snapshot->>'status' is distinct from v_order.status
    or (v_snapshot->>'onlineOrderNumber' is not null and v_snapshot->>'onlineOrderNumber'<>p_order_number)
 then return null;end if;
 if v_order.status='ACTIVE' then
   -- Undo retains immutable tender history. Never call it paid or unpaid until
   -- canonical settlement is reinstated. Historic non-deferred orders are
   -- also withheld until there is unambiguous canonical settlement.
   if jsonb_typeof(v_snapshot->'onlinePaymentIntent') is distinct from 'object'
      or v_snapshot ? 'onlinePaymentSettlement' or exists(select 1 from public.payments where order_id=v_order.id and shop_id=v_order.shop_id)
      or v_snapshot->'payments' is distinct from '[]'::jsonb then return null;end if;
   v_intent:=jsonb_build_object('paymentAllocations',v_snapshot#>'{onlinePaymentIntent,paymentAllocations}');
   v_payments:='[]'::jsonb;
 else
   if v_snapshot ? 'onlinePaymentIntent' and not(v_snapshot ? 'onlinePaymentSettlement') then return null;end if;
   -- Financially authoritative tender rows, not request estimates.
   select coalesce(jsonb_agg(jsonb_build_object('method',jsonb_build_object('label',payment_method_label_snapshot),
    'allocatedMinor',allocated_minor,'receivedMinor',received_minor,'changeMinor',change_minor) order by part_index),'[]'::jsonb)
   into v_payments from public.payments where order_id=v_order.id and shop_id=v_order.shop_id;
   if coalesce((select sum((p->>'allocatedMinor')::numeric) from jsonb_array_elements(v_payments) p),0)<>v_order.total_minor then return null;end if;
 end if;
 return jsonb_build_object('schemaVersion',1,'requestId',p_request_id,'orderNumber',p_order_number,'status',v_order.status,
 'order',jsonb_build_object(
   'displayOrderLabel',p_order_number,'operatorName',v_order.operator_name_snapshot,'createdAt',v_order.created_at,
   'fulfillment',jsonb_build_object('behavior',v_order.order_type_behavior_snapshot,'orderTypeLabel',v_order.order_type_label_snapshot,
    'delivery',case when v_order.order_type_behavior_snapshot='DELIVERY' then jsonb_build_object(
      'customerName',v_order.customer_name_snapshot,'normalizedPhone',v_order.normalized_phone_snapshot,
      'address',v_order.address_snapshot,'zoneLabel',v_order.delivery_zone_label_snapshot) else null end),
   'onlineCustomer',case when jsonb_typeof(v_snapshot->'onlineCustomer')='object' then jsonb_build_object(
      'name',v_snapshot#>'{onlineCustomer,name}','normalizedPhone',v_snapshot#>'{onlineCustomer,normalizedPhone}') else null end,
   'receiptSnapshot',case when jsonb_typeof(v_snapshot->'receiptSnapshot')='object' then jsonb_build_object(
      'shopDisplayName',v_snapshot#>'{receiptSnapshot,shopDisplayName}','address',v_snapshot#>'{receiptSnapshot,address}',
      'contactPhone',v_snapshot#>'{receiptSnapshot,contactPhone}','footer',v_snapshot#>'{receiptSnapshot,footer}') else null end,
   'items', (select coalesce(jsonb_agg(jsonb_build_object(
     'productName',i->'productName','unitPriceMinor',i->'unitPriceMinor','quantity',i->'quantity','itemNote',i->'itemNote',
     'removedIngredients',(select coalesce(jsonb_agg(jsonb_build_object('label',r.value->'label') order by r.ordinal),'[]'::jsonb) from jsonb_array_elements(coalesce(i->'removedIngredients','[]'::jsonb)) with ordinality r(value,ordinal)),
     'modifiers',(select coalesce(jsonb_agg(jsonb_build_object('label',m->'label','quantity',m->'quantity','unitPriceMinor',m->'unitPriceMinor') order by mi),'[]'::jsonb)
                 from jsonb_array_elements(i->'modifiers') with ordinality as modifiers(m,mi)),
     'comboBeverages',(select coalesce(jsonb_agg(jsonb_build_object('productId',d->'productId','label',d->'label') order by di),'[]'::jsonb)
                 from jsonb_array_elements(i->'comboBeverages') with ordinality as drinks(d,di))) order by ii),'[]'::jsonb)
     from jsonb_array_elements(v_snapshot->'items') with ordinality as items(i,ii)),
   'orderNote',v_order.order_note,'itemsSubtotalMinor',v_order.items_subtotal_minor,
   'discountMinor',v_order.discount_minor,'deliveryFeeMinor',v_order.final_delivery_fee_minor,
   'serviceChargeMinor',v_order.service_charge_minor,'taxMinor',v_order.tax_minor,
   'checkoutSnapshot',case when jsonb_typeof(v_snapshot->'checkoutSnapshot')='object' then jsonb_build_object(
       'serviceChargeBps',v_snapshot#>'{checkoutSnapshot,serviceChargeBps}','taxBps',v_snapshot#>'{checkoutSnapshot,taxBps}') else null end,
   'totalMinor',v_order.total_minor,'onlinePaymentIntent',v_intent,'payments',v_payments));
end $$;

revoke all on function public.read_tux_menu_customer_thermal_receipt_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.read_tux_menu_customer_thermal_receipt_v2(uuid) to authenticated;

create or replace function public.read_tux_menu_customer_thermal_receipt_v1(p_order_number text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare v_request uuid;
begin
 v_request:=private.resolve_tux_owned_online_reference_v1(p_order_number);
 if v_request is null then return null;end if;
 return public.read_tux_menu_customer_thermal_receipt_v2(v_request)-'requestId';
end $$;

-- Existing account-history endpoint receives an additive owner-only request ID.
-- Guest capability responses remain unchanged and never contain request IDs.

create or replace function public.read_tux_menu_customer_history_v1(
 p_before_created_at timestamptz default null,p_before_id uuid default null,p_limit integer default 20
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare v_owner uuid:=auth.uid(); v_limit integer:=coalesce(p_limit,20); v_result jsonb;
begin
 if v_owner is null or not private.menu_customer_has_verified_email_v1()
  or not exists(select 1 from public.menu_customer_profiles where user_id=v_owner) then
  raise exception 'TUX_MENU_ACCOUNT_NOT_VERIFIED' using errcode='42501';
 end if;
 if (p_before_created_at is null)<>(p_before_id is null) or v_limit<1 or v_limit>50 then
  raise exception 'TUX_MENU_HISTORY_INVALID_CURSOR' using errcode='22023';
 end if;
 with selected as materialized (
  select r.id,r.created_at,r.items_subtotal_minor,r.trusted_items
  from public.online_order_requests r
  where r.customer_auth_user_id=v_owner and (p_before_created_at is null or (r.created_at,r.id)<(p_before_created_at,p_before_id))
  order by r.created_at desc,r.id desc limit (v_limit+1)
 ), numbered as (
  select s.*,row_number() over(order by s.created_at desc,s.id desc) as rn from selected s
 ), projected as (
  select n.id,n.created_at,n.rn,
   coalesce(private.read_tux_online_order_public_status_v1(n.id),'{}'::jsonb) ||
   jsonb_build_object('requestId',n.id,'createdAt',n.created_at,'estimatedItemsSubtotalMinor',n.items_subtotal_minor,
    'items',coalesce((select jsonb_agg(jsonb_build_object('productName',i->>'productName','quantity',i->'quantity') || case when coalesce(i->'removedIngredients','[]'::jsonb)='[]'::jsonb then '{}'::jsonb else jsonb_build_object('removedIngredients',(select jsonb_agg(jsonb_build_object('label',r.value->'label') order by r.ordinal) from jsonb_array_elements(i->'removedIngredients') with ordinality r(value,ordinal))) end)
     from jsonb_array_elements(n.trusted_items) i
     where jsonb_typeof(i->'productName')='string' and jsonb_typeof(i->'quantity')='number'),'[]'::jsonb)) as summary
  from numbered n where n.rn<=v_limit
 )
 select jsonb_build_object('schemaVersion',1,'orders',
  coalesce((select jsonb_agg(summary order by created_at desc,id desc) from projected),'[]'::jsonb),
  'nextCursor',case when (select count(*) from selected)>v_limit then
   (select jsonb_build_object('createdAt',created_at,'requestId',id) from projected where rn=v_limit) else null end)
 into v_result;
 return v_result;
end $$;


-- Admin exact-number search must page across days by immutable accepted order
-- IDs. The service-only BFF already checks owner/shop membership before this
-- bounded projection, and rechecks scope when loading actual order rows.
create function public.search_tux_admin_online_order_references_v2(
 p_shop_id uuid,p_order_number text,p_statuses text[] default null,p_business_day_id uuid default null,
 p_from timestamptz default null,p_to timestamptz default null,
 p_before_created_at timestamptz default null,p_before_id uuid default null,p_limit integer default 51
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare v_number bigint;
begin
 if p_shop_id is null or p_order_number is null or p_order_number !~ '^ON-[1-9][0-9]{0,18}$'
 or substring(p_order_number from 4)::numeric>9223372036854775807
 or (p_before_created_at is null)<>(p_before_id is null)
 or p_limit is null or p_limit<1 or p_limit>101
 or coalesce(cardinality(p_statuses),0)>10
 then raise exception 'TUX_ADMIN_ONLINE_REFERENCE_INVALID';end if;
 v_number:=substring(p_order_number from 4)::bigint;
 return (
  select coalesce(jsonb_agg(jsonb_build_object('requestId',q.request_id,'acceptedOrderId',q.order_id,
   'onlineOrderNumber',p_order_number,'customerRejectionReason',q.customer_rejection_reason)
   order by q.created_at desc,q.order_id desc),'[]'::jsonb)
  from (
   select r.id request_id,o.id order_id,o.created_at,r.customer_rejection_reason
   from private.tux_online_order_public_tracking t
   join public.online_order_requests r on r.id=t.request_id and r.shop_id=t.shop_id
   join public.orders o on o.id=r.accepted_order_id and o.shop_id=r.shop_id
   where t.shop_id=p_shop_id and t.order_number=v_number and r.status='ACCEPTED' and o.source='ONLINE'
   and (coalesce(cardinality(p_statuses),0)=0 or o.status=any(p_statuses))
   and (p_business_day_id is null or o.business_day_id=p_business_day_id)
   and (p_from is null or o.created_at>=p_from)
   and (p_to is null or o.created_at<=p_to)
   and (p_before_created_at is null or (o.created_at,o.id)<(p_before_created_at,p_before_id))
   order by o.created_at desc,o.id desc limit p_limit
  ) q
 );
end $$;
revoke all on function public.search_tux_admin_online_order_references_v2(uuid,text,text[],uuid,timestamptz,timestamptz,timestamptz,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.search_tux_admin_online_order_references_v2(uuid,text,text[],uuid,timestamptz,timestamptz,timestamptz,uuid,integer) to service_role;

-- Old Admin exact-number search expected one match. Fail closed if that
-- legacy caller supplies only an ambiguous number, rather than choosing an
-- arbitrary request. UUID-scoped batch decoration retains all requested rows.
create or replace function public.read_tux_admin_online_order_numbers_v1(p_shop_id uuid,p_request_ids uuid[],p_order_ids uuid[],p_order_number text default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare v_number bigint; v_has_ids boolean:=coalesce(cardinality(p_request_ids),0)+coalesce(cardinality(p_order_ids),0)>0;
begin
 if p_shop_id is null or coalesce(cardinality(p_request_ids),0)+coalesce(cardinality(p_order_ids),0)>200 or
 (p_order_number is not null and (p_order_number !~ '^ON-[1-9][0-9]{0,18}$' or substring(p_order_number from 4)::numeric>9223372036854775807)) then raise exception 'TUX_ADMIN_ONLINE_REFERENCE_INVALID';end if;
 if p_order_number is not null then v_number:=substring(p_order_number from 4)::bigint;end if;
 if not v_has_ids and v_number is not null and
 exists(select 1 from private.tux_online_order_public_tracking t where t.shop_id=p_shop_id and t.order_number=v_number offset 1) then return '[]'::jsonb;end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('requestId',r.id,'acceptedOrderId',r.accepted_order_id,'onlineOrderNumber','ON-'||t.order_number::text,'customerRejectionReason',r.customer_rejection_reason) order by r.created_at desc,r.id),'[]'::jsonb)
 from public.online_order_requests r join private.tux_online_order_public_tracking t on t.request_id=r.id
 where r.shop_id=p_shop_id and
 ((v_has_ids and (r.id=any(coalesce(p_request_ids,'{}'::uuid[]))
 or r.accepted_order_id=any(coalesce(p_order_ids,'{}'::uuid[]))))
 or (not v_has_ids and v_number is not null and t.order_number=v_number)));
end $$;

commit;
