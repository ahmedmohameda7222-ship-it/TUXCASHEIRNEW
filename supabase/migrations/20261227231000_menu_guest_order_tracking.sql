-- Additive public Menu order receipt and guest tracking. No phone/name lookup.
-- Raw random capability remains in a private registry solely for exact
-- idempotency receipt replay; status lookup uses its SHA-256 digest.
create table private.tux_online_order_number_counters (
  shop_id uuid primary key references public.shops(id),
  last_number bigint not null check(last_number>0)
);
create table private.tux_online_order_public_tracking (
  request_id uuid primary key references public.online_order_requests(id) on delete cascade,
  shop_id uuid not null references public.shops(id),
  order_number bigint not null check(order_number>0),
  tracking_token text not null check(tracking_token ~ '^[0-9a-f]{64}$'),
  token_digest bytea generated always as (extensions.digest(tracking_token,'sha256')) stored unique,
  unique(shop_id,order_number)
);
create table private.tux_online_order_tracking_rate (
  source_fingerprint text primary key check(source_fingerprint ~ '^[0-9a-f]{64}$'),
  window_started_at timestamptz not null,
  request_count integer not null check(request_count between 1 and 120)
);
create index tux_online_tracking_rate_expiry on private.tux_online_order_tracking_rate(window_started_at);
alter table private.tux_online_order_number_counters enable row level security;
alter table private.tux_online_order_public_tracking enable row level security;
alter table private.tux_online_order_tracking_rate enable row level security;
revoke all on private.tux_online_order_number_counters,private.tux_online_order_public_tracking,private.tux_online_order_tracking_rate from public,anon,authenticated,service_role;

create function private.allocate_tux_online_order_tracking_v1(p_request uuid,p_shop uuid) returns void
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_number bigint;
begin
  insert into private.tux_online_order_number_counters(shop_id,last_number)
    values(p_shop,1)
    on conflict(shop_id) do update set last_number=private.tux_online_order_number_counters.last_number+1
    returning last_number into v_number;
  insert into private.tux_online_order_public_tracking(request_id,shop_id,order_number,tracking_token)
    values(p_request,p_shop,v_number,encode(extensions.gen_random_bytes(32),'hex'));
end $$;
revoke all on function private.allocate_tux_online_order_tracking_v1(uuid,uuid) from public,anon,authenticated,service_role;

create function private.assign_tux_online_order_tracking_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 perform private.allocate_tux_online_order_tracking_v1(new.id,coalesce(new.requested_shop_id,new.shop_id));
 return new;
end $$;
revoke all on function private.assign_tux_online_order_tracking_v1() from public,anon,authenticated,service_role;

-- A single DO statement holds the table lock from historical backfill until
-- the new AFTER INSERT trigger is installed, even in an autocommit SQL runner.
-- No historical order/payment facts are changed; failed inserts roll back allocation.
do $backfill$
declare r record;
begin
 lock table public.online_order_requests in share row exclusive mode;
 for r in select id,coalesce(requested_shop_id,shop_id) as scope
   from public.online_order_requests order by coalesce(requested_shop_id,shop_id),created_at,id
 loop perform private.allocate_tux_online_order_tracking_v1(r.id,r.scope); end loop;
 create trigger tux_online_order_assign_tracking after insert on public.online_order_requests
 for each row execute function private.assign_tux_online_order_tracking_v1();
end $backfill$;

create function public.read_tux_online_order_receipt_v1(p_request_id uuid,p_requested_shop_id uuid,p_idempotency_key uuid,p_request_sha256 text) returns jsonb
language sql stable security definer set search_path=pg_catalog,public,private as $$
 select jsonb_build_object('orderNumber','ON-'||t.order_number::text,'trackingToken',t.tracking_token)
 from private.tux_online_order_public_tracking t join public.online_order_requests r on r.id=t.request_id
 where r.id=p_request_id and t.shop_id=p_requested_shop_id and r.idempotency_key=p_idempotency_key
 and r.request_sha256=p_request_sha256 and p_request_sha256 ~ '^[0-9a-f]{64}$'
$$;
revoke all on function public.read_tux_online_order_receipt_v1(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.read_tux_online_order_receipt_v1(uuid,uuid,uuid,text) to service_role;

-- Reusable projection for authenticated order history; never includes token,
-- order items, names, phone, internal IDs, rejection reasons or money.
create function private.read_tux_online_order_public_status_v1(p_request_id uuid) returns jsonb
language sql stable security definer set search_path=pg_catalog,public,private as $$
 select jsonb_build_object('schemaVersion',1,'orderNumber','ON-'||t.order_number::text,
 'status',case when r.status='REJECTED' then 'REJECTED'
 when r.status in ('PENDING','PROCESSING') then 'SUBMITTED'
 when o.status='DONE' then 'COLLECTED'
 when o.status in ('CANCELLED','RETURNED') then 'CANCELLED'
 when r.fulfillment_preference='PICKUP' and o.status='ACTIVE' and nullif(o.snapshot_json #>> '{lifecycle,readyForPickupAt}','') is not null then 'READY_FOR_PICKUP'
 else 'PREPARING' end,
 'updatedAt',greatest(r.updated_at,coalesce(o.updated_at,r.updated_at)))
 from private.tux_online_order_public_tracking t join public.online_order_requests r on r.id=t.request_id
 left join public.orders o on o.id=r.accepted_order_id and o.shop_id=r.shop_id
 where t.request_id=p_request_id
$$;
revoke all on function private.read_tux_online_order_public_status_v1(uuid) from public,anon,authenticated,service_role;

create function public.read_tux_online_order_tracking_v1(p_token text,p_source_fingerprint text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_now timestamptz:=clock_timestamp(); v_count integer; v_id uuid;
begin
 if p_token is null or p_token !~ '^[0-9a-f]{64}$' or p_source_fingerprint is null or p_source_fingerprint !~ '^[0-9a-f]{64}$' then return null;end if;
 insert into private.tux_online_order_tracking_rate(source_fingerprint,window_started_at,request_count)
 values(p_source_fingerprint,v_now,1)
 on conflict(source_fingerprint) do update set
  window_started_at=case when private.tux_online_order_tracking_rate.window_started_at <= v_now-interval '60 seconds' then v_now else private.tux_online_order_tracking_rate.window_started_at end,
  request_count=case when private.tux_online_order_tracking_rate.window_started_at <= v_now-interval '60 seconds' then 1 else private.tux_online_order_tracking_rate.request_count+1 end
 where private.tux_online_order_tracking_rate.window_started_at<=v_now-interval '60 seconds' or private.tux_online_order_tracking_rate.request_count<120
 returning request_count into v_count;
 if v_count is null then raise exception 'TUX_ONLINE_TRACKING_RATE_LIMITED';end if;
 -- Bounded housekeeping avoids a persistent history of gateway fingerprints.
 if random()<0.01 then
  delete from private.tux_online_order_tracking_rate where source_fingerprint in
  (select source_fingerprint from private.tux_online_order_tracking_rate where window_started_at<v_now-interval '1 day' limit 1000);
 end if;
 select request_id into v_id from private.tux_online_order_public_tracking
 where token_digest=extensions.digest(p_token,'sha256');
 if not found then return null;end if;
 return private.read_tux_online_order_public_status_v1(v_id);
end $$;
revoke all on function public.read_tux_online_order_tracking_v1(text,text) from public,anon,authenticated;
grant execute on function public.read_tux_online_order_tracking_v1(text,text) to service_role;
