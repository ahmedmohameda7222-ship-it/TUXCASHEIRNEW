-- Expand each historic recipe version once, then aggregate quantities set-wise.
-- This preserves the per-order coverage semantics, including actual known-cost
-- movement amounts, standalone modifier products, beverages, and null snapshots.
create or replace function private.simple_report_missing_recipe_count_v1(p_business uuid,p_shop uuid,p_from date,p_to date)
returns bigint language sql stable set search_path=pg_catalog,public,private as $$
  with paid_orders as materialized (
    select distinct o.id,o.configuration_version
    from private.simple_sales_facts_v1(p_business,p_shop,p_from,p_to) f
    join public.orders o on o.id=f.order_id and o.shop_id=p_shop
    where f.paid and not (o.status='CANCELLED' and o.cancellation_food_prepared is false)
  ), versions as (
    select distinct configuration_version from paid_orders where configuration_version is not null
  ), snapshots as materialized (
    select s.version,s.bundle_json #> '{snapshot,recipeLines}' recipe_lines,
      s.bundle_json #> '{snapshot,modifiers}' modifiers
    from public.operations_configuration_snapshots s join versions v on v.configuration_version=s.version
    where s.shop_id=p_shop
  ), recipe_defs as materialized (
    select s.version,rl.value->>'productId' product_id,rl.value->>'inventoryItemId' item_id,
      (rl.value->>'quantityMicros')::numeric quantity
    from snapshots s cross join lateral jsonb_array_elements(
      case when jsonb_typeof(s.recipe_lines)='array' then s.recipe_lines else '[]'::jsonb end) rl
    where (rl.value->>'quantityMicros')::numeric>0
  ), modifier_defs as materialized (
    select s.version,md.value->>'id' modifier_id,md.value->>'standaloneProductId' product_id
    from snapshots s cross join lateral jsonb_array_elements(
      case when jsonb_typeof(s.modifiers)='array' then s.modifiers else '[]'::jsonb end) md
    where md.value->>'standaloneProductId' is not null
  ), product_uses as materialized (
    select o.id order_id,o.configuration_version version,oi.product_id,oi.quantity::numeric quantity
    from paid_orders o join public.order_items oi on oi.order_id=o.id and oi.shop_id=p_shop
    union all
    select o.id,o.configuration_version,ob.beverage_product_id,1::numeric
    from paid_orders o join public.order_items oi on oi.order_id=o.id and oi.shop_id=p_shop
    join public.order_item_combo_beverages ob on ob.order_item_id=oi.id and ob.shop_id=oi.shop_id
    union all
    select o.id,o.configuration_version,md.product_id::uuid,om.quantity::numeric*oi.quantity
    from paid_orders o join public.order_items oi on oi.order_id=o.id and oi.shop_id=p_shop
    join public.order_item_modifiers om on om.order_item_id=oi.id and om.shop_id=oi.shop_id
    join modifier_defs md on md.version=o.configuration_version and md.modifier_id=om.modifier_id::text
  ), expected as (
    select pu.order_id,r.item_id::uuid item_id,sum(r.quantity*pu.quantity) required
    from product_uses pu join recipe_defs r on r.version=pu.version and r.product_id=pu.product_id::text
    group by pu.order_id,r.item_id::uuid
  ), known_consumption as (
    select m.order_id,m.inventory_item_id item_id,sum(-m.quantity_delta_micros::numeric) consumed
    from paid_orders o join public.inventory_movements m on m.order_id=o.id and m.shop_id=p_shop
    where m.movement_type='ORDER_CONSUMPTION' and m.unit_cost_minor is not null
    group by m.order_id,m.inventory_item_id
  ), missing as (
    select pu.order_id from product_uses pu where not exists(
      select 1 from recipe_defs r where r.version=pu.version and r.product_id=pu.product_id::text)
    union
    select ex.order_id from expected ex left join known_consumption k on k.order_id=ex.order_id and k.item_id=ex.item_id
    where ex.required>coalesce(k.consumed,0)
  )
  select count(*) from missing;
$$;
revoke all on function private.simple_report_missing_recipe_count_v1(uuid,uuid,date,date) from public,anon,authenticated,service_role;

-- Keep the existing report contract and all amount/null semantics intact.
create or replace function public.simple_report_v1(p_actor uuid,p_shop uuid,p_area text,p_from date,p_to date)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare b uuid; allowed boolean; r jsonb; domain_permission text; sales numeric; paid_count bigint; missing_recipes bigint;
 cogs numeric; waste numeric; salaries numeric; manual_cost numeric; bank_fees numeric; missing_cogs bigint; missing_waste bigint;
