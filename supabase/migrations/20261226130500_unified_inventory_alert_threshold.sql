-- One canonical alert threshold in base units. Preserve legacy positive reorder
-- triggers only when an item previously had no configured threshold. Never overwrite
-- an explicit zero or an existing threshold. Definition version fences stale edits.
update public.inventory_items i
set low_stock_threshold_micros=p.reorder_point_base, definition_version=i.definition_version+1, updated_at=now()
from public.inventory_replenishment_settings p
where p.inventory_item_id=i.id and p.shop_id=i.shop_id
  and i.active and i.low_stock_threshold_micros is null and p.reorder_point_base>0;

-- One shared aggregate for dashboard snapshot and lightweight live stock polling.
create or replace function private.inventory_stock_alert_counts_v1(p_shop_ids uuid[])
returns table(low_stock_count bigint,out_of_stock_count bigint)
language sql stable set search_path=pg_catalog,public as $$
  with balances as (
    select i.id,i.low_stock_threshold_micros,
      coalesce(sum(m.quantity_delta_micros),0)-coalesce(sum(m.reserved_delta_micros),0) available
    from public.inventory_items i
    left join public.inventory_movements m on m.shop_id=i.shop_id and m.inventory_item_id=i.id
    where i.active and i.shop_id=any(p_shop_ids)
    group by i.id,i.low_stock_threshold_micros
  )
  select case when count(*)=0 then null else count(*) filter(where available>0 and available<=low_stock_threshold_micros) end,
         case when count(*)=0 then null else count(*) filter(where available<=0) end
  from balances
$$;
revoke all on function private.inventory_stock_alert_counts_v1(uuid[]) from public,anon,authenticated;

