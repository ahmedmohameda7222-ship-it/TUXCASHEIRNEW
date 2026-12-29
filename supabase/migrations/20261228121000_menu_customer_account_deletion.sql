-- Staged self-service deletion: preserve immutable accounting, order and sync facts.
-- No automatic deletion or provider activation. Re-authenticated Edge authority only.
begin;
alter table public.online_order_requests add column customer_account_deleted_at timestamptz;
alter table public.online_order_requests drop constraint online_order_requests_delivery_identity_chk;
alter table public.online_order_requests add constraint online_order_requests_delivery_identity_chk check (
 (customer_account_deleted_at is not null and customer_auth_user_id is null and customer_name='Deleted customer'
  and normalized_phone is null and delivery_address is null and delivery_latitude is null and delivery_longitude is null
  and delivery_routing_snapshot is null and order_note is null and customer_rejection_reason is null)
 or (customer_account_deleted_at is null and ((fulfillment_preference='DELIVERY' and normalized_phone is not null and delivery_address is not null and btrim(delivery_address)<>'') or fulfillment_preference='PICKUP'))
);
create table private.menu_customer_deletion_challenges (
 proof_digest text primary key check(proof_digest ~ '^[0-9a-f]{64}$'),
 user_id uuid, original_session_id uuid, created_at timestamptz not null default clock_timestamp(), completed_at timestamptz,
 check((completed_at is null and user_id is not null and original_session_id is not null) or
       (completed_at is not null and user_id is null and original_session_id is null))
);
create index menu_customer_deletion_challenges_owner on private.menu_customer_deletion_challenges(user_id,created_at desc) where user_id is not null;
alter table private.menu_customer_deletion_challenges enable row level security;
revoke all on private.menu_customer_deletion_challenges from public,anon,authenticated,service_role;
create table private.menu_customer_deletion_context(xact xid8 primary key,user_id uuid not null,deleted_at timestamptz not null);
alter table private.menu_customer_deletion_context enable row level security;
revoke all on private.menu_customer_deletion_context from public,anon,authenticated,service_role;
create function private.menu_customer_redact_request_items_v1(p_items jsonb) returns jsonb
language sql immutable strict set search_path=pg_catalog as $$
 select coalesce(jsonb_agg(case when jsonb_typeof(value)='object' then value-array['itemNote','note'] else value end order by ordinality),'[]'::jsonb)
 from jsonb_array_elements(p_items) with ordinality
$$;
revoke all on function private.menu_customer_redact_request_items_v1(jsonb) from public,anon,authenticated,service_role;
create function private.menu_customer_exact_redaction_v1(p_old public.online_order_requests,p_new public.online_order_requests) returns boolean
language sql stable security definer set search_path=pg_catalog,public,private as $$
 select exists(select 1 from private.menu_customer_deletion_context c where c.xact=pg_current_xact_id_if_assigned()
 and c.user_id=p_old.customer_auth_user_id and p_old.customer_account_deleted_at is null and p_new.customer_account_deleted_at=c.deleted_at
 and p_old.status in ('ACCEPTED','REJECTED') and p_new.customer_auth_user_id is null and p_new.customer_name='Deleted customer'
 and p_new.normalized_phone is null and p_new.delivery_address is null and p_new.delivery_latitude is null and p_new.delivery_longitude is null
 and p_new.delivery_routing_snapshot is null and p_new.order_note is null and p_new.customer_rejection_reason is null
 and p_new.rejection_reason is not distinct from case when p_old.status='REJECTED' then 'Deleted customer' else p_old.rejection_reason end
 and p_new.trusted_items=private.menu_customer_redact_request_items_v1(p_old.trusted_items)
 and (to_jsonb(p_old)-array['customer_account_deleted_at','customer_auth_user_id','customer_name','normalized_phone','delivery_address','delivery_latitude','delivery_longitude','delivery_routing_snapshot','order_note','customer_rejection_reason','rejection_reason','trusted_items']) =
 (to_jsonb(p_new)-array['customer_account_deleted_at','customer_auth_user_id','customer_name','normalized_phone','delivery_address','delivery_latitude','delivery_longitude','delivery_routing_snapshot','order_note','customer_rejection_reason','rejection_reason','trusted_items']))
