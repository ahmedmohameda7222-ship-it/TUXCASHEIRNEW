do $$ declare r jsonb; begin
 r:=public.admin_customer_directory_v1('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','','name',1,0,null);
 if r->>'ok'<>'true' or r->>'totalCustomers'<>'2' or r->'customers'->0->>'displayName'<>'Adam' or r->'topCustomer'->>'displayName'<>'Zara' or r->'topCustomer'->>'lifetimeSpendMinor'<>'18000' or r->'topCustomer'->>'lastOrderValueMinor'<>'99999' then raise exception 'directory or global top mismatch: %',r; end if;
 r:=public.admin_customer_directory_v1('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Adam','spend',1,0,null);
 if r->>'matchingCustomers'<>'1' or r->'topCustomer'->>'displayName'<>'Zara' or r->'customers'->0->>'lifetimeSpendMinor'<>'10000' then raise exception 'search must not alter top: %',r;end if;
 r:=public.admin_customer_directory_v1('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','','spend',1,0,null);
 if r->'customers'->0->>'displayName'<>'Zara' then raise exception 'sort before pagination: %',r;end if;
 r:=public.admin_customer_directory_v1('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','','spend',10,0,null);
 if r->'topCustomer'<>'null'::jsonb or r->'customers'->0->'lifetimeSpendMinor'<>'null'::jsonb then raise exception 'restricted finance leakage: %',r;end if;
 r:=public.admin_customer_directory_v1('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002','','name',10,0,null);
 if r->>'ok'<>'false' then raise exception 'unauthorized shop: %',r;end if;
 r:=public.admin_customer_directory_v1('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','','name',1,0,'40000000-0000-4000-8000-000000000003');
 if jsonb_array_length(r->'customers')<>0 then raise exception 'foreign profile: %',r;end if;
end $$;