begin
 if p_area is null or p_area not in ('sales','products','profit','inventory-consumption') or p_from is null or p_to is null or p_to<p_from or p_to-p_from>730 then return jsonb_build_object('ok',false,'code','report_filters_invalid');end if;
 select x.business_id,x.authorized into b,allowed from public.resolve_admin_authorization_v1(p_actor,p_shop,'reports.view') x;
 if not coalesce(allowed,false) then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 domain_permission:=case p_area when 'products' then 'catalog.view' when 'profit' then 'finance.view' when 'inventory-consumption' then 'inventory.view' else 'reports.view' end;
 if not exists(select 1 from public.resolve_admin_authorization_v1(p_actor,p_shop,domain_permission) x where x.authorized) or (p_area='inventory-consumption' and not exists(select 1 from public.resolve_admin_authorization_v1(p_actor,p_shop,'purchasing.view') x where x.authorized)) then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 select coalesce(sum(amount_minor),0),count(distinct order_id) filter(where paid) into sales,paid_count from private.simple_sales_facts_v1(b,p_shop,p_from,p_to);
 if p_area='sales' then
  with facts as materialized (select * from private.simple_sales_facts_v1(b,p_shop,p_from,p_to)),
  groups as (select axis,key,sum(amount_minor) net,count(distinct order_id) filter(where paid) orders from facts f cross join lateral (values('daily',(f.occurred_at at time zone 'Africa/Cairo')::date::text),('hourly',to_char(f.occurred_at at time zone 'Africa/Cairo','HH24')),('fulfillment',f.fulfillment),('sources',f.source)) k(axis,key) group by axis,key),
  formatted as (select axis,key,jsonb_build_object('key',key,'label',case when axis='hourly' then key||':00' when axis='fulfillment' then case key when 'TAKE_AWAY' then 'Takeaway' when 'DINE_IN' then 'Dine in' when 'DELIVERY' then 'Delivery' else 'Other' end when axis='sources' then case key when 'ONLINE' then 'Online' else 'POS' end else key end,'netSalesMinor',net,'paidOrderCount',orders) row from groups)
  select jsonb_build_object('netSalesMinor',sales,'paidOrderCount',paid_count,'totalOrderCount',(select count(*) from public.orders where shop_id=p_shop and created_at>=p_from::timestamp at time zone 'Africa/Cairo' and created_at<(p_to+1)::timestamp at time zone 'Africa/Cairo'),'averageOrderMinor',case when paid_count>0 then round(sales/paid_count) else null end,
   'daily',coalesce((select jsonb_agg(row order by key) from formatted where axis='daily'),'[]'),'hourly',coalesce((select jsonb_agg(row order by key) from formatted where axis='hourly'),'[]'),'fulfillment',coalesce((select jsonb_agg(row order by key) from formatted where axis='fulfillment'),'[]'),'sources',coalesce((select jsonb_agg(row order by key) from formatted where axis='sources'),'[]')) into r;
 elsif p_area='products' then
  -- Recognized merchandise sale facts, net of order-level discounts and posted merchandise returns.
  -- Generic cash refunds are not attributed to a product without a linked return.
  with paid_orders as (select p.order_id,min(p.recognized_at) recognized_at from private.recognized_order_payments_v2 p where p.shop_id=p_shop and p.allocated_minor>0 and p.recognized_at<(p_to+1)::timestamp at time zone 'Africa/Cairo' and (p.recognized_at>=p_from::timestamp at time zone 'Africa/Cairo' or exists(select 1 from public.admin_order_returns ret where ret.business_id=b and ret.shop_id=p_shop and ret.order_id=p.order_id and ret.state='POSTED' and ret.created_at>=p_from::timestamp at time zone 'Africa/Cairo' and ret.created_at<(p_to+1)::timestamp at time zone 'Africa/Cairo')) group by p.order_id),
  lines as (select i.id,i.order_id,i.product_id,i.product_name_snapshot,i.quantity,i.line_position,o.discount_minor,p.recognized_at,
    (i.unit_price_minor::numeric+coalesce((select sum(m.unit_price_minor::numeric*m.quantity) from public.order_item_modifiers m where m.shop_id=i.shop_id and m.order_item_id=i.id),0))*i.quantity gross
    from paid_orders p join public.orders o on o.shop_id=p_shop and o.id=p.order_id join public.order_items i on i.shop_id=o.shop_id and i.order_id=o.id where not (o.status='CANCELLED' and o.cancellation_food_prepared is false)),
  windowed as (select *,sum(gross) over(partition by order_id) order_gross,sum(gross) over(partition by order_id order by line_position,id rows unbounded preceding) cumulative from lines),
  net_lines as (select *,gross-case when order_gross>0 then round(least(discount_minor,order_gross)*cumulative/order_gross)-round(least(discount_minor,order_gross)*(cumulative-gross)/order_gross) else 0 end net from windowed),
  return_lines as (select l.*,ri.quantity returned,r.created_at return_at,sum(ri.quantity) over(partition by l.id order by r.created_at,r.id rows unbounded preceding) cumulative_returned from net_lines l join public.admin_order_return_items ri on ri.order_item_id=l.id join public.admin_order_returns r on r.id=ri.return_id and r.business_id=b and r.shop_id=p_shop and r.order_id=l.order_id where r.state='POSTED' and r.created_at<(p_to+1)::timestamp at time zone 'Africa/Cairo'),
  facts as (select product_id,product_name_snapshot,recognized_at occurred_at,quantity::numeric units,net revenue from net_lines where recognized_at>=p_from::timestamp at time zone 'Africa/Cairo'
  union all select product_id,product_name_snapshot,return_at,-returned::numeric,-(round(net*least(cumulative_returned,quantity)/quantity)-round(net*least(cumulative_returned-returned,quantity)/quantity)) from return_lines where return_at>=p_from::timestamp at time zone 'Africa/Cairo'),
  grouped as (select f.product_id,(array_agg(f.product_name_snapshot order by f.occurred_at desc,f.product_name_snapshot))[1] name,c.name category,sum(units) units,sum(revenue) revenue from facts f left join public.products p on p.id=f.product_id and p.shop_id=p_shop left join public.menu_categories c on c.id=p.category_id and c.shop_id=p_shop group by f.product_id,c.name)
  select jsonb_build_object('revenueMinor',coalesce(sum(revenue),0),'unitsSold',coalesce(sum(units),0),'rows',coalesce(jsonb_agg(jsonb_build_object('productId',product_id,'name',name,'category',category,'unitsSold',units,'revenueMinor',revenue) order by revenue desc,name,product_id),'[]')) into r from grouped;
 else
  missing_recipes:=private.simple_report_missing_recipe_count_v1(b,p_shop,p_from,p_to);
  select coalesce(sum(round(-quantity_delta_micros::numeric*unit_cost_minor/1000000)) filter(where movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL')),0),count(*) filter(where movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL') and unit_cost_minor is null),coalesce(sum(round(-quantity_delta_micros::numeric*unit_cost_minor/1000000)) filter(where movement_type='WASTE'),0),count(*) filter(where movement_type='WASTE' and unit_cost_minor is null) into cogs,missing_cogs,waste,missing_waste from private.simple_inventory_cost_facts_v1(p_shop,p_from,p_to);
  if missing_cogs+missing_recipes>0 then cogs:=null;end if;
  if missing_waste>0 then waste:=null;end if;
  if p_area='profit' then
   select coalesce(sum(paid_amount_minor),0) into salaries from public.staff_payment_records where business_id=b and shop_id=p_shop and payment_date between p_from and p_to;
   select coalesce(sum(e.amount_minor),0) into manual_cost from public.expenses e left join public.admin_expense_finance_details d on d.business_id=b and d.shop_id=e.shop_id and d.expense_id=e.id where e.shop_id=p_shop and e.kind='MANUAL' and e.deleted_at is null and coalesce(d.expense_date,(e.created_at at time zone 'Africa/Cairo')::date) between p_from and p_to;
   select coalesce(sum(-amount_minor),0) into bank_fees from public.finance_movements where business_id=b and shop_id=p_shop and movement_type='BANK_FEE' and created_at>=p_from::timestamp at time zone 'Africa/Cairo' and created_at<(p_to+1)::timestamp at time zone 'Africa/Cairo';
   r:=jsonb_build_object('netSalesMinor',sales,'cogsMinor',cogs,'grossProfitMinor',sales-cogs,'salariesPaidMinor',salaries,'wasteCostMinor',waste,'otherExpensesMinor',manual_cost+bank_fees,'operatingProfitMinor',sales-cogs-salaries-waste-manual_cost-bank_fees,'missingCostCount',missing_recipes+missing_cogs+missing_waste,'expenseBreakdown',jsonb_build_array(jsonb_build_object('label','Manual expenses','amountMinor',manual_cost),jsonb_build_object('label','Settlement fees','amountMinor',bank_fees),jsonb_build_object('label','Employee salaries','amountMinor',salaries)));
  else
   with mov as (select inventory_item_id,sum(-quantity_delta_micros::numeric) filter(where movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL')) used,case when count(*) filter(where movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL') and unit_cost_minor is null)>0 then null else coalesce(sum(round(-quantity_delta_micros::numeric*unit_cost_minor/1000000)) filter(where movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL')),0) end consumed,sum(-quantity_delta_micros::numeric) filter(where movement_type='WASTE') waste_units,case when count(*) filter(where movement_type='WASTE' and unit_cost_minor is null)>0 then null else coalesce(sum(round(-quantity_delta_micros::numeric*unit_cost_minor/1000000)) filter(where movement_type='WASTE'),0) end waste_cost from private.simple_inventory_cost_facts_v1(p_shop,p_from,p_to) group by inventory_item_id),
   purchase_facts as (select l.inventory_item_id,l.item_name,l.unit_label,p.created_at occurred_at,l.base_micros::numeric units,l.total_minor::numeric value from private.direct_purchase_lines l join private.direct_purchases p on p.id=l.purchase_id where p.business_id=b and p.shop_id=p_shop
   union all select l.inventory_item_id,l.item_name,l.unit_label,p.cancelled_at,-l.base_micros::numeric,-l.total_minor::numeric from private.direct_purchase_lines l join private.direct_purchases p on p.id=l.purchase_id where p.business_id=b and p.shop_id=p_shop and p.cancelled_at is not null
   union all select l.inventory_item_id,l.item_name,l.unit_label,r.created_at,-rl.base_micros::numeric,-rl.total_minor::numeric from private.direct_purchase_return_lines rl join private.direct_purchase_lines l on l.id=rl.purchase_line_id join private.direct_purchase_returns r on r.id=rl.return_id join private.direct_purchases p on p.id=r.purchase_id where p.business_id=b and p.shop_id=p_shop),
   purchases as (select inventory_item_id,(array_agg(item_name order by occurred_at desc))[1] item_name,(array_agg(unit_label order by occurred_at desc))[1] unit_label,sum(units) units,sum(value) value from purchase_facts where occurred_at>=p_from::timestamp at time zone 'Africa/Cairo' and occurred_at<(p_to+1)::timestamp at time zone 'Africa/Cairo' group by inventory_item_id),
   prices as (select l.inventory_item_id,l.base_unit_cost_minor,row_number() over(partition by l.inventory_item_id order by p.created_at desc,l.id desc) n from private.direct_purchase_lines l join private.direct_purchases p on p.id=l.purchase_id where p.business_id=b and p.shop_id=p_shop and (p.cancelled_at is null or p.cancelled_at>=(p_to+1)::timestamp at time zone 'Africa/Cairo') and p.created_at<(p_to+1)::timestamp at time zone 'Africa/Cairo' and l.inventory_item_id in (select inventory_item_id from mov union select inventory_item_id from purchases)),
   grouped as (select ids.inventory_item_id,coalesce(i.name,p.item_name,'Unknown item') name,coalesce(i.unit_label,p.unit_label,'') unit,coalesce(m.used,0) used,case when m.inventory_item_id is null then 0 else m.consumed end consumed,coalesce(p.units,0) purchased,coalesce(p.value,0) value,coalesce(m.waste_units,0) waste_units,case when m.inventory_item_id is null then 0 else m.waste_cost end waste_cost,(select round(pr.base_unit_cost_minor) from prices pr where pr.inventory_item_id=ids.inventory_item_id and pr.n=1) latest,(select round(pr.base_unit_cost_minor) from prices pr where pr.inventory_item_id=ids.inventory_item_id and pr.n=2) previous from (select inventory_item_id from mov union select inventory_item_id from purchases) ids left join public.inventory_items i on i.id=ids.inventory_item_id and i.shop_id=p_shop left join mov m using(inventory_item_id) left join purchases p using(inventory_item_id))
   select jsonb_build_object('consumedCostMinor',cogs,'purchaseValueMinor',coalesce(sum(value),0),'wasteCostMinor',waste,'missingCostCount',missing_recipes+missing_cogs+missing_waste,'rows',coalesce(jsonb_agg(jsonb_build_object('inventoryItemId',inventory_item_id,'name',name,'unit',unit,'usedMicros',used,'consumedCostMinor',consumed,'purchasedMicros',purchased,'purchaseValueMinor',value,'wasteMicros',waste_units,'wasteCostMinor',waste_cost,'previousPriceMinor',previous,'latestPriceMinor',latest) order by name,inventory_item_id),'[]')) into r from grouped;
  end if;
 end if;
 if not private.simple_report_safe_numbers_v1(r) then return jsonb_build_object('ok',false,'code','report_amount_out_of_range');end if;
 return jsonb_build_object('ok',true,'shopId',p_shop,'area',p_area,'fromDate',p_from,'toDate',p_to)||r;
end $$;
revoke all on function public.simple_report_v1(uuid,uuid,text,date,date) from public,anon,authenticated;
grant execute on function public.simple_report_v1(uuid,uuid,text,date,date) to service_role;