create or replace function public.read_admin_stock_alert_counts_v1(p_actor_employee_id uuid,p_shop_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare v_shop uuid; v_counts record;
begin
  if p_shop_ids is null or cardinality(p_shop_ids) not between 1 and 50
    or (select count(distinct id) from unnest(p_shop_ids) id)<>cardinality(p_shop_ids) then
    return jsonb_build_object('ok',false,'code','dashboard_scope_invalid');
  end if;
  foreach v_shop in array p_shop_ids loop
    if not exists(select 1 from public.resolve_admin_authorization_v1(p_actor_employee_id,v_shop,'reports.view') a where a.authorized)
      or not exists(select 1 from public.resolve_admin_authorization_v1(p_actor_employee_id,v_shop,'inventory.view') a where a.authorized) then
      return jsonb_build_object('ok',false,'code','permission_forbidden');
    end if;
  end loop;
  select * into v_counts from private.inventory_stock_alert_counts_v1(p_shop_ids);
  return jsonb_build_object('ok',true,'lowStockCount',v_counts.low_stock_count,'outOfStockCount',v_counts.out_of_stock_count);
end;
$$;
revoke all on function public.read_admin_stock_alert_counts_v1(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.read_admin_stock_alert_counts_v1(uuid,uuid[]) to service_role;

-- Home uses the same available ledger quantity and includes both tracking modes.
create or replace function public.admin_plan7_dashboard_metrics_v1(
  p_actor_employee_id uuid,p_shop_ids uuid[],p_start_date date,p_end_date date
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare
  v_shop uuid; v_business_id uuid; v_authorized boolean; v_role text;
  v_can_approve boolean:=true; v_profit jsonb;
  v_can_finance boolean:=true; v_can_inventory boolean:=true;
  v_can_staff boolean:=true; v_can_delivery boolean:=true;
  v_can_catalog boolean:=true;
  v_result jsonb;
begin
  if p_shop_ids is null or cardinality(p_shop_ids) not between 1 and 50
     or (select count(distinct id) from unnest(p_shop_ids) id)<>cardinality(p_shop_ids)
     or p_start_date is null or p_end_date is null or p_end_date<p_start_date
     or p_end_date-p_start_date>31 then
    return jsonb_build_object('ok',false,'code','dashboard_scope_invalid');
  end if;
  foreach v_shop in array p_shop_ids loop
    select a.business_id,a.authorized,a.employee_role
    into v_business_id,v_authorized,v_role
    from public.resolve_admin_authorization_v1(
      p_actor_employee_id,v_shop,'reports.view') a;
    if not coalesce(v_authorized,false) or v_business_id is null then
      return jsonb_build_object('ok',false,'code','permission_forbidden');
    end if;
    v_can_approve := v_can_approve and exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop,'approvals.review') a where a.authorized);
    v_can_finance := v_can_finance and exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop,'finance.view') a where a.authorized);
    v_can_inventory := v_can_inventory and exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop,'inventory.view') a where a.authorized);
    v_can_staff := v_can_staff and exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop,'staff.view') a where a.authorized);
    v_can_delivery := v_can_delivery and exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop,'delivery.view') a where a.authorized);
    v_can_catalog := v_can_catalog and exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop,'catalog.view') a where a.authorized);
  end loop;
  if v_can_finance then
    v_profit:=public.admin_finance_report_query_v2(
      p_actor_employee_id,p_shop_ids,'profit',
      p_start_date,p_end_date,1,0,null::text,'{}'::jsonb);
    if v_profit->>'ok'<>'true' then return v_profit; end if;
  else
    v_profit := '{}'::jsonb;
  end if;

  with scope_orders as (
    select o.id,o.shop_id,o.created_at,o.source,o.status,
      o.order_type_behavior_snapshot from public.orders o
    where o.shop_id=any(p_shop_ids)
      and o.created_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
      and o.created_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')
  ),
  cash_events as (
    select o.shop_id,o.source,(o.created_at at time zone 'Africa/Cairo')::date event_date,
      p.allocated_minor::numeric amount_minor
    from public.payments p join public.orders o
      on o.id=p.order_id and o.shop_id=p.shop_id
    where o.shop_id=any(p_shop_ids)
      and o.created_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
      and o.created_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')
    union all
    select r.shop_id,o.source,(r.created_at at time zone 'Africa/Cairo')::date,
      -r.amount_minor::numeric
    from public.admin_order_refunds r join public.orders o
      on o.id=r.order_id and o.shop_id=r.shop_id
    where r.business_id=v_business_id and r.shop_id=any(p_shop_ids)
      and r.state='POSTED'
      and r.created_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
      and r.created_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')
  ),
  stock_alerts as (
    select * from private.inventory_stock_alert_counts_v1(p_shop_ids) where v_can_inventory
  ),
  product_rank as (
    select oi.product_id,oi.product_name_snapshot label,
      coalesce(sum(oi.quantity),0)::bigint quantity,
      coalesce(sum(oi.quantity*oi.unit_price_minor),0)::bigint sales_minor
    from public.order_items oi join scope_orders o
      on o.id=oi.order_id and o.shop_id=oi.shop_id
    where o.status in ('DONE','ACTIVE')
      and exists (select 1 from public.payments p
        where p.shop_id=o.shop_id and p.order_id=o.id
          and p.allocated_minor>0)
      -- A partially paid order counts its item quantity once, never per payment.
    group by oi.product_id,oi.product_name_snapshot
    order by quantity desc,sales_minor desc,oi.product_id
    limit 5
  ),
  shop_totals as (
    select s.id,s.name,
      (select count(*) from scope_orders o where o.shop_id=s.id) order_count,
      (select coalesce(sum(e.amount_minor),0)::bigint
       from cash_events e where e.shop_id=s.id) net_sales_minor
    from public.shops s where s.id=any(p_shop_ids)
  )
  select jsonb_build_object(
    'ok',true,
    'periodStart',p_start_date,'periodEnd',p_end_date,
    'orderCount',(select count(*) from scope_orders),
    'netSalesMinor',(select coalesce(sum(e.amount_minor),0)::bigint from cash_events e),
    'averageOrderMinor',(select case when count(*)=0 then null else
      round((select coalesce(sum(e.amount_minor),0) from cash_events e)/count(*))::bigint end
      from (select distinct p.order_id
        from public.payments p
        join scope_orders paid on paid.id=p.order_id and paid.shop_id=p.shop_id
      ) paid_orders),
    'estimatedOperatingProfitMinor',case when v_can_finance
      then v_profit->'summary'->'totalAmountMinor' else null end,
    'lowStockCount',(select low_stock_count from stock_alerts),
    'outOfStockCount',(select out_of_stock_count from stock_alerts),
    'failedOnlineOrderCount',(select count(*) from public.online_order_requests r
      where r.shop_id=any(p_shop_ids) and r.status='REJECTED'
      and r.resolved_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
      and r.resolved_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')),
    'pendingApprovalCount',case when v_can_approve then
      (select count(*) from public.admin_approval_requests ar
       where ar.business_id=v_business_id and ar.status='PENDING'
       and (ar.shop_id=any(p_shop_ids) or
         (ar.shop_id is null and v_role in ('OWNER','ADMIN')))
       and (ar.expires_at is null or ar.expires_at>now()))
      else null end,
    'deliveryOpenCount',case when v_can_delivery then (select count(*) from scope_orders o
      where o.order_type_behavior_snapshot='DELIVERY' and o.status='ACTIVE') else null end,
    'staffOnShiftCount',case when v_can_staff then (select count(distinct a.employee_id)
      from public.attendance_events a
      where a.business_id=v_business_id and a.shop_id=any(p_shop_ids)
        and a.event_type='SESSION_START'
        and not exists(select 1 from public.attendance_events ended
          where ended.business_id=a.business_id and ended.shop_id=a.shop_id
            and ended.worker_session_id=a.worker_session_id
            and ended.event_type='SESSION_END'
            and ended.occurred_at>=a.occurred_at)) else null end,
    'salesTrend',(select coalesce(jsonb_agg(jsonb_build_object(
        'date',d.day::date,'netSalesMinor',coalesce(t.net_minor,0))
        order by d.day),'[]'::jsonb)
      from generate_series(p_start_date,p_end_date,interval '1 day') d(day)
      left join (select event_date,sum(amount_minor)::bigint net_minor
        from cash_events group by event_date) t on t.event_date=d.day::date),
    'topProducts',case when v_can_catalog then (select coalesce(jsonb_agg(jsonb_build_object(
        'name',p.label,'quantity',p.quantity,'recordedSalesMinor',p.sales_minor)
        order by p.quantity desc,p.sales_minor desc),'[]'::jsonb) from product_rank p)
      else '[]'::jsonb end,
    'sourceMix',(select coalesce(jsonb_agg(jsonb_build_object(
        'source',a.source,'orderCount',a.orders)
        order by a.source),'[]'::jsonb) from (
        select o.source,count(*) orders from scope_orders o group by o.source) a),
    'shopComparison',(select coalesce(jsonb_agg(jsonb_build_object(
        'shopName',s.name,'orderCount',s.order_count,
        'netSalesMinor',s.net_sales_minor)
        order by s.name),'[]'::jsonb) from shop_totals s)
  ) into v_result;
  return v_result;
end;
$$;
revoke all on function public.admin_plan7_dashboard_metrics_v1(uuid,uuid[],date,date)
  from public,anon,authenticated;
grant execute on function public.admin_plan7_dashboard_metrics_v1(uuid,uuid[],date,date)
  to service_role;
