-- An order's placement belongs to one canonical Business Day, not merely one
-- shop. Preserve original sale time, explicit Business Day and child history.
do $$
begin
  if exists(select 1 from public.order_status_events e
    left join public.orders o on o.id=e.order_id and o.shop_id=e.shop_id
    where o.id is null or e.business_day_id is distinct from o.business_day_id) then
    raise exception 'order_status_day_reconciliation_required';
  end if;
end $$;
create or replace function private.enforce_order_placement_identity_v1()
returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
  if new.shop_id is distinct from old.shop_id
    or new.business_day_id is distinct from old.business_day_id
    or new.created_at is distinct from old.created_at then
    raise exception 'TUX_ORDER_PLACEMENT_IDENTITY_IMMUTABLE' using errcode='23514';
  end if;
  return new;
end;
$$;
revoke all on function private.enforce_order_placement_identity_v1() from public,anon,authenticated;
create trigger order_placement_identity_immutable
before update of shop_id,business_day_id,created_at on public.orders
for each row execute function private.enforce_order_placement_identity_v1();

create or replace function private.enforce_order_status_day_v1()
returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
  if not exists(select 1 from public.orders o where o.id=new.order_id
    and o.shop_id=new.shop_id and o.business_day_id=new.business_day_id) then
    raise exception 'TUX_ORDER_STATUS_BUSINESS_DAY_MISMATCH' using errcode='23514';
  end if;
  return new;
end;
$$;
revoke all on function private.enforce_order_status_day_v1() from public,anon,authenticated;
create trigger order_status_canonical_day
before insert or update of shop_id,order_id,business_day_id on public.order_status_events
for each row execute function private.enforce_order_status_day_v1();

-- The sibling Operations lifecycle feed has the same precommit allocation race
-- as the inventory feed. Deliver only committed events using read-side cursors.
alter table public.order_lifecycle_feed add column delivered_sequence bigint;
update public.order_lifecycle_feed set delivered_sequence=sequence;
alter sequence public.order_lifecycle_feed_sequence_seq cache 1;
create unique index order_lifecycle_feed_delivery_idx
  on public.order_lifecycle_feed(shop_id,delivered_sequence) where delivered_sequence is not null;
create index order_lifecycle_feed_pending_idx
  on public.order_lifecycle_feed(shop_id,sequence) where delivered_sequence is null;

create or replace function public.read_order_lifecycle_feed_v1(
  p_auth_user_id uuid,
  p_device_id uuid,
  p_shop_id uuid,
  p_after_sequence bigint default 0,
  p_limit integer default 200
)
returns table(
  sequence bigint,
  order_id uuid,
  status_event_id uuid,
  operational_revision bigint,
  status text,
  from_status text,
  to_status text,
  event_type text,
  worker_id uuid,
  worker_name_snapshot text,
  admin_employee_id uuid,
  food_prepared boolean,
  restore_stock boolean,
  reason text,
  reason_code_id uuid,
  reason_code_key text,
  reason_label_snapshot text,
  reason_family_snapshot text,
  reason_config_version bigint,
  reason_scope text,
  note text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $read_order_lifecycle_feed$
declare v_source_sequence bigint;
begin
  if p_after_sequence is null or p_after_sequence < 0
     or p_limit is null or p_limit < 1 or p_limit > 500 then
    raise exception 'TUX_ORDER_LIFECYCLE_FEED_REQUEST_INVALID';
  end if;

  if not exists (
    select 1
    from public.shop_memberships membership
    join public.devices device
      on device.shop_id = membership.shop_id
     and device.auth_user_id = membership.auth_user_id
    where membership.shop_id = p_shop_id
      and membership.auth_user_id = p_auth_user_id
      and membership.role = 'OPERATIONS_DEVICE'
      and membership.active
      and device.id = p_device_id
      and device.auth_user_id = p_auth_user_id
      and device.active
  ) then
    raise exception 'TUX_DEVICE_NOT_AUTHORIZED';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('tux-order-lifecycle-feed-reader:'||p_shop_id::text,0));
  if (select count(*) from (
        select 1 from public.order_lifecycle_feed f
        where f.shop_id=p_shop_id and f.delivered_sequence>p_after_sequence
        limit p_limit
      ) existing_page)<p_limit then
    for v_source_sequence in
      select f.sequence from public.order_lifecycle_feed f
      where f.shop_id=p_shop_id and f.delivered_sequence is null
      order by f.sequence limit p_limit
    loop
      update public.order_lifecycle_feed f
      set delivered_sequence=nextval('public.order_lifecycle_feed_sequence_seq'::regclass)
      where f.sequence=v_source_sequence and f.shop_id=p_shop_id and f.delivered_sequence is null;
    end loop;
  end if;

  return query
  select
    f.delivered_sequence,
    f.order_id,
    f.status_event_id,
    f.operational_revision,
    coalesce(e.to_status,case e.event_type
      when 'PLACED' then 'ACTIVE' when 'MARKED_DONE' then 'DONE'
      when 'DONE_UNDONE' then 'ACTIVE' when 'CANCELLED' then 'CANCELLED'
      when 'DELIVERY_RETURNED' then 'RETURNED' else o.status end),
    e.from_status,
    e.to_status,
    e.event_type,
    e.worker_id,
    e.worker_name_snapshot,
    e.admin_employee_id,
    e.food_prepared,
    e.restore_stock,
    e.reason,
    e.reason_code_id,
    e.reason_code_key,
    e.reason_label_snapshot,
    e.reason_family_snapshot,
    e.reason_config_version,
    case
      when e.reason_code_id is null then null
      when reason_code.shop_id is null then 'BUSINESS'
      else 'SHOP'
    end as reason_scope,
    e.note,
    e.created_at
  from public.order_lifecycle_feed f
  join public.order_status_events e on e.id = f.status_event_id
  join public.orders o on o.id = f.order_id and o.shop_id = f.shop_id
  left join public.admin_reason_codes reason_code on reason_code.id = e.reason_code_id
  where f.shop_id = p_shop_id
    and f.delivered_sequence > p_after_sequence
  order by f.delivered_sequence
  limit p_limit;
end;
$read_order_lifecycle_feed$;

revoke all on function public.read_order_lifecycle_feed_v1(
  uuid, uuid, uuid, bigint, integer
) from public, anon, authenticated;
grant execute on function public.read_order_lifecycle_feed_v1(
  uuid, uuid, uuid, bigint, integer
) to service_role;
