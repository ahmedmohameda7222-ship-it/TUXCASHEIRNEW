begin;
-- Capture publication authority on the first *canonical* OPEN creation, not a
-- worker timestamp or a mutable, client-provided configuration number.
create table private.business_day_opening_reconciliation_authority (
 business_day_id uuid primary key references public.business_days(id) on delete restrict,
 shop_id uuid not null,
 configuration_version integer,
 payment_methods jsonb,
 known_method_ids uuid[] not null,
 complete boolean not null,
 foreign key (shop_id,configuration_version) references public.operations_configuration_snapshots(shop_id,version) on delete restrict
);
alter table private.business_day_opening_reconciliation_authority enable row level security;
revoke all on private.business_day_opening_reconciliation_authority from public,anon,authenticated,service_role;
create trigger immutable_opening_reconciliation_authority before update or delete on private.business_day_opening_reconciliation_authority for each row execute function private.prevent_finance_movement_mutation_v1();
create function private.capture_opening_reconciliation_authority_v1() returns trigger language plpgsql security definer set search_path='' as $$
declare v_version integer; v_methods jsonb; v_known uuid[]; v_complete boolean;
begin
 if new.status<>'OPEN' then return new;end if;
 -- Same lock as Admin financial method writes and ordinary End Day ingress.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('tux:business_day:'||new.shop_id::text,0));
 select version,bundle_json#>'{snapshot,paymentMethods}' into v_version,v_methods from public.operations_configuration_snapshots where shop_id=new.shop_id order by version desc limit 1;
 select coalesce(array_agg(id order by id),'{}'::uuid[]) into v_known from public.payment_methods where shop_id=new.shop_id;
 v_complete:=v_version is not null and coalesce(jsonb_typeof(v_methods)='array',false);
 if v_complete then
  -- A malformed or incomplete published snapshot is not trusted to omit a method.
  v_complete:=jsonb_array_length(v_methods)>0 and not exists(select 1 from public.payment_methods m where m.shop_id=new.shop_id and m.active and m.requires_reconciliation and m.logic_type in ('CASH','DIGITAL','CARD') and not exists(select 1 from jsonb_array_elements(v_methods) x(p) where p->>'id'=m.id::text and p->>'active'='true' and p->>'requiresReconciliation'='true' and p->>'logicType'=m.logic_type));
 end if;
 insert into private.business_day_opening_reconciliation_authority(business_day_id,shop_id,configuration_version,payment_methods,known_method_ids,complete) values(new.id,new.shop_id,v_version,v_methods,v_known,v_complete);
 return new;