$$;
revoke all on function private.menu_customer_exact_redaction_v1(public.online_order_requests,public.online_order_requests) from public,anon,authenticated,service_role;
create function private.guard_menu_customer_deleted_marker_v1() returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 if tg_op='INSERT' then
  if new.customer_account_deleted_at is not null then raise exception 'TUX_CUSTOMER_DELETION_FORBIDDEN' using errcode='42501';end if;
 elsif old.customer_account_deleted_at is not null or new.customer_account_deleted_at is distinct from old.customer_account_deleted_at then
  if not private.menu_customer_exact_redaction_v1(old,new) then raise exception 'TUX_CUSTOMER_DELETION_FORBIDDEN' using errcode='42501';end if;
 end if;
 return new;
end $$;
revoke all on function private.guard_menu_customer_deleted_marker_v1() from public,anon,authenticated,service_role;
create trigger aa_guard_menu_customer_deleted_marker before insert or update on public.online_order_requests for each row execute function private.guard_menu_customer_deleted_marker_v1();
create or replace function private.guard_menu_order_owner_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 if tg_op='UPDATE' and private.menu_customer_exact_redaction_v1(old,new) then return new; end if;
 if tg_op='UPDATE' then
  if new.customer_auth_user_id is distinct from old.customer_auth_user_id then
   raise exception 'TUX_MENU_ORDER_OWNER_IMMUTABLE';
  end if;
 elsif new.customer_auth_user_id is not null then
  -- Trusted intake authenticated the access token; the SQL boundary also
  -- refuses missing/unconfirmed identities or incomplete profiles. Lock rows
  -- so a concurrent delete/identity change cannot race order insertion.
  perform 1 from auth.users u join public.menu_customer_profiles p on p.user_id=u.id
   where u.id=new.customer_auth_user_id and u.email_confirmed_at is not null
   and nullif(btrim(u.email),'') is not null for share of u,p;
  if not found then raise exception 'TUX_MENU_ORDER_OWNER_NOT_VERIFIED';end if;
 end if;
 return new;
end $$;
create or replace function private.assert_tux_online_payment_intent_v1() returns trigger language plpgsql security definer set search_path='' as $$
declare n int; methods int; total numeric; cash int; insta int;
begin
 if tg_op='UPDATE' and private.menu_customer_exact_redaction_v1(old,new) then return new; end if;
 if tg_op='UPDATE' and (new.requested_total_minor is distinct from old.requested_total_minor or new.payment_allocations is distinct from old.payment_allocations or new.payment_preference is distinct from old.payment_preference or (old.requested_total_minor is not null and (new.customer_name is distinct from old.customer_name or new.normalized_phone is distinct from old.normalized_phone))) then raise exception 'TUX_ONLINE_PAYMENT_INTENT_IMMUTABLE';end if;
 if new.requested_total_minor is null and new.payment_allocations is null then return new; end if;
 if new.requested_total_minor is null or new.requested_total_minor<1 or new.requested_total_minor>9007199254740991 or new.normalized_phone is null or jsonb_typeof(new.payment_allocations) is distinct from 'array' then raise exception 'TUX_ONLINE_PAYMENT_INTENT_INVALID';end if;
 if exists(select 1 from jsonb_array_elements(new.payment_allocations) x(v) where jsonb_typeof(v) is distinct from 'object' or v->>'method' is null or v->>'method' not in ('CASH','INSTAPAY') or jsonb_typeof(v->'amountMinor') is distinct from 'number' or (v->>'amountMinor') !~ '^[1-9][0-9]{0,15}$') then raise exception 'TUX_ONLINE_PAYMENT_INTENT_INVALID';end if;
 select count(*),count(distinct v->>'method'),sum((v->>'amountMinor')::numeric),count(*) filter(where v->>'method'='CASH'),count(*) filter(where v->>'method'='INSTAPAY') into n,methods,total,cash,insta from jsonb_array_elements(new.payment_allocations) x(v);
 if n<>methods or total is distinct from new.requested_total_minor::numeric or not ((new.payment_preference='CASH' and n=1 and cash=1) or (new.payment_preference='INSTAPAY' and n=1 and insta=1) or (new.payment_preference='MIXED' and n=2 and cash=1 and insta=1)) then raise exception 'TUX_ONLINE_PAYMENT_INTENT_INVALID';end if;
 return new;
