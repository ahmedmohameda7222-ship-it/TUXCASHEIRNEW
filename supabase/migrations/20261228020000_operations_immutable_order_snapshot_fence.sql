-- Preserve canonical immutable placement data on subsequent lifecycle events.
begin;
create or replace function private.assert_order_transition_precondition_v1(
  p_shop_id uuid,
  p_envelope jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $order_transition_precondition$
declare
  v_order_id uuid;
  v_from_status text;
  v_revision bigint;
  v_current_status text;
  v_current_revision bigint;
  v_current_snapshot jsonb;
begin
  if p_shop_id is null
     or jsonb_typeof(p_envelope #> '{payload,order}') is distinct from 'object'
     or jsonb_typeof(p_envelope #> '{payload,transition}') is distinct from 'object' then
    raise exception 'TUX_ORDER_TRANSITION_PRECONDITION_MISMATCH';
  end if;

  begin
    v_order_id := (p_envelope #>> '{payload,order,id}')::uuid;
    v_from_status := p_envelope #>> '{payload,transition,fromStatus}';
    v_revision := (p_envelope #>> '{payload,transition,revision}')::bigint;
  exception
    when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'TUX_ORDER_TRANSITION_PRECONDITION_MISMATCH';
  end;

  if v_order_id is null
     or v_from_status not in ('ACTIVE', 'DONE', 'CANCELLED', 'RETURNED')
     or v_revision is null
     or v_revision < 1 then
    raise exception 'TUX_ORDER_TRANSITION_PRECONDITION_MISMATCH';
  end if;

  select o.status, coalesce(o.operational_revision, 0), o.snapshot_json
    into v_current_status, v_current_revision, v_current_snapshot
  from public.orders o
  where o.id = v_order_id
    and o.shop_id = p_shop_id
  for update;

  if not found then
    raise exception 'TUX_DEPENDENCY_MISSING:orders.%', v_order_id;
  end if;
  if v_revision > v_current_revision + 1 then
    raise exception 'TUX_DEPENDENCY_MISSING:order_revision.%:%', v_order_id, v_current_revision + 1;
  end if;
  if v_current_status is distinct from v_from_status
     or v_revision <> v_current_revision + 1 then
    raise exception 'TUX_ORDER_STALE_OPERATIONAL_REVISION:%:%', v_current_status, v_current_revision;
  end if;
  -- Lifecycle events may advance status and lifecycle only. A stale local
  -- snapshot must not rewrite the immutable placed order, because that
  -- would diverge from relational line/payment facts and block End Day.
  -- Existing legacy rows without a canonical snapshot retain their previous
  -- recovery path. Use the existing owner-review stale-event contract; the
  -- suffix distinguishes same-revision immutable snapshot conflicts in logs.
  if jsonb_typeof(v_current_snapshot)='object'
     and (v_current_snapshot - array['status','lifecycle'])
       is distinct from ((p_envelope #> '{payload,order}') - array['status','lifecycle']) then
    raise exception 'TUX_ORDER_STALE_OPERATIONAL_REVISION:%:%:immutable_snapshot_mismatch',
      v_current_status, v_current_revision;
  end if;
end;
$order_transition_precondition$;
revoke all on function private.assert_order_transition_precondition_v1(uuid,jsonb) from public,anon,authenticated,service_role;
commit;