end $$;
revoke all on function private.capture_opening_reconciliation_authority_v1() from public,anon,authenticated,service_role;
create trigger capture_opening_reconciliation_authority after insert on public.business_days for each row execute function private.capture_opening_reconciliation_authority_v1();
-- A method can be absent only when no previous method identity or real positive
-- tender exists, a later published configuration introduced it, and the worker
-- did not submit a count for it. Never relax the Cash drawer obligation.
create function private.tux_required_reconciliation_methods_v2(p_shop uuid,p_day uuid,p_reconciliation uuid) returns setof public.payment_methods
language sql stable security definer set search_path='' as $$
 select m.* from public.payment_methods m
 left join private.business_day_opening_reconciliation_authority a on a.business_day_id=p_day and a.shop_id=p_shop
 left join public.operations_configuration_snapshots baseline on baseline.shop_id=p_shop and baseline.version=a.configuration_version
 where m.shop_id=p_shop and m.active and m.requires_reconciliation and m.logic_type in ('CASH','DIGITAL','CARD')
 and not coalesce((m.logic_type in ('DIGITAL','CARD') and a.complete and baseline.bundle_json#>'{snapshot,paymentMethods}' is not distinct from a.payment_methods
  and not(m.id=any(a.known_method_ids))
  and exists(select 1 from public.operations_configuration_snapshots later cross join lateral jsonb_array_elements(case when jsonb_typeof(later.bundle_json#>'{snapshot,paymentMethods}')='array' then later.bundle_json#>'{snapshot,paymentMethods}' else '[]'::jsonb end) x(p) where later.shop_id=p_shop and later.version>a.configuration_version and p->>'id'=m.id::text and p->>'active'='true' and p->>'requiresReconciliation'='true' and p->>'logicType'=m.logic_type)
  and not exists(select 1 from public.payments p join public.orders o on o.shop_id=p.shop_id and o.id=p.order_id where o.shop_id=p_shop and o.business_day_id=p_day and p.payment_method_id=m.id and p.allocated_minor>0)
  and not exists(select 1 from public.reconciliation_lines l where l.shop_id=p_shop and l.reconciliation_id=p_reconciliation and l.payment_method_id=m.id)),false);
$$;
revoke all on function private.tux_required_reconciliation_methods_v2(uuid,uuid,uuid) from public,anon,authenticated,service_role;
create or replace function private.assert_tux_business_day_financial_snapshot_v1(p_shop uuid,p_day uuid)
returns void language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare
  v_reconciliation uuid;
  v_cash_methods bigint;
  v_cash_expenses numeric;
  v_purchase_cash numeric;
  v_method_count bigint;
  v_line_count bigint;
begin
  -- PostgREST runs read committed transactions. A repeatable-read caller
  -- could otherwise retain a pre-lock snapshot while a writer commits.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:unsupported_isolation';
  end if;
  -- The caller is already inside the receipt's write transaction.
  perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||p_shop::text,0));
  if not exists(select 1 from public.business_days where shop_id=p_shop and id=p_day) then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:missing_day';
  end if;
  if exists(select 1 from public.orders where shop_id=p_shop and business_day_id=p_day and status='ACTIVE') then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:active_orders';
  end if;
  -- The local End Day contract does not represent Admin partial refunds or
  -- separate Admin cashier counts. Don't silently reconcile gross amounts.
  if exists(select 1 from public.admin_order_refunds r join public.orders o
    on o.id=r.order_id and o.shop_id=r.shop_id where r.shop_id=p_shop
    and o.business_day_id=p_day and r.state='POSTED')
    or exists(select 1 from public.cashier_reconciliations where shop_id=p_shop and business_day_id=p_day) then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:unsupported_financial_history';
  end if;
  select id into v_reconciliation from public.reconciliations
    where shop_id=p_shop and business_day_id=p_day;
  -- Legacy empty-day closes are financially harmless; preserve compatibility.
  -- Any recorded order/expense/purchase history requires an actual count.
  if v_reconciliation is null then
    if not exists(select 1 from public.orders where shop_id=p_shop and business_day_id=p_day)
      and not exists(select 1 from public.expenses where shop_id=p_shop and business_day_id=p_day)
      and not exists(select 1 from private.direct_purchase_payments a join private.direct_purchases p
        on p.id=a.purchase_id where p.shop_id=p_shop and a.business_day_id=p_day) then return; end if;
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:missing_reconciliation';
  end if;
  -- Gross DONE totals are safe only if all allocated payments are present.
  if exists(select 1 from public.orders o where o.shop_id=p_shop and o.business_day_id=p_day
    and o.status='DONE' and o.total_minor::numeric is distinct from
      (select coalesce(sum(p.allocated_minor),0) from public.payments p
       where p.shop_id=p_shop and p.order_id=o.id)) then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:payment_total';
  end if;
  -- A method deactivated/changed after a sale must not disappear from counting.
  if exists(select 1 from public.payments p join public.orders o
    on o.id=p.order_id and o.shop_id=p.shop_id
    left join public.payment_methods m on m.id=p.payment_method_id and m.shop_id=p.shop_id
    where o.shop_id=p_shop and o.business_day_id=p_day and o.status='DONE'
      and (m.id is null or m.logic_type is distinct from p.logic_type_snapshot or
        ((not m.requires_reconciliation or not m.active) and m.logic_type in ('CASH','DIGITAL','CARD')))) then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:changed_payment_method';
  end if;
  select coalesce(sum(amount_minor),0) into v_cash_expenses from public.expenses
    where shop_id=p_shop and business_day_id=p_day and kind='MANUAL'
      and paid_from='CASH' and deleted_at is null;
  select coalesce(sum(a.amount_minor),0) into v_purchase_cash
    from private.direct_purchase_payments a join private.direct_purchases p on p.id=a.purchase_id
    where a.business_day_id=p_day and p.shop_id=p_shop and a.paid_from='CASH';
  select count(*),count(*) filter(where logic_type='CASH') into v_method_count,v_cash_methods
    from private.tux_required_reconciliation_methods_v2(p_shop,p_day,v_reconciliation);
  select count(*) into v_line_count from public.reconciliation_lines
    where shop_id=p_shop and reconciliation_id=v_reconciliation;
  if v_method_count=0 or v_line_count<>v_method_count or
     ((v_cash_expenses+v_purchase_cash)<>0 and v_cash_methods<>1) then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:reconciliation_method_set';
  end if;
  -- Every required method must have exactly one matching line. A new unused
  -- post-opening card/digital method is not a fabricated zero count.
  if exists(
    select 1 from private.tux_required_reconciliation_methods_v2(p_shop,p_day,v_reconciliation) m
    left join public.reconciliation_lines l on l.payment_method_id=m.id
      and l.shop_id=p_shop and l.reconciliation_id=v_reconciliation
    where (l.payment_method_id is null or l.logic_type_snapshot<>m.logic_type
        or l.actual_minor<0 or l.difference_minor<>l.actual_minor-l.expected_minor
        or l.expected_minor::numeric is distinct from
          (select coalesce(sum(p.allocated_minor),0)
             from public.payments p join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
             where p.shop_id=p_shop and o.business_day_id=p_day and o.status='DONE'
               and p.payment_method_id=m.id)
          -case when m.logic_type='CASH' then v_cash_expenses+v_purchase_cash else 0 end)
  ) then raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:expected_amount'; end if;
end $$;
revoke all on function private.assert_tux_business_day_financial_snapshot_v1(uuid,uuid) from public,anon,authenticated,service_role;

-- Additive read for activation gate. Keep v3 and historical snapshot/fingerprint intact.
create function public.read_tux_operations_business_day_snapshot_v4(p_auth_user_id uuid,p_device_id uuid,p_local_day_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb; v_version integer; v_status text;
begin
 result:=public.read_tux_operations_business_day_snapshot_v3(p_auth_user_id,p_device_id,p_local_day_id);
 if result->>'openDayId' is null then v_status:='NONE';else
  select configuration_version into v_version from private.business_day_opening_reconciliation_authority where business_day_id=(result->>'openDayId')::uuid and shop_id=(result->>'shopId')::uuid;
  if not found then v_status:='LEGACY';elsif v_version is null then v_status:='MISSING';else v_status:='CAPTURED';end if;
 end if;
 return result||pg_catalog.jsonb_build_object('openingConfigurationVersion',v_version,'openingConfigurationAuthority',v_status);
end $$;
revoke all on function public.read_tux_operations_business_day_snapshot_v4(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.read_tux_operations_business_day_snapshot_v4(uuid,uuid,uuid) to service_role;
commit;