end $$;
create or replace function private.guard_saved_delivery_quote_v1() returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare a public.menu_customer_saved_addresses%rowtype;z public.delivery_zones%rowtype;s jsonb;config_version bigint;
begin
 if tg_op='UPDATE' and private.menu_customer_exact_redaction_v1(old,new) then return new; end if;
 if tg_op='UPDATE' then
  if old.delivery_routing_snapshot ? 'deliveryAddressId' and (new.delivery_routing_snapshot is distinct from old.delivery_routing_snapshot or new.delivery_address is distinct from old.delivery_address or new.delivery_latitude is distinct from old.delivery_latitude or new.delivery_longitude is distinct from old.delivery_longitude or new.delivery_zone_id is distinct from old.delivery_zone_id or new.delivery_zone_name is distinct from old.delivery_zone_name or new.delivery_minimum_order_minor is distinct from old.delivery_minimum_order_minor or new.delivery_fallback_used is distinct from old.delivery_fallback_used or new.delivery_fee_minor is distinct from old.delivery_fee_minor or new.customer_auth_user_id is distinct from old.customer_auth_user_id) then raise exception 'TUX_DELIVERY_QUOTE_CHANGED';end if;
  return new;
 end if;
 if new.fulfillment_preference<>'DELIVERY' then return new;end if;
 s:=new.delivery_routing_snapshot;
 if new.customer_auth_user_id is null or new.delivery_latitude is null or new.delivery_longitude is null or s->>'deliveryAddressId' is null or s->>'deliveryAddressRevision' is null or s->>'zoneVersion' is null or s->>'configurationVersion' is null or new.requested_total_minor is null or new.requested_shop_id is distinct from new.shop_id or new.delivery_fallback_used then raise exception 'TUX_DELIVERY_QUOTE_CHANGED';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||new.shop_id::text,0));
 select * into a from public.menu_customer_saved_addresses where id=(s->>'deliveryAddressId')::uuid and auth_user_id=new.customer_auth_user_id for share;
 if not found or a.latitude is null or a.longitude is null or a.revision is distinct from (s->>'deliveryAddressRevision')::bigint or a.latitude is distinct from new.delivery_latitude or a.longitude is distinct from new.delivery_longitude or concat_ws(', ',a.address,'Building '||a.building_number,'Apartment '||a.apartment_number,a.landmark) is distinct from new.delivery_address then raise exception 'TUX_DELIVERY_QUOTE_CHANGED';end if;
 select * into z from public.delivery_zones where id=new.delivery_zone_id and shop_id=new.shop_id and deleted_at is null for share;
 if not found or not z.active or z.boundary_json is null or not private.valid_delivery_polygon_v1(z.boundary_json) or not ((point(new.delivery_longitude,new.delivery_latitude)) <@ (select polygon('('||string_agg('('||(v->>'longitude')||','||(v->>'latitude')||')',',' order by ord)||')') from jsonb_array_elements(z.boundary_json->'points') with ordinality p(v,ord))) or z.admin_version is distinct from (s->>'zoneVersion')::bigint or z.fee_minor is distinct from new.delivery_fee_minor or z.name is distinct from new.delivery_zone_name then raise exception 'TUX_DELIVERY_QUOTE_CHANGED';end if;
 select max(version) into config_version from public.operations_configuration_snapshots where shop_id=new.shop_id;
 if config_version is distinct from (s->>'configurationVersion')::bigint then raise exception 'TUX_DELIVERY_QUOTE_CHANGED';end if;
 return new;
