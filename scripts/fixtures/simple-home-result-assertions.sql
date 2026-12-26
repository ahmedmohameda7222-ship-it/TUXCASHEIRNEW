do $$ declare r jsonb; f jsonb; d jsonb; a uuid:='10000000-0000-4000-8000-000000000001'; s uuid:='20000000-0000-4000-8000-000000000001'; begin
 r:=public.read_admin_home_v1(a,s);
 if r->>'ok'<>'true' or r#>>'{day,id}'<>'40000000-0000-4000-8000-000000000002' or r#>>'{day,status}'<>'OPEN' then raise exception 'current open day must win: %',r; end if;
 if (r->>'netSalesMinor')::bigint<>3000 or (r->>'paidOrderCount')::bigint<>1 or (r->>'activeOrderCount')::bigint<>2 then raise exception 'recognized payments/current active order count mismatch: %',r; end if;
 if (r->>'pendingOnlineCount')::bigint<>1 or (r->>'lowStockCount')::bigint<>2 or (r->>'outOfStockCount')::bigint<>1 or jsonb_array_length(r->'staff')<>1 or r#>>'{staff,0,name}'<>'Hassan' then raise exception 'current scoped alerts/staff failed: %',r; end if;
 f:=public.finance_daily_close_v1(a,s,'2026-12-27','2026-12-27'); d:=f#>'{days,0}';
 if r->'paymentMethods'<>d->'paymentMethods' or r->'netSalesMinor'<>d->'netSalesMinor' or r->'paidOrderCount'<>d->'paidOrderCount' then raise exception 'Home and Finance disagree'; end if;
 insert into payments values ('70000000-0000-4000-8000-000000000007','60000000-0000-4000-8000-000000000004',s,2000,'50000000-0000-4000-8000-000000000002','InstaPay','DIGITAL','2026-12-27 00:01Z');
 insert into admin_order_refunds values (gen_random_uuid(),'30000000-0000-4000-8000-000000000001',s,'60000000-0000-4000-8000-000000000004','70000000-0000-4000-8000-000000000007',100,'POSTED');
 r:=public.read_admin_home_v1(a,s); f:=public.finance_daily_close_v1(a,s,'2026-12-27','2026-12-27'); d:=f#>'{days,0}';
 if (r->>'netSalesMinor')::bigint<>4900 or (r->>'paidOrderCount')::bigint<>1 or r->'paymentMethods'<>d->'paymentMethods' then raise exception 'split/refund or midnight parity failed: %',r; end if;
 r:=public.read_admin_home_v1('10000000-0000-4000-8000-000000000002',s);
 if r->'netSalesMinor'<>'null'::jsonb or r->'paymentMethods'<>'null'::jsonb or r->'staff'<>'null'::jsonb or r->'pendingOnlineCount'<>'null'::jsonb or r->'lowStockCount'<>'null'::jsonb then raise exception 'permission leak: %',r; end if;
 r:=public.read_admin_home_v1(a,'20000000-0000-4000-8000-000000000002'); if r->>'code'<>'permission_forbidden' then raise exception 'cross shop leak'; end if;
 update business_days set status='CLOSED',ended_at=started_at where id='40000000-0000-4000-8000-000000000002';
 -- Move historical fixture out of the current civil date so absence is deterministic.
 update business_days set started_at='2000-01-01',ended_at='2000-01-02' where shop_id=s;
 r:=public.read_admin_home_v1(a,s);
 if r->'day'<>'null'::jsonb or (r->>'netSalesMinor')::bigint<>0 then raise exception 'no business day is not yesterday: %',r; end if;
end $$;
