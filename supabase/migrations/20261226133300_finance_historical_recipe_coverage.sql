-- An empty or partial historic recipe is not evidence that food was free.
-- Never use the current catalog to price or complete a historic sold product.
create or replace function private.order_recipe_cost_coverage_missing_v1(
  p_shop_id uuid,p_order_id uuid,p_configuration_version integer
) returns boolean language sql stable
set search_path=pg_catalog,public as $$
  select case when p_configuration_version is null then exists(
    select 1 from public.order_items oi where oi.shop_id=p_shop_id and oi.order_id=p_order_id
  ) else (
  with recipe_snapshot as (
    select s.bundle_json #> '{snapshot,recipeLines}' recipe_lines,
           s.bundle_json #> '{snapshot,modifiers}' modifiers
      from public.operations_configuration_snapshots s
      where s.shop_id=p_shop_id and s.version=p_configuration_version
  ), product_uses as (
    select oi.product_id,oi.quantity::numeric quantity
      from public.order_items oi where oi.shop_id=p_shop_id and oi.order_id=p_order_id
    union all
    select ob.beverage_product_id,1::numeric
      from public.order_items oi join public.order_item_combo_beverages ob
        on ob.order_item_id=oi.id and ob.shop_id=oi.shop_id
      where oi.shop_id=p_shop_id and oi.order_id=p_order_id
    union all
    select (md.value->>'standaloneProductId')::uuid,(om.quantity::numeric*oi.quantity)
      from public.order_items oi join public.order_item_modifiers om
        on om.order_item_id=oi.id and om.shop_id=oi.shop_id
      cross join recipe_snapshot rs
      join lateral jsonb_array_elements(case when jsonb_typeof(rs.modifiers)='array'
        then rs.modifiers else '[]'::jsonb end) md
        on md.value->>'id'=om.modifier_id::text
      where oi.shop_id=p_shop_id and oi.order_id=p_order_id
        and md.value->>'standaloneProductId' is not null
  ), recipes as (
    select pu.product_id,(rl.value->>'inventoryItemId')::uuid item_id,
           (rl.value->>'quantityMicros')::numeric*pu.quantity required
      from product_uses pu cross join recipe_snapshot rs
      join lateral jsonb_array_elements(case when jsonb_typeof(rs.recipe_lines)='array'
        then rs.recipe_lines else '[]'::jsonb end) rl
        on rl.value->>'productId'=pu.product_id::text
      where (rl.value->>'quantityMicros')::numeric>0
  ), expected as (
    select item_id,sum(required) required from recipes group by item_id
  )
  select exists (
    select 1 from product_uses pu
      where not exists(select 1 from recipes r where r.product_id=pu.product_id)
  ) or exists (
    select 1 from expected ex
      where ex.required > coalesce((
        select sum(-m.quantity_delta_micros::numeric)
        from public.inventory_movements m
        where m.shop_id=p_shop_id and m.order_id=p_order_id and m.inventory_item_id=ex.item_id
          and m.movement_type='ORDER_CONSUMPTION' and m.unit_cost_minor is not null
      ),0)
  )
  ) end;
$$;
revoke all on function private.order_recipe_cost_coverage_missing_v1(uuid,uuid,integer) from public,anon,authenticated;