end $$;
create or replace function public.read_tux_online_order_receipt_v2(
 p_request_id uuid,p_requested_shop_id uuid,p_idempotency_key uuid,p_request_sha256 text,p_customer_auth_user_id uuid
) returns jsonb language sql stable security definer set search_path=pg_catalog,public,private as $$
 select jsonb_build_object('orderNumber','ON-'||t.order_number::text,'trackingToken',t.tracking_token)
 from private.tux_online_order_public_tracking t join public.online_order_requests r on r.id=t.request_id
 where r.id=p_request_id and t.shop_id=p_requested_shop_id and r.idempotency_key=p_idempotency_key
 and r.request_sha256=p_request_sha256 and p_request_sha256 ~ '^[0-9a-f]{64}$'
 and r.customer_account_deleted_at is null and r.customer_auth_user_id is not distinct from p_customer_auth_user_id
$$;
-- Service-only: all identity and session claims come from the verified Auth JWT,
-- not caller-selected UUIDs. Check the real Auth session exists, not just JWT expiry.
create function private.menu_customer_deletion_eligible_v1(p_user_id uuid) returns boolean
language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
begin
 return exists(select 1 from auth.users u join public.menu_customer_profiles p on p.user_id=u.id where u.id=p_user_id and u.email_confirmed_at is not null and nullif(btrim(u.email),'') is not null)
 and not exists(select 1 from public.shop_memberships where auth_user_id=p_user_id)
 and not exists(select 1 from public.devices where auth_user_id=p_user_id);
