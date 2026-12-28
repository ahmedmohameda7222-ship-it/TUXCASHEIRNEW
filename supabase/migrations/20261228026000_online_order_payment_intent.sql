begin;
alter table public.online_order_requests add column requested_total_minor bigint, add column payment_allocations jsonb, add column customer_rejection_reason text;
create function private.assert_tux_online_payment_intent_v1() returns trigger language plpgsql set search_path='' as $$
declare n int; methods int; total numeric; cash int; insta int;
begin
 if tg_op='UPDATE' and (new.requested_total_minor is distinct from old.requested_total_minor or new.payment_allocations is distinct from old.payment_allocations or new.payment_preference is distinct from old.payment_preference or (old.requested_total_minor is not null and (new.customer_name is distinct from old.customer_name or new.normalized_phone is distinct from old.normalized_phone))) then raise exception 'TUX_ONLINE_PAYMENT_INTENT_IMMUTABLE';end if;
 if new.requested_total_minor is null and new.payment_allocations is null then return new; end if;
 if new.requested_total_minor is null or new.requested_total_minor<1 or new.requested_total_minor>9007199254740991 or new.normalized_phone is null or jsonb_typeof(new.payment_allocations) is distinct from 'array' then raise exception 'TUX_ONLINE_PAYMENT_INTENT_INVALID';end if;
 if exists(select 1 from jsonb_array_elements(new.payment_allocations) x(v) where jsonb_typeof(v) is distinct from 'object' or v->>'method' is null or v->>'method' not in ('CASH','INSTAPAY') or jsonb_typeof(v->'amountMinor') is distinct from 'number' or (v->>'amountMinor') !~ '^[1-9][0-9]{0,15}$') then raise exception 'TUX_ONLINE_PAYMENT_INTENT_INVALID';end if;
 select count(*),count(distinct v->>'method'),sum((v->>'amountMinor')::numeric),count(*) filter(where v->>'method'='CASH'),count(*) filter(where v->>'method'='INSTAPAY') into n,methods,total,cash,insta from jsonb_array_elements(new.payment_allocations) x(v);
 if n<>methods or total is distinct from new.requested_total_minor::numeric or not ((new.payment_preference='CASH' and n=1 and cash=1) or (new.payment_preference='INSTAPAY' and n=1 and insta=1) or (new.payment_preference='MIXED' and n=2 and cash=1 and insta=1)) then raise exception 'TUX_ONLINE_PAYMENT_INTENT_INVALID';end if;
 return new;
end $$;
revoke all on function private.assert_tux_online_payment_intent_v1() from public,anon,authenticated,service_role;
create trigger tux_assert_online_payment_intent before insert or update on public.online_order_requests for each row execute function private.assert_tux_online_payment_intent_v1();
alter table public.online_order_requests add constraint tux_customer_rejection_reason_valid check(customer_rejection_reason is null or (status='REJECTED' and length(customer_rejection_reason) between 1 and 240 and customer_rejection_reason=btrim(customer_rejection_reason) and customer_rejection_reason !~ '[[:cntrl:]<>]'));
create function private.add_tux_online_order_intent_v1(p_request jsonb) returns jsonb language sql stable security definer set search_path=pg_catalog,public,private as $$
 select p_request || case when r.requested_total_minor is null then '{}'::jsonb else jsonb_build_object('requestedTotalMinor',r.requested_total_minor,'paymentAllocations',r.payment_allocations) end from public.online_order_requests r where r.id=(p_request->>'requestId')::uuid and r.shop_id=(p_request->>'shopId')::uuid
$$;
revoke all on function private.add_tux_online_order_intent_v1(jsonb) from public,anon,authenticated,service_role;
create function public.list_tux_online_order_requests_v3(p_auth_user_id uuid,p_device_id uuid,p_limit integer default 100) returns jsonb language sql security definer set search_path=pg_catalog,public,private as $$
 select coalesce(jsonb_agg(private.add_tux_online_order_intent_v1(value) order by ordinality),'[]'::jsonb) from jsonb_array_elements(public.list_tux_online_order_requests_v2(p_auth_user_id,p_device_id,p_limit)) with ordinality
$$;
revoke all on function public.list_tux_online_order_requests_v3(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.list_tux_online_order_requests_v3(uuid,uuid,integer) to service_role;
create function public.claim_tux_online_order_request_v3(p_auth_user_id uuid,p_device_id uuid,p_request_id uuid) returns jsonb language sql security definer set search_path=pg_catalog,public,private as $$
 select private.add_tux_online_order_intent_v1(public.claim_tux_online_order_request_v2(p_auth_user_id,p_device_id,p_request_id))
$$;
revoke all on function public.claim_tux_online_order_request_v3(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_tux_online_order_request_v3(uuid,uuid,uuid) to service_role;
create function public.reject_tux_online_order_request_v2(p_auth_user_id uuid,p_device_id uuid,p_request_id uuid,p_processing_order_id uuid,p_reason text) returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare result jsonb; reason text:=btrim(coalesce(p_reason,''));
begin
 if length(reason) not between 1 and 240 or reason ~ '[[:cntrl:]<>]' then raise exception 'TUX_ONLINE_ORDER_REJECTION_REASON_INVALID';end if;
 result:=public.reject_tux_online_order_request_v1(p_auth_user_id,p_device_id,p_request_id,p_processing_order_id,reason);
 update public.online_order_requests set customer_rejection_reason=reason where id=p_request_id and status='REJECTED' and rejection_reason=reason and customer_rejection_reason is null;
 return result;
end $$;
revoke all on function public.reject_tux_online_order_request_v2(uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.reject_tux_online_order_request_v2(uuid,uuid,uuid,uuid,text) to service_role;
commit;