create or replace function public.admin_finance_report_query_v2(
  p_actor_employee_id uuid,
  p_shop_ids uuid[],
  p_area text,
  p_start_date date,
  p_end_date date,
  p_page_limit integer,
  p_offset integer,
  p_source text,
  p_context jsonb
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare
  v_business_id uuid;
  v_shop_id uuid;
  v_authorized boolean;
  v_subject jsonb;
  v_rows jsonb;
  v_summary jsonb;
  v_area text:=p_area;
begin
  if p_shop_ids is null or cardinality(p_shop_ids)=0 or cardinality(p_shop_ids)>50
    or (select count(distinct x) from unnest(p_shop_ids) x)<>cardinality(p_shop_ids)
    or p_start_date is null or p_end_date is null
    or p_end_date<p_start_date or p_end_date-p_start_date>730
    or p_page_limit not between 1 and 100 or p_offset not between 0 and 20000
    or (p_source is not null and p_source not in ('POS','ONLINE'))
    or (p_source is not null and v_area not in ('sales','payments','products','customers','delivery','tax','refunds','shop-comparison','loyalty','promotions'))
    or v_area not in ('sales','profit','products','inventory-consumption',
      'waste','theoretical-variance','margin-variance','purchasing',
      'customers','payments','expenses','staff','delivery','refunds',
      'tax','end-day','bank-cash','shop-comparison',
      'loyalty','promotions','segments','attendance') then
    return jsonb_build_object('ok',false,'code','report_filters_invalid');
  end if;

  if p_context is null or jsonb_typeof(p_context)<>'object'
      or exists (select 1 from jsonb_object_keys(p_context) k where k not in
        ('orderTypeId','paymentMethodId','workerId','employeeId','customerId',
         'productId','categoryId','promotionId','supplierId','deliveryZoneId','status'))
      or (p_context<>'{}'::jsonb and v_area not in
        ('sales','payments','products','customers','delivery','tax','refunds',
         'shop-comparison','loyalty','promotions','purchasing','staff','attendance','segments'))
      or (v_area='purchasing' and (p_context - 'supplierId' - 'status') <> '{}'::jsonb)
      or (v_area in ('staff','attendance') and
           (p_context - 'workerId' - 'employeeId' - 'status') <> '{}'::jsonb)
      or (v_area='segments' and (p_context - 'customerId') <> '{}'::jsonb)
  then return jsonb_build_object('ok',false,'code','report_context_invalid'); end if;

  foreach v_shop_id in array p_shop_ids loop
    select a.business_id,a.authorized into v_business_id,v_authorized
    from public.resolve_admin_authorization_v1(
      p_actor_employee_id,v_shop_id,'reports.view') a;
    if not coalesce(v_authorized,false) or v_business_id is null then
      return jsonb_build_object('ok',false,'code','permission_forbidden');
    end if;
    if not exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop_id,
        private.plan7_report_required_permission_v1(v_area)) a where a.authorized
    ) then
      return jsonb_build_object('ok',false,'code','permission_forbidden');
    end if;
    if not private.plan7_report_context_allowed_v1(
      p_actor_employee_id,v_shop_id,p_context) then
      return jsonb_build_object('ok',false,'code','permission_forbidden');
    end if;
  end loop;

  with facts as (
    select p.id::text source_id,p.shop_id,o.created_at occurred_at,
      'payment'::text source_kind,p.payment_method_label_snapshot label,
      p.allocated_minor::numeric amount_minor,1::bigint quantity,
      o.source order_source,
      case when v_area='profit' and p.allocated_minor>0
        and not (o.status='CANCELLED' and o.cancellation_food_prepared is false)
        then private.order_recipe_cost_coverage_missing_v1(o.shop_id,o.id,o.configuration_version)
        else false end cost_missing
    from public.payments p
    join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
    where v_area in ('sales','profit','payments','shop-comparison')
      and p.shop_id=any(p_shop_ids)
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
      and (p_context->>'paymentMethodId' is null or p.payment_method_id::text=p_context->>'paymentMethodId')
    union all
    select r.id::text,r.shop_id,r.created_at,
      'refund',r.reason_label_snapshot,
      -r.amount_minor::numeric,-1::bigint,o.source,false
    from public.admin_order_refunds r
    join public.orders o on o.id=r.order_id and o.shop_id=r.shop_id
    where v_area in ('sales','profit','refunds','shop-comparison')
      and r.business_id=v_business_id and r.shop_id=any(p_shop_ids)
      and r.state='POSTED' and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
      and (p_context->>'paymentMethodId' is null or r.payment_id in
        (select pay.id from public.payments pay where pay.shop_id=r.shop_id
           and pay.payment_method_id::text=p_context->>'paymentMethodId'))
    union all
    select oi.id::text,oi.shop_id,o.created_at,'order-item',
      oi.product_name_snapshot,
      (oi.unit_price_minor::numeric*oi.quantity),oi.quantity::bigint,
      o.source,false
    from public.order_items oi
    join public.orders o on o.id=oi.order_id and o.shop_id=oi.shop_id
    where v_area='products' and oi.shop_id=any(p_shop_ids)
      and o.status in ('ACTIVE','DONE')
      and exists (
        select 1 from public.payments paid
        where paid.shop_id=oi.shop_id and paid.order_id=oi.order_id
          and paid.allocated_minor>0
      )
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
      and (p_context->>'productId' is null or oi.product_id::text=p_context->>'productId')
      and (p_context->>'categoryId' is null or exists (
        select 1 from public.products prod where prod.shop_id=oi.shop_id
        and prod.id=oi.product_id and prod.category_id::text=p_context->>'categoryId'))
    union all
    select m.id::text,m.shop_id,m.created_at,'inventory-movement',
      coalesce(i.name,m.movement_type),
      case when m.unit_cost_minor is not null then
        round(case when v_area='profit'
          then m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000
          else -m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000 end)
        else null::numeric end,
      m.quantity_delta_micros::bigint,null::text,
      m.unit_cost_minor is null
    from public.inventory_movements m
    left join public.inventory_items i on i.id=m.inventory_item_id
      and i.shop_id=m.shop_id
    where m.shop_id=any(p_shop_ids)
      and ((v_area in ('inventory-consumption','profit')
             and m.movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL'))
        or (v_area='waste' and m.movement_type='WASTE')
        or (v_area='theoretical-variance'
             and m.movement_type in ('STOCKTAKE_ADJUSTMENT','ADMIN_ADJUSTMENT'))
        or (v_area='margin-variance'
             and m.movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL')))
    union all
    select po.id::text,po.shop_id,po.created_at,'purchase-order',
      coalesce(po.reference,po.status),null::numeric,1::bigint,null::text,true
    from public.purchase_orders po
    where v_area='purchasing' and po.business_id=v_business_id
      and po.shop_id=any(p_shop_ids)
      and (p_context->>'supplierId' is null or po.supplier_id::text=p_context->>'supplierId')
      and (p_context->>'status' is null or po.status=p_context->>'status')
    union all
    select o.id::text,o.shop_id,o.created_at,'customer-order',
      coalesce(o.customer_name_snapshot,'Customer order'),
      o.total_minor::numeric,1::bigint,o.source,false
    from public.orders o where v_area='customers' and o.shop_id=any(p_shop_ids)
      and o.customer_contact_id is not null
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
    union all
    select o.id::text,o.shop_id,o.created_at,'delivery-order',
      coalesce(o.delivery_zone_label_snapshot,'Delivery'),
      o.final_delivery_fee_minor::numeric,1::bigint,o.source,false
    from public.orders o where v_area='delivery' and o.shop_id=any(p_shop_ids)
      and o.order_type_behavior_snapshot='DELIVERY'
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
    union all
    select o.id::text,o.shop_id,o.created_at,'tax-service',
      'Tax and service charge',
      (o.tax_minor+o.service_charge_minor)::numeric,1::bigint,o.source,false
    from public.orders o where v_area='tax' and o.shop_id=any(p_shop_ids)
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
    union all
    select ar.id::text,ar.shop_id,ar.created_at,'return',
      concat('Merchandise return: ',ar.reason_label_snapshot),
      null::numeric,1::bigint,o.source,false
    from public.admin_order_returns ar
    join public.orders o on o.id=ar.order_id and o.shop_id=ar.shop_id
    where v_area='refunds' and ar.business_id=v_business_id
      and ar.shop_id=any(p_shop_ids) and ar.state='POSTED'
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
    union all
    select l.id::text,l.shop_id,l.created_at,'loyalty-event',
      concat('Loyalty: ',l.event_type),
      l.monetary_value_minor::numeric,l.points_delta::bigint,
      o.source,false
    from public.loyalty_ledger l
    left join public.orders o on o.id=l.order_id and o.shop_id=l.shop_id
    where v_area='loyalty' and l.business_id=v_business_id
      and l.shop_id=any(p_shop_ids)
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
    union all
    select u.id::text,u.shop_id,u.created_at,'promotion-use',
      concat('Promotion usage: ',u.event_type),
      null::numeric,u.usage_delta::bigint,o.source,false
    from public.promotion_usage_ledger u
    left join public.orders o on o.id=u.order_id and o.shop_id=u.shop_id
    where v_area='promotions' and u.business_id=v_business_id
      and u.shop_id=any(p_shop_ids)
      and (p_context->>'promotionId' is null or u.promotion_id::text=p_context->>'promotionId')
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
    union all
    select cs.id::text,cc.shop_id,cs.assigned_at,'customer-segment',
      concat('Segment: ',cs.segment_key),
      null::numeric,1::bigint,null::text,false
    from public.customer_segments cs
    join lateral (
      select c.shop_id,c.id from public.customer_contacts c
      where c.canonical_customer_id=cs.canonical_customer_id
        and c.shop_id=any(p_shop_ids)
      order by c.shop_id limit 1
    ) cc on true
    where v_area='segments' and cs.business_id=v_business_id
      and (p_context->>'customerId' is null or cc.id::text=p_context->>'customerId')
      and p_source is null
    union all
    select ae.id::text,ae.shop_id,ae.occurred_at,'attendance-event',
      concat('Attendance: ',coalesce(w.display_name,'Worker'),' / ',ae.event_type),
      null::numeric,1::bigint,null::text,false
    from public.attendance_events ae
    left join public.workers w on w.id=ae.worker_id and w.shop_id=ae.shop_id
    where v_area in ('staff','attendance') and ae.business_id=v_business_id
      and ae.shop_id=any(p_shop_ids) and p_source is null
      and (p_context->>'workerId' is null or ae.worker_id::text=p_context->>'workerId')
      and (p_context->>'employeeId' is null or ae.employee_id::text=p_context->>'employeeId')
      and (p_context->>'status' is null or ae.event_type=p_context->>'status')
    union all
    select fm.id::text,fm.shop_id,fm.created_at,'bank-fee',
      'Bank/settlement provider fee',fm.amount_minor::numeric,
      1::bigint,null::text,false
    from public.finance_movements fm
    where v_area in ('expenses','profit') and fm.business_id=v_business_id
      and fm.shop_id=any(p_shop_ids) and fm.movement_type='BANK_FEE'
    union all
    select e.id::text,e.shop_id,
      coalesce(details.expense_date::timestamp at time zone 'Africa/Cairo',
               e.created_at) as occurred_at,
      'expense',
      e.description,(-e.amount_minor)::numeric,1::bigint,null::text,false
    from public.expenses e
    -- PRIMARY KEY (shop_id,expense_id) guarantees no fan-out per expense.
    -- DATE is Cairo-local midnight; legacy rows retain posted-at Cairo-day fallback.
    left join public.admin_expense_finance_details details
      on details.shop_id=e.shop_id and details.expense_id=e.id
      and details.business_id=v_business_id
    where v_area in ('expenses','profit') and e.shop_id=any(p_shop_ids)
      and e.kind='MANUAL' and e.deleted_at is null
    union all
    select sp.staff_payment_record_id::text,sp.shop_id,sp.created_at,
      'staff-payment','Staff payment',
      -sp.paid_amount_minor::numeric,1::bigint,null::text,false
    from public.staff_payment_expense_events sp
    where v_area in ('expenses','staff','profit')
      and sp.business_id=v_business_id and sp.shop_id=any(p_shop_ids)
      and (p_context->>'employeeId' is null or sp.employee_id::text=p_context->>'employeeId')
      and p_context->>'workerId' is null and p_context->>'status' is null
    union all
    select fm.id::text,fm.shop_id,fm.created_at,'finance-movement',
      fm.movement_type,fm.amount_minor::numeric,1::bigint,null::text,false
    from public.finance_movements fm
    where v_area='bank-cash' and fm.business_id=v_business_id
      and fm.shop_id=any(p_shop_ids)
    union all
    select z.id::text,z.shop_id,z.finalized_at,'financial-z',
      'Finalized Z',nullif(z.snapshot->>'estimatedOperatingProfitMinor','')::numeric,
      1::bigint,null::text,
      (z.snapshot->>'estimatedOperatingProfitMinor') is null
    from public.end_day_financial_snapshots z
    where v_area='end-day' and z.business_id=v_business_id
      and z.shop_id=any(p_shop_ids)
  ),
  scoped as (
    select f.* from facts f
    where f.occurred_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
      and f.occurred_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')
  ),
  aggregate as (
    select count(*) event_count,coalesce(sum(amount_minor),0) total_minor,
      count(*) filter(where cost_missing) incomplete_cost_events,
      coalesce(sum(quantity),0) total_quantity
    from scoped
  ),
  page as (
    select f.source_id,f.shop_id,f.occurred_at,f.source_kind,f.label,
      f.amount_minor,f.quantity,f.order_source,f.cost_missing
    from scoped f
    order by f.occurred_at desc,f.source_id desc
    limit p_page_limit offset p_offset
  )
  select
    jsonb_build_object(
      'eventCount',a.event_count,
      'orderCount',(
        select count(*) from public.orders o
        where o.shop_id=any(p_shop_ids)
          and o.created_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
          and o.created_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')
          and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
      ),
      'totalAmountMinor',
        case when a.incomplete_cost_events>0
          and v_area in ('profit','inventory-consumption','waste','margin-variance')
          then null else a.total_minor end,
      'totalQuantity',a.total_quantity,'incompleteCostEvents',a.incomplete_cost_events,
      'coverageNote',
        case when v_area='profit' and a.incomplete_cost_events>0 then
          'Verified historical recipe and consumption coverage is incomplete; operating profit is unavailable'
        when v_area='profit' then
          'Calendar estimate: sales by order date; recorded consumption and refunds by event date; expenses by recorded accounting date for current reports. Use End Day for business-shift totals.'
        when v_area='margin-variance' then
          'Recorded inventory cost movements only; theoretical margin baseline unavailable'
        when v_area='theoretical-variance' then
          'Stocktake/adjustment movements, not inferred theoretical usage'
        when v_area='purchasing' then
          'Order count only; received cost requires authoritative receipt valuation'
        when v_area='refunds' then
          'Posted returns are shown as events, not additional cash refunds'
        when v_area='promotions' then
          'Usage events are counted without inventing discount valuation'
        when v_area='segments' then
          'Only canonical customers with a contact in an authorized shop are included'
        else null end),
    coalesce((select jsonb_agg(jsonb_build_object(
      'id',p.source_id,'shopId',p.shop_id,'occurredAt',p.occurred_at,
      'sourceKind',p.source_kind,'label',p.label,
      'amountMinor',p.amount_minor,'quantity',p.quantity,
      'orderSource',p.order_source,'costMissing',p.cost_missing)
      order by p.occurred_at desc,p.source_id desc) from page p),'[]'::jsonb)
  into v_summary,v_rows from aggregate a;

  return jsonb_build_object('ok',true,'area',v_area,
    'fromDate',p_start_date,'toDate',p_end_date,
    'shopIds',p_shop_ids,'source',p_source,
    'summary',v_summary,'rows',v_rows,
    'nextOffset',case when jsonb_array_length(v_rows)=p_page_limit
      then p_offset+p_page_limit else null end);
end;
$$;
revoke all on function public.admin_finance_report_query_v2(uuid,uuid[],text,date,date,integer,integer,text,jsonb)
  from public,anon,authenticated;
grant execute on function public.admin_finance_report_query_v2(uuid,uuid[],text,date,date,integer,integer,text,jsonb)
  to service_role;

create or replace function public.finance_day_report_v1(
  p_actor_employee_id uuid,p_shop_id uuid,p_business_day_id uuid
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare
  v_business_id uuid;
  v_authorized boolean;
  v_day public.business_days%rowtype;
  v_orders bigint;
  v_gross bigint;
  v_discounts bigint;
  v_tax bigint;
  v_service bigint;
  v_delivery bigint;
  v_pos bigint;
  v_online bigint;
  v_allocated bigint;
  v_refunds bigint;
  v_cash bigint;
  v_cash_refunds bigint;
  v_expenses bigint;
  v_staff_expenses bigint;
  v_bank_fees bigint;
  v_cogs bigint;
  v_missing bigint;
  v_waste bigint;
  v_unmapped bigint;
  v_adjustments bigint;
  v_breakdown jsonb;
  v_reconciliations jsonb;
  v_recon_missing bigint;
begin
  select a.business_id,a.authorized into v_business_id,v_authorized
  from public.resolve_admin_authorization_v1(
    p_actor_employee_id,p_shop_id,'finance.view') a;
  if not coalesce(v_authorized,false) or v_business_id is null then
    return jsonb_build_object('ok',false,'code','permission_forbidden');
  end if;
  select * into v_day from public.business_days
  where shop_id=p_shop_id and id=p_business_day_id;
  if not found then return jsonb_build_object('ok',false,'code','finance_day_not_found'); end if;

  select count(*),coalesce(sum(o.total_minor),0),coalesce(sum(o.discount_minor),0),
    coalesce(sum(o.tax_minor),0),coalesce(sum(o.service_charge_minor),0),
    coalesce(sum(o.final_delivery_fee_minor),0),
    count(*) filter(where o.source='POS'),
    count(*) filter(where o.source='ONLINE')
  into v_orders,v_gross,v_discounts,v_tax,v_service,v_delivery,v_pos,v_online
  from public.orders o where o.shop_id=p_shop_id and o.business_day_id=v_day.id;

  select coalesce(sum(p.allocated_minor),0),
    coalesce(sum(p.allocated_minor) filter(where p.logic_type_snapshot='CASH'),0)
  into v_allocated,v_cash
  from public.payments p join public.orders o
    on o.shop_id=p.shop_id and o.id=p.order_id
  where o.shop_id=p_shop_id and o.business_day_id=v_day.id;

  select coalesce(sum(r.amount_minor),0),
    coalesce(sum(r.amount_minor) filter(where p.logic_type_snapshot='CASH'),0)
  into v_refunds,v_cash_refunds
  from public.admin_order_refunds r
  join public.orders o on o.id=r.order_id and o.shop_id=r.shop_id
  join public.payments p on p.id=r.payment_id and p.shop_id=r.shop_id
  where r.business_id=v_business_id and r.shop_id=p_shop_id
    and o.business_day_id=v_day.id and r.state='POSTED';

  select coalesce(sum(e.amount_minor),0) into v_expenses
  from public.expenses e
  where e.shop_id=p_shop_id and e.business_day_id=v_day.id
    and e.kind='MANUAL' and e.deleted_at is null;

  select coalesce(sum(s.paid_amount_minor),0) into v_staff_expenses
  from public.staff_payment_expense_events s
  where s.business_id=v_business_id and s.shop_id=p_shop_id
    and s.created_at>=v_day.started_at
    and s.created_at<coalesce(v_day.ended_at,now());

  -- Provider fees are expenses, not transfers. Recognize fees on ledger posting
  -- within the business-day window without rewriting settled money movements.
  select coalesce(sum(-fm.amount_minor),0)::bigint into v_bank_fees
  from public.finance_movements fm
  where fm.business_id=v_business_id and fm.shop_id=p_shop_id
    and fm.movement_type='BANK_FEE'
    and fm.created_at>=v_day.started_at
    and fm.created_at<coalesce(v_day.ended_at,now());

  select count(*) filter(where m.unit_cost_minor is null),
    coalesce(round(sum(-m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000)),0)::bigint,
    coalesce(round(sum(
      case when m.movement_type='WASTE'
        then -m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000
        else 0 end
    )),0)::bigint
  into v_missing,v_cogs,v_waste
  from public.inventory_movements m
  where m.shop_id=p_shop_id and m.business_day_id=v_day.id
    and m.movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL','WASTE');
  -- Count distinct paid sales with unverified historical recipe/consumption
  -- coverage, in addition to recorded movements lacking valuation.
  v_missing:=v_missing+(
    select count(*) from public.orders o
    where o.shop_id=p_shop_id and o.business_day_id=v_day.id
      and not (o.status='CANCELLED' and o.cancellation_food_prepared is false)
      and exists(select 1 from public.payments p where p.shop_id=o.shop_id and p.order_id=o.id and p.allocated_minor>0)
      and private.order_recipe_cost_coverage_missing_v1(o.shop_id,o.id,o.configuration_version)
  );
  -- Waste is an expense-like exception, not consumption COGS.
  select coalesce(round(sum(-m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000)),0)::bigint
  into v_cogs from public.inventory_movements m
  where m.shop_id=p_shop_id and m.business_day_id=v_day.id
    and m.movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL');

  select count(*) into v_unmapped
  from public.payments p
  join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
  where o.shop_id=p_shop_id and o.business_day_id=v_day.id
    and p.allocated_minor>0 and not exists(
      select 1 from public.finance_movements fm
      where fm.business_id=v_business_id and fm.shop_id=p_shop_id
        and fm.source_kind='PAYMENT' and fm.source_id=p.id::text
        and fm.source_effect='SALE');

  select coalesce(jsonb_object_agg(label,minor), '{}'::jsonb)
  into v_breakdown from (
    select p.payment_method_label_snapshot as label,
      sum(p.allocated_minor)::bigint as minor
    from public.payments p join public.orders o
      on o.id=p.order_id and o.shop_id=p.shop_id
    where o.shop_id=p_shop_id and o.business_day_id=v_day.id
    group by p.payment_method_label_snapshot
  ) breakdown;

  select coalesce(jsonb_agg(jsonb_build_object(
    'cashierWorkerId',r.cashier_worker_id,
    'expectedMinor',r.expected_minor,'actualMinor',r.actual_minor,
    'varianceMinor',r.variance_minor,'reason',r.variance_reason,
    'postedAt',r.posted_at) order by r.posted_at,r.id),'[]'::jsonb)
  into v_reconciliations from public.cashier_reconciliations r
  where r.business_id=v_business_id and r.shop_id=p_shop_id
    and r.business_day_id=v_day.id;

  -- A cashier who handled only opening float or cash movements also requires
  -- a count; not just cash-payment operators. The canonical expectation list
  -- includes each real cash drawer with activity for the Operations day.
  select count(*) into v_recon_missing
  from jsonb_array_elements(
    coalesce(public.finance_cashier_expectations_v1(
      p_actor_employee_id,p_shop_id,v_day.id)->'cashiers','[]'::jsonb)
  ) as c(value)
  where (c.value->>'reconciled')::boolean is distinct from true;

  select coalesce(sum(a.amount_minor),0) into v_adjustments
  from public.financial_adjustments a
  join public.end_day_financial_snapshots z on z.id=a.snapshot_id
  where z.business_id=v_business_id and z.shop_id=p_shop_id
    and z.business_day_id=v_day.id;

  return jsonb_build_object(
    'ok',true,'reportKind','X','shopId',p_shop_id,'businessDayId',v_day.id,
    'businessDayStatus',v_day.status,'startedAt',v_day.started_at,
    'endedAt',v_day.ended_at,'orderCount',v_orders,
    'grossOrderTotalMinor',v_gross,'discountMinor',v_discounts,
    'taxMinor',v_tax,'serviceChargeMinor',v_service,
    'deliveryFeeMinor',v_delivery,'posOrderCount',v_pos,
    'onlineOrderCount',v_online,'allocatedPaymentsMinor',v_allocated,
    'postedRefundsMinor',v_refunds,'netSalesMinor',v_allocated-v_refunds,
    'cashPaymentsMinor',v_cash,'cashRefundsMinor',v_cash_refunds,
    'cashSalesNetMinor',v_cash-v_cash_refunds,
    'operatingExpensesMinor',v_expenses+v_bank_fees,
    'manualExpensesMinor',v_expenses,'staffPaymentsMinor',v_staff_expenses,
    'bankFeesMinor',v_bank_fees,
    'totalExpensesMinor',v_expenses+v_staff_expenses+v_bank_fees,
    'cogsMinor',case when v_missing>0 then null else v_cogs end,
    'estimatedOperatingProfitMinor',
       case when v_missing>0 then null
         else v_allocated-v_refunds-v_cogs-v_expenses-v_staff_expenses-v_bank_fees end,
    'wasteCostMinor',v_waste,'missingInventoryCostCount',v_missing,
    'unattributedPaymentCount',v_unmapped,
    'paymentBreakdown',v_breakdown,'cashierReconciliations',v_reconciliations,
    'missingCashierReconciliationCount',v_recon_missing,
    'postFinalizationAdjustmentsMinor',v_adjustments,
    'financialFinalized',exists(
      select 1 from public.end_day_financial_snapshots z
      where z.business_id=v_business_id and z.shop_id=p_shop_id
        and z.business_day_id=v_day.id)
  ) || private.plan7_shop_money_at_day_v1(v_business_id,p_shop_id,v_day.id);
end;
$$;

create or replace function public.admin_finance_report_query_v1(
  p_actor_employee_id uuid,
  p_shop_ids uuid[],
  p_area text,
  p_start_date date,
  p_end_date date,
  p_page_limit integer default 50,
  p_offset integer default 0,
  p_source text default null
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare
  v_business_id uuid;
  v_shop_id uuid;
  v_authorized boolean;
  v_subject jsonb;
  v_rows jsonb;
  v_summary jsonb;
  v_area text:=p_area;
begin
  if p_shop_ids is null or cardinality(p_shop_ids)=0 or cardinality(p_shop_ids)>50
    or (select count(distinct x) from unnest(p_shop_ids) x)<>cardinality(p_shop_ids)
    or p_start_date is null or p_end_date is null
    or p_end_date<p_start_date or p_end_date-p_start_date>730
    or p_page_limit not between 1 and 100 or p_offset not between 0 and 20000
    or (p_source is not null and p_source not in ('POS','ONLINE'))
    or (p_source is not null and v_area not in ('sales','payments','products','customers','delivery','tax','refunds','shop-comparison','loyalty','promotions'))
    or v_area not in ('sales','profit','products','inventory-consumption',
      'waste','theoretical-variance','margin-variance','purchasing',
      'customers','payments','expenses','staff','delivery','refunds',
      'tax','end-day','bank-cash','shop-comparison') then
    return jsonb_build_object('ok',false,'code','report_filters_invalid');
  end if;

  foreach v_shop_id in array p_shop_ids loop
    select a.business_id,a.authorized into v_business_id,v_authorized
    from public.resolve_admin_authorization_v1(
      p_actor_employee_id,v_shop_id,'reports.view') a;
    if not coalesce(v_authorized,false) or v_business_id is null then
      return jsonb_build_object('ok',false,'code','permission_forbidden');
    end if;
    if not exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop_id,
        private.plan7_report_required_permission_v1(v_area)) a where a.authorized
    ) then
      return jsonb_build_object('ok',false,'code','permission_forbidden');
    end if;
  end loop;

  with facts as (
    select p.id::text source_id,p.shop_id,o.created_at occurred_at,
      'payment'::text source_kind,p.payment_method_label_snapshot label,
      p.allocated_minor::numeric amount_minor,1::bigint quantity,
      o.source order_source,
      case when v_area='profit' and p.allocated_minor>0
        and not (o.status='CANCELLED' and o.cancellation_food_prepared is false)
        then private.order_recipe_cost_coverage_missing_v1(o.shop_id,o.id,o.configuration_version)
        else false end cost_missing
    from public.payments p
    join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
    where v_area in ('sales','profit','payments','shop-comparison')
      and p.shop_id=any(p_shop_ids)
      and (p_source is null or o.source=p_source)
    union all
    select r.id::text,r.shop_id,r.created_at,
      'refund',r.reason_label_snapshot,
      -r.amount_minor::numeric,-1::bigint,o.source,false
    from public.admin_order_refunds r
    join public.orders o on o.id=r.order_id and o.shop_id=r.shop_id
    where v_area in ('sales','profit','refunds','shop-comparison')
      and r.business_id=v_business_id and r.shop_id=any(p_shop_ids)
      and r.state='POSTED' and (p_source is null or o.source=p_source)
    union all
    select oi.id::text,oi.shop_id,o.created_at,'order-item',
      oi.product_name_snapshot,
      (oi.unit_price_minor::numeric*oi.quantity),oi.quantity::bigint,
      o.source,false
    from public.order_items oi
    join public.orders o on o.id=oi.order_id and o.shop_id=oi.shop_id
    where v_area='products' and oi.shop_id=any(p_shop_ids)
      and (p_source is null or o.source=p_source)
    union all
    select m.id::text,m.shop_id,m.created_at,'inventory-movement',
      coalesce(i.name,m.movement_type),
      case when m.unit_cost_minor is not null then
        round(case when v_area='profit'
          then m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000
          else -m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000 end)
        else null::numeric end,
      m.quantity_delta_micros::bigint,null::text,
      m.unit_cost_minor is null
    from public.inventory_movements m
    left join public.inventory_items i on i.id=m.inventory_item_id
      and i.shop_id=m.shop_id
    where m.shop_id=any(p_shop_ids)
      and ((v_area in ('inventory-consumption','profit')
             and m.movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL'))
        or (v_area='waste' and m.movement_type='WASTE')
        or (v_area='theoretical-variance'
             and m.movement_type in ('STOCKTAKE_ADJUSTMENT','ADMIN_ADJUSTMENT'))
        or (v_area='margin-variance'
             and m.movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL')))
    union all
    select po.id::text,po.shop_id,po.created_at,'purchase-order',
      coalesce(po.reference,po.status),null::numeric,1::bigint,null::text,true
    from public.purchase_orders po
    where v_area='purchasing' and po.business_id=v_business_id
      and po.shop_id=any(p_shop_ids)
    union all
    select o.id::text,o.shop_id,o.created_at,'customer-order',
      coalesce(o.customer_name_snapshot,'Customer order'),
      o.total_minor::numeric,1::bigint,o.source,false
    from public.orders o where v_area='customers' and o.shop_id=any(p_shop_ids)
      and o.customer_contact_id is not null
      and (p_source is null or o.source=p_source)
    union all
    select o.id::text,o.shop_id,o.created_at,'delivery-order',
      coalesce(o.delivery_zone_label_snapshot,'Delivery'),
      o.final_delivery_fee_minor::numeric,1::bigint,o.source,false
    from public.orders o where v_area='delivery' and o.shop_id=any(p_shop_ids)
      and o.order_type_behavior_snapshot='DELIVERY'
      and (p_source is null or o.source=p_source)
    union all
    select o.id::text,o.shop_id,o.created_at,'tax-service',
      'Tax and service charge',
      (o.tax_minor+o.service_charge_minor)::numeric,1::bigint,o.source,false
    from public.orders o where v_area='tax' and o.shop_id=any(p_shop_ids)
      and (p_source is null or o.source=p_source)
    union all
    select fm.id::text,fm.shop_id,fm.created_at,'bank-fee',
      'Bank/settlement provider fee',fm.amount_minor::numeric,
      1::bigint,null::text,false
    from public.finance_movements fm
    where v_area in ('expenses','profit') and fm.business_id=v_business_id
      and fm.shop_id=any(p_shop_ids) and fm.movement_type='BANK_FEE'
    union all
    select e.id::text,e.shop_id,e.created_at,'expense',
      e.description,(-e.amount_minor)::numeric,1::bigint,null::text,false
    from public.expenses e
    where v_area in ('expenses','profit') and e.shop_id=any(p_shop_ids)
      and e.kind='MANUAL' and e.deleted_at is null
    union all
    select sp.staff_payment_record_id::text,sp.shop_id,sp.created_at,
      'staff-payment','Staff payment',
      -sp.paid_amount_minor::numeric,1::bigint,null::text,false
    from public.staff_payment_expense_events sp
    where v_area in ('expenses','staff','profit')
      and sp.business_id=v_business_id and sp.shop_id=any(p_shop_ids)
    union all
    select fm.id::text,fm.shop_id,fm.created_at,'finance-movement',
      fm.movement_type,fm.amount_minor::numeric,1::bigint,null::text,false
    from public.finance_movements fm
    where v_area='bank-cash' and fm.business_id=v_business_id
      and fm.shop_id=any(p_shop_ids)
    union all
    select z.id::text,z.shop_id,z.finalized_at,'financial-z',
      'Finalized Z',nullif(z.snapshot->>'estimatedOperatingProfitMinor','')::numeric,
      1::bigint,null::text,
      (z.snapshot->>'estimatedOperatingProfitMinor') is null
    from public.end_day_financial_snapshots z
    where v_area='end-day' and z.business_id=v_business_id
      and z.shop_id=any(p_shop_ids)
  ),
  scoped as (
    select f.* from facts f
    where (f.occurred_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
      and f.occurred_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo'))
  ),
  aggregate as (
    select count(*) event_count,coalesce(sum(amount_minor),0) total_minor,
      count(*) filter(where cost_missing) incomplete_cost_events,
      coalesce(sum(quantity),0) total_quantity
    from scoped
  ),
  page as (
    select f.source_id,f.shop_id,f.occurred_at,f.source_kind,f.label,
      f.amount_minor,f.quantity,f.order_source,f.cost_missing
    from scoped f
    order by f.occurred_at desc,f.source_id desc
    limit p_page_limit offset p_offset
  )
  select
    jsonb_build_object(
      'eventCount',a.event_count,
      'orderCount',(
        select count(*) from public.orders o
        where o.shop_id=any(p_shop_ids)
          and o.created_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
          and o.created_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')
          and (p_source is null or o.source=p_source)
      ),
      'totalAmountMinor',
        case when a.incomplete_cost_events>0
          and v_area in ('profit','inventory-consumption','waste','margin-variance')
          then null else a.total_minor end,
      'totalQuantity',a.total_quantity,'incompleteCostEvents',a.incomplete_cost_events,
      'coverageNote',
        case when v_area='profit' and a.incomplete_cost_events>0 then
          'Verified historical recipe and consumption coverage is incomplete; operating profit is unavailable'
        when v_area='profit' then
          'Calendar estimate: sales by order date; recorded consumption and refunds by event date; expenses by posted date in this legacy report. Use End Day for business-shift totals.'
        when v_area='margin-variance' then
          'Recorded inventory cost movements only; theoretical margin baseline unavailable'
        when v_area='theoretical-variance' then
          'Stocktake/adjustment movements, not inferred theoretical usage'
        when v_area='purchasing' then
          'Order count only; received cost requires authoritative receipt valuation'
        else null end),
    coalesce((select jsonb_agg(jsonb_build_object(
      'id',p.source_id,'shopId',p.shop_id,'occurredAt',p.occurred_at,
      'sourceKind',p.source_kind,'label',p.label,
      'amountMinor',p.amount_minor,'quantity',p.quantity,
      'orderSource',p.order_source,'costMissing',p.cost_missing)
      order by p.occurred_at desc,p.source_id desc) from page p),'[]'::jsonb)
  into v_summary,v_rows from aggregate a;

  return jsonb_build_object('ok',true,'area',v_area,
    'fromDate',p_start_date,'toDate',p_end_date,
    'shopIds',p_shop_ids,'source',p_source,
    'summary',v_summary,'rows',v_rows,
    'nextOffset',case when jsonb_array_length(v_rows)=p_page_limit
      then p_offset+p_page_limit else null end);
end;
$$;
revoke all on function public.admin_finance_report_query_v1(uuid,uuid[],text,date,date,integer,integer,text)
  from public,anon,authenticated;
grant execute on function public.admin_finance_report_query_v1(uuid,uuid[],text,date,date,integer,integer,text)
  to service_role;
