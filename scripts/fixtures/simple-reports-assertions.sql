do $$
declare a uuid:='10000000-0000-4000-8000-000000000001';s uuid:='20000000-0000-4000-8000-000000000001';r jsonb;
begin
 r:=public.simple_report_v1(a,s,'sales','2026-12-20','2026-12-20');
 if r->>'ok'<>'true' or (r->>'netSalesMinor')::bigint<>14700 or (r->>'paidOrderCount')::int<>2 or (r->>'totalOrderCount')::int<>2 then raise exception 'split/date/recognized facts %',r;end if;
 r:=public.simple_report_orders_v1(a,s,'2026-12-20','2026-12-20','all',null,0);
 if (r->>'totalCount')::int<>2 or jsonb_array_length(r->'orders')<>2 then raise exception 'distinct drill %',r;end if;
 r:=public.simple_report_v1(a,s,'profit','2026-12-20','2026-12-20');
 if r->'cogsMinor'<>'null'::jsonb or r->'operatingProfitMinor'<>'null'::jsonb or (r->>'salariesPaidMinor')::bigint<>200 or (r->>'otherExpensesMinor')::bigint<>100 or (r->>'wasteCostMinor')::bigint<>50 then raise exception 'unknown historic cost/salary %',r;end if;
 r:=public.simple_report_v1(a,s,'products','2026-12-20','2026-12-20');
 if (r->>'unitsSold')::int<>2 or (r->>'revenueMinor')::bigint<>9000 then raise exception 'product item discounted revenue %',r;end if;
 r:=public.simple_report_v1(a,s,'inventory-consumption','2026-12-20','2026-12-20');
 if (r->>'purchaseValueMinor')::bigint<>400 or (r->'rows'->0->>'purchasedMicros')::bigint<>2000000 or (r->'rows'->0->>'usedMicros')::bigint<>0 or (r->'rows'->0->>'previousPriceMinor')::bigint<>150 or (r->'rows'->0->>'latestPriceMinor')::bigint<>200 then raise exception 'purchase normalized facts %',r;end if;
 r:=public.simple_report_v1(a,s,'products','2026-12-21','2026-12-21');
 if (r->>'unitsSold')::int<>-1 or (r->>'revenueMinor')::bigint<>-4500 then raise exception 'return-only merchandise period %',r;end if;
 r:=public.simple_report_v1(a,s,'inventory-consumption','2026-12-21','2026-12-21');
 if (r->>'purchaseValueMinor')::bigint<>-200 or (r->'rows'->0->>'purchasedMicros')::bigint<>-1000000 then raise exception 'return-only purchase period %',r;end if;
 r:=public.simple_report_orders_v1('10000000-0000-4000-8000-000000000002',s,'2026-12-20','2026-12-20','all',null,0);
 if r->>'code'<>'permission_forbidden' then raise exception 'missing order permission %',r;end if;
 if private.simple_report_safe_numbers_v1('{"n":9007199254740992}'::jsonb) or not private.simple_report_safe_numbers_v1('{"n":-9007199254740991}'::jsonb) then raise exception 'unsafe integer guard';end if;
 r:=public.simple_report_v1(a,'20000000-0000-4000-8000-000000000002','sales','2026-12-20','2026-12-20');
 if r->>'code'<>'permission_forbidden' then raise exception 'foreign-shop scope %',r;end if;
end $$;
