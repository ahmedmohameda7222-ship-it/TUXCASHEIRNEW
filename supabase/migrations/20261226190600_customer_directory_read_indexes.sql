-- Scoped customer directory and exact order-history lookup; no data or policy changes.
create index if not exists customer_shop_links_business_shop_customer_idx
  on public.customer_shop_links (business_id, shop_id, canonical_customer_id);
create index if not exists orders_shop_customer_created_idx
  on public.orders (shop_id, customer_contact_id, created_at desc, id desc)
  where customer_contact_id is not null;

-- Lifetime customer spend uses the same recognized payment authority as Orders/Finance.
-- Sort and rank across the whole authorized shop before filtering or pagination.
create or replace function public.admin_customer_directory_v1(
  p_actor_employee_id uuid, p_shop_id uuid, p_query text, p_sort text,
  p_limit integer, p_offset integer, p_customer_id uuid default null
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, private
as $function$
declare
  v_business_id uuid;
  v_authorized boolean;
  v_finance boolean;
  v_result jsonb;
begin
  if p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset < 0
    or p_sort is null or p_sort not in ('name','spend','orders','recent') then
    return jsonb_build_object('ok',false,'code','invalid_customer_directory');
  end if;
  select a.business_id,a.authorized into v_business_id,v_authorized
    from public.resolve_admin_authorization_v1(p_actor_employee_id,p_shop_id,'customers.view') a;
  if not coalesce(v_authorized,false) or v_business_id is null then
    return jsonb_build_object('ok',false,'code','permission_forbidden');
  end if;
  select exists(select 1 from public.resolve_admin_authorization_v1(p_actor_employee_id,p_shop_id,'finance.view') a
    where a.authorized and a.business_id=v_business_id) into v_finance;
  with scoped_links as materialized (
    select l.canonical_customer_id,l.legacy_customer_contact_id
    from public.customer_shop_links l join public.business_customers c on c.id=l.canonical_customer_id and c.business_id=l.business_id
    where l.business_id=v_business_id and l.shop_id=p_shop_id and c.merged_into_customer_id is null
      and (p_customer_id is null or c.id=p_customer_id)
  ), eligible as materialized (
    select c.id,c.display_name,c.normalized_phone from public.business_customers c
    where c.business_id=v_business_id and c.id in (select canonical_customer_id from scoped_links)
  ), linked_orders as materialized (
    select distinct l.canonical_customer_id,o.id,o.created_at,o.total_minor,o.status
    from scoped_links l join public.orders o on o.shop_id=p_shop_id and o.customer_contact_id=l.legacy_customer_contact_id
  ), order_facts as (
    select canonical_customer_id,count(*) order_count from linked_orders group by canonical_customer_id
  ), latest as (
    select distinct on (canonical_customer_id) canonical_customer_id,created_at,total_minor,status
    from linked_orders order by canonical_customer_id,created_at desc,id desc
  ), money_events as (
    select o.canonical_customer_id,p.allocated_minor::numeric amount
    from linked_orders o join private.recognized_order_payments_v2 p on p.shop_id=p_shop_id and p.order_id=o.id
    where v_finance
    union all
    select o.canonical_customer_id,-r.amount_minor::numeric
    from linked_orders o join public.admin_order_refunds r on r.shop_id=p_shop_id and r.order_id=o.id and r.business_id=v_business_id
    where v_finance and r.state='POSTED'
  ), paid as (
    select canonical_customer_id,sum(amount) lifetime_spend from money_events group by canonical_customer_id
  ), facts as materialized (
    select e.id,e.display_name,e.normalized_phone,coalesce(o.order_count,0) order_count,
      case when v_finance then coalesce(p.lifetime_spend,0) end lifetime_spend,
      l.created_at last_order_at,case when v_finance then l.total_minor end last_order_value,l.status last_order_status,
      jsonb_build_object('id',e.id,'displayName',e.display_name,'normalizedPhone',e.normalized_phone,
        'orderCount',coalesce(o.order_count,0),'lifetimeSpendMinor',case when v_finance then coalesce(p.lifetime_spend,0) end,
        'lastOrderAt',l.created_at,'lastOrderValueMinor',case when v_finance then l.total_minor end,'lastOrderStatus',l.status) item
    from eligible e left join order_facts o on o.canonical_customer_id=e.id
    left join latest l on l.canonical_customer_id=e.id left join paid p on p.canonical_customer_id=e.id
  ), filtered as (
    select * from facts where strpos(lower(coalesce(display_name,'')||' '||normalized_phone),lower(left(trim(coalesce(p_query,'')),80)))>0
  ), ranked as (
    select *,row_number() over(order by
      case when p_sort='spend' then lifetime_spend end desc nulls last,
      case when p_sort='orders' then order_count end desc nulls last,
      case when p_sort='recent' then last_order_at end desc nulls last,
      lower(coalesce(display_name,'')),id) row_num
    from filtered
  )
  select case when exists(select 1 from facts where abs(lifetime_spend)>9007199254740991 or abs(last_order_value)>9007199254740991 or order_count>9007199254740991)
    then jsonb_build_object('ok',false,'code','customer_directory_overflow')
    else jsonb_build_object('ok',true,'shopId',p_shop_id,'canViewSpend',v_finance,
      'totalCustomers',(select count(*) from facts),'matchingCustomers',(select count(*) from filtered),
      'topCustomer',(select item from facts where lifetime_spend>0 and p_customer_id is null order by lifetime_spend desc,lower(coalesce(display_name,'')),id limit 1),
      'customers',coalesce((select jsonb_agg(item order by row_num) from ranked where row_num>p_offset and row_num<=p_offset::bigint+p_limit),'[]'::jsonb)) end into v_result;
  return v_result;
end;
$function$;
revoke all on function public.admin_customer_directory_v1(uuid,uuid,text,text,integer,integer,uuid) from public,anon,authenticated;
grant execute on function public.admin_customer_directory_v1(uuid,uuid,text,text,integer,integer,uuid) to service_role;
