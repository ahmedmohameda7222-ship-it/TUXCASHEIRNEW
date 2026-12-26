do $$
declare
  a uuid:='10000000-0000-4000-8000-000000000001'; s uuid:='20000000-0000-4000-8000-000000000001';
  c uuid:='40000000-0000-4000-8000-000000000001'; cash uuid:='50000000-0000-4000-8000-000000000001';
  r jsonb; o jsonb; d jsonb; drill jsonb; all_orders jsonb;
begin
  r:=public.finance_daily_close_v1(a,s,'2026-12-20','2026-12-27');
  o:=r->'days'->0; d:=r->'days'->1;
  if o->>'localDate' is distinct from '2026-12-27' or (o->>'orderCount')::int<>2 or
     (o->>'paidOrderCount')::int<>1 or (o->>'netSalesMinor')::bigint<>3000 or
     o->'cashActualMinor' <> 'null'::jsonb or jsonb_array_length(o->'paymentMethods')<>3 then
    raise exception 'Open day/Cairo/deferred payment fixture failed: %',o; end if;
  if d->>'localDate' is distinct from '2026-12-20' or (d->>'orderCount')::int<>2 or
     (d->>'paidOrderCount')::int<>2 or (d->>'netSalesMinor')::bigint<>14700 or
     (d->>'postedRefundsMinor')::bigint<>300 or jsonb_array_length(d->'paymentMethods')<>3 then
    raise exception 'Closed day split allocations/refunds fixture failed: %',d; end if;
  if (d->'paymentMethods'->0->>'netMinor')::bigint<>6700 or
     (d->>'cashExpectedMinor')::bigint<>6800 or (d->>'cashActualMinor')::bigint<>6500 or
     (d->>'cashVarianceMinor')::bigint<>-300 then
    raise exception 'Original counts must survive subsequent finance activity: %',d; end if;
  if r->'cashVariance'->'lifetime' is distinct from '{"count":1,"signedMinor":-300,"shortfallMinor":300,"surplusMinor":0}'::jsonb
    or r->'cashVariance'->'lifetime' is distinct from r->'cashVariance'->'selectedRange' then
    raise exception 'Cash-only variance mismatch: %',r->'cashVariance'; end if;
  if r->'variance'->'lifetime' is distinct from '{"count":1,"signedMinor":200,"shortfallMinor":300,"surplusMinor":500}'::jsonb
    or r->'variance'->'lifetime' is distinct from r->'variance'->'selectedRange' then
    raise exception 'All-method variance mismatch: %',r->'variance'; end if;
  drill:=public.finance_daily_close_orders_v1(a,s,c,cash,0);
  if (drill->>'totalCount')::int<>1 or (drill->'orders'->0->>'allocatedMinor')::bigint<>7000
     or (drill->'orders'->0->>'refundMinor')::bigint<>300 then
    raise exception 'Method drilldown mismatch: %',drill; end if;
  all_orders:=public.finance_daily_close_orders_v1(a,s,c,null,0);
  if (all_orders->>'totalCount')::int<>2 or (select (x->>'allocatedMinor')::bigint
    from jsonb_array_elements(all_orders->'orders') x where x->>'orderNo'='1')<>10000 then
    raise exception 'Distinct order drilldown mismatch: %',all_orders; end if;
  if public.finance_daily_close_v1('10000000-0000-4000-8000-000000000002',s,null,null)->>'code' is distinct from 'permission_forbidden'
   or has_function_privilege('authenticated','public.finance_daily_close_v1(uuid,uuid,date,date)','EXECUTE') then
    raise exception 'Authorization boundary failed'; end if;
end $$;
