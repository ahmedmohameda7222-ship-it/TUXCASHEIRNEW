-- Disposable native PostgreSQL, rollback only. A single offline cashier's
-- tender must still materialize after the Owner saves an unchanged account.
begin;
do $test$
declare
 b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid();
 w uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid(); ot uuid:=gen_random_uuid();
 pm uuid:=gen_random_uuid(); account_id uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); pay uuid:=gen_random_uuid();
 stamp timestamptz:=now()-interval '1 hour'; mapped_at timestamptz:=now()-interval '2 hours';
 r jsonb; mcount bigint; total_amount bigint;
begin
 insert into public.businesses(id,name) values(b,'One device audit');
 insert into public.shops(id,name,active) values(s,'One device audit',true);
 insert into public.business_shops values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'Owner QA','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'Cashier QA','fixture',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no)
 values(bd,s,'OPEN',stamp-interval '5 minutes',w,1);
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take away','TAKE_AWAY',1);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order)
 values(pm,s,'Cash','CASH',true,true,1);
 insert into public.finance_accounts(id,business_id,shop_id,account_type,name) values(account_id,b,s,'CASH','QA Till');
 insert into public.payment_method_finance_accounts(business_id,shop_id,payment_method_id,finance_account_id,active,updated_at)
 values(b,s,pm,account_id,true,mapped_at);
 -- Sale queued earlier at stamp. Owner saves the current same-account link now.
 r:=public.finance_link_payment_method_account_v1(e,s,pm,account_id,1,'noop-link');
 if r->>'ok' is distinct from 'true' or r->>'version' is distinct from '1' then
  raise exception 'Unchanged mapping did not preserve version: %',r; end if;
 if not exists(select 1 from public.payment_method_finance_accounts m where m.business_id=b and m.shop_id=s
  and m.payment_method_id=pm and m.finance_account_id=account_id and m.active and m.version=1 and m.updated_at=mapped_at)
 then raise exception 'No-op mapping changed effective timestamp';end if;
 r:=public.finance_link_payment_method_account_v1(e,s,pm,account_id,1,'noop-link');
 if r->>'replayed' is distinct from 'true' or r->>'version' is distinct from '1' then raise exception 'No-op receipt replay %',r;end if;
 r:=public.finance_link_payment_method_account_v1(e,s,pm,account_id,0,'stale-noop-link');
 if r->>'code' is distinct from 'finance_mapping_version_conflict' then raise exception 'No-op bypassed CAS %',r;end if;
 r:=public.finance_link_payment_method_account_v1(e,s,pm,account_id,0,'noop-link');
 if r->>'code' is distinct from 'finance_command_conflict' then raise exception 'Changed replay accepted %',r;end if;
 -- Deliver real immutable sale facts with the original occurrence timestamp.
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,
    operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,
    items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,configuration_version,operational_revision)
 values(o,s,bd,1,'offline-one-device','POS','ACTIVE',w,'Cashier QA',ot,'Take away','TAKE_AWAY',10000,0,10000,stamp,stamp,1,0);
 insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,
    logic_type_snapshot,allocated_minor,received_minor,change_minor,created_at)
 values(pay,s,o,1,pm,'Cash','CASH',10000,10000,0,stamp);
 select count(*),coalesce(sum(amount_minor),0) into mcount,total_amount
 from public.finance_movements where source_kind='PAYMENT' and source_id=pay::text and source_effect='SALE';
 if mcount<>1 or total_amount<>10000 or not exists(select 1 from public.finance_movements
  where business_id=b and shop_id=s and finance_account_id=account_id and source_kind='PAYMENT' and source_id=pay::text and source_effect='SALE')
 then raise exception 'Late cashier sale missing/duplicated/wrong account: count %, total %',mcount,total_amount;end if;
 -- Exact payment identity is immutable, including on an upsert retry.
 insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,
    logic_type_snapshot,allocated_minor,received_minor,change_minor,created_at)
 values(pay,s,o,1,pm,'Cash','CASH',10000,10000,0,stamp) on conflict(id) do nothing;
 if (select count(*) from public.finance_movements where source_kind='PAYMENT' and source_id=pay::text and source_effect='SALE')<>1
 then raise exception 'Duplicate payment delivery recognized twice';end if;
 if has_function_privilege('anon','public.set_payment_method_finance_account_v1(uuid,uuid,uuid,uuid,bigint,text)','execute')
 or has_function_privilege('authenticated','public.set_payment_method_finance_account_v1(uuid,uuid,uuid,uuid,bigint,text)','execute')
 then raise exception 'Mapping RPC leaked to clients';end if;
 raise notice 'PASS single cashier late tender after unchanged account save: original mapping timestamp and CAS/replay preserved; exact account, 10000 minor, one SALE';
end $test$;
rollback;