end;
$$;
revoke all on function private.menu_customer_deletion_eligible_v1(uuid) from public,anon,authenticated,service_role;
create function public.prepare_tux_menu_customer_deletion_v1(p_user_id uuid,p_session_id uuid,p_proof_digest text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare existing private.menu_customer_deletion_challenges%rowtype;
begin
 if p_proof_digest is null or p_proof_digest !~ '^[0-9a-f]{64}$' or not private.menu_customer_deletion_eligible_v1(p_user_id) or not exists(select 1 from auth.sessions where id=p_session_id and user_id=p_user_id) then raise exception 'TUX_CUSTOMER_DELETION_FORBIDDEN' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-menu-delete:'||p_user_id::text,0));
 delete from private.menu_customer_deletion_challenges where proof_digest in (select proof_digest from private.menu_customer_deletion_challenges where coalesce(completed_at,created_at)<clock_timestamp()-interval '1 day' limit 100);
 select * into existing from private.menu_customer_deletion_challenges where proof_digest=p_proof_digest for update;
 if found then
  if existing.user_id is distinct from p_user_id or existing.original_session_id is distinct from p_session_id or existing.completed_at is not null or existing.created_at<clock_timestamp()-interval '10 minutes' then raise exception 'TUX_CUSTOMER_DELETION_FORBIDDEN' using errcode='42501';end if;
  return jsonb_build_object('status','PREPARED');
 end if;
 if (select count(*) from private.menu_customer_deletion_challenges where user_id=p_user_id and created_at>=clock_timestamp()-interval '10 minutes')>=5 then return jsonb_build_object('status','RATE_LIMITED');end if;
 insert into private.menu_customer_deletion_challenges(proof_digest,user_id,original_session_id) values(p_proof_digest,p_user_id,p_session_id);
 return jsonb_build_object('status','PREPARED');
end $$;
revoke all on function public.prepare_tux_menu_customer_deletion_v1(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.prepare_tux_menu_customer_deletion_v1(uuid,uuid,text) to service_role;

create function public.read_tux_menu_customer_deletion_status_v1(p_proof_digest text) returns jsonb
language sql stable security definer set search_path=pg_catalog,public,private as $$
 select jsonb_build_object('status',case when exists(select 1 from private.menu_customer_deletion_challenges where proof_digest=p_proof_digest and completed_at>=now()-interval '1 day') then 'DELETED' else 'UNKNOWN' end)
$$;
revoke all on function public.read_tux_menu_customer_deletion_status_v1(text) from public,anon,authenticated,service_role;
grant execute on function public.read_tux_menu_customer_deletion_status_v1(text) to service_role;

create function public.complete_tux_menu_customer_deletion_v1(p_user_id uuid,p_fresh_session_id uuid,p_proof_digest text,p_method text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare challenge private.menu_customer_deletion_challenges%rowtype; stamp timestamptz:=clock_timestamp();
begin
 if p_user_id is null or p_method not in ('password','oauth') or p_method is null or p_proof_digest is null or p_proof_digest !~ '^[0-9a-f]{64}$' then raise exception 'TUX_CUSTOMER_DELETION_FORBIDDEN' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-menu-delete:'||p_user_id::text,0));
 select * into challenge from private.menu_customer_deletion_challenges where proof_digest=p_proof_digest for update;
 if not found or challenge.user_id is distinct from p_user_id or challenge.completed_at is not null or challenge.created_at<stamp-interval '10 minutes' or challenge.original_session_id is not distinct from p_fresh_session_id or not exists(select 1 from auth.sessions where id=p_fresh_session_id and user_id=p_user_id and created_at>=challenge.created_at) then raise exception 'TUX_CUSTOMER_DELETION_FORBIDDEN' using errcode='42501';end if;
 -- A simultaneous fresh intake holds SHARE on Auth/profile before insertion.
 -- Lock the user first, re-check protected memberships (including inactive),
 -- then lock owned requests/accepted orders and business days. No phone matching.
 perform 1 from auth.users where id=p_user_id for update;
 if not found or not private.menu_customer_deletion_eligible_v1(p_user_id) then raise exception 'TUX_CUSTOMER_DELETION_FORBIDDEN' using errcode='42501';end if;
 perform 1 from public.menu_customer_profiles where user_id=p_user_id for update;
 perform 1 from public.online_order_requests where customer_auth_user_id=p_user_id order by id for update;
 perform 1 from public.orders o join public.online_order_requests r on r.accepted_order_id=o.id and r.shop_id=o.shop_id join public.business_days bd on bd.id=o.business_day_id and bd.shop_id=o.shop_id where r.customer_auth_user_id=p_user_id order by o.id for update of o,bd;
 if exists(select 1 from public.online_order_requests r left join public.orders o on o.id=r.accepted_order_id and o.shop_id=r.shop_id left join public.business_days bd on bd.id=o.business_day_id and bd.shop_id=o.shop_id where r.customer_auth_user_id=p_user_id and (r.status not in ('ACCEPTED','REJECTED') or (r.status='ACCEPTED' and (o.status is null or o.status not in ('DONE','CANCELLED','RETURNED') or bd.status is distinct from 'CLOSED')))) then return jsonb_build_object('status','ORDER_IN_PROGRESS');end if;
 insert into private.menu_customer_deletion_context(xact,user_id,deleted_at) values(pg_current_xact_id(),p_user_id,stamp);
 with redacted as (update public.online_order_requests set customer_account_deleted_at=stamp,customer_auth_user_id=null,customer_name='Deleted customer',normalized_phone=null,delivery_address=null,delivery_latitude=null,delivery_longitude=null,delivery_routing_snapshot=null,order_note=null,customer_rejection_reason=null,rejection_reason=case when status='REJECTED' then 'Deleted customer' else rejection_reason end,trusted_items=private.menu_customer_redact_request_items_v1(trusted_items) where customer_auth_user_id=p_user_id returning id)
 update private.tux_online_order_public_tracking t set tracking_token=encode(extensions.gen_random_bytes(32),'hex') from redacted r where r.id=t.request_id;
 delete from private.menu_customer_deletion_context where xact=pg_current_xact_id();
 -- Hard-delete on the same transaction. Auth FK cascades remove identities,
 -- sessions/refresh tokens, profile, saved addresses and address tombstones.
 -- Any unexpected Auth FK restriction rolls the entire deletion back.
 delete from auth.users where id=p_user_id;
 if not found then raise exception 'TUX_CUSTOMER_DELETION_FORBIDDEN' using errcode='42501';end if;
 delete from private.menu_customer_deletion_challenges where user_id=p_user_id and proof_digest<>p_proof_digest;
 update private.menu_customer_deletion_challenges set user_id=null,original_session_id=null,completed_at=stamp where proof_digest=p_proof_digest;
 return jsonb_build_object('status','DELETED');
end $$;
revoke all on function public.complete_tux_menu_customer_deletion_v1(uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.complete_tux_menu_customer_deletion_v1(uuid,uuid,text,text) to service_role;
commit;
