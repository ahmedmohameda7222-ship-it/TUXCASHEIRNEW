-- One atomic owner command creates a tender, its ledger mapping and published POS configuration.
-- No account is created if the canonical creation/publish step fails.
create function public.finance_create_payment_method_v1(p_actor uuid,p_shop uuid,p_name text,p_logic text,p_account_type text,p_account uuid,p_command text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private,extensions as $$
declare b uuid; allowed boolean; fingerprint text; receipt private.finance_setup_commands%rowtype;
 a uuid:=p_account; method_id uuid; version bigint; sort_order integer; result jsonb; failure text;
 previous_snapshot public.operations_configuration_snapshots%rowtype; published_settings jsonb; new_method jsonb; bundle jsonb; next_version integer;
begin
 select x.business_id,x.authorized and x.employee_role='OWNER' into b,allowed from public.resolve_admin_authorization_v1(p_actor,p_shop,'finance.manage_accounts') x;
 if not coalesce(allowed,false) then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 if nullif(btrim(p_name),'') is null or length(p_name)>120 or p_logic is null or p_logic not in ('CASH','CARD','DIGITAL','OTHER') or p_account_type is null or p_account_type not in ('CASH','BANK','WALLET','PENDING_SETTLEMENT') or (p_logic='CASH')<>(p_account_type='CASH') or nullif(btrim(p_command),'') is null or length(p_command)>120 then return jsonb_build_object('ok',false,'code','finance_input_invalid');end if;
 fingerprint:=encode(extensions.digest(convert_to(jsonb_build_array('payment-method',p_actor,p_shop,btrim(p_name),p_logic,p_account_type,p_account)::text,'UTF8'),'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended(b::text||':finance-setup:'||p_command,0));
 select * into receipt from private.finance_setup_commands where business_id=b and command_id=p_command;
 if found then if receipt.request_fingerprint<>fingerprint then return jsonb_build_object('ok',false,'code','finance_command_conflict');end if;return receipt.result||jsonb_build_object('replayed',true);end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop::text,0));
 if exists(select 1 from public.payment_methods p where p.shop_id=p_shop and lower(btrim(p.display_name))=lower(btrim(p_name))) then return jsonb_build_object('ok',false,'code','payment_method_name_conflict');end if;
 if a is not null then
  perform 1 from public.finance_accounts f where f.id=a and f.business_id=b and (f.shop_id is null or f.shop_id=p_shop) and f.active and f.account_type=p_account_type for update;
  if not found then return jsonb_build_object('ok',false,'code','finance_account_forbidden');end if;
 elsif exists(select 1 from public.finance_accounts f where f.business_id=b and (f.shop_id is null or f.shop_id=p_shop) and lower(btrim(f.name))=lower(btrim(p_name))) then
  return jsonb_build_object('ok',false,'code','finance_account_name_conflict');
 end if;
 -- A single canonical cash account is needed for drawer facts; do not generate competing drawers.
 if p_logic='CASH' and exists(select 1 from public.payment_method_finance_accounts map join public.payment_methods p on p.id=map.payment_method_id and p.shop_id=map.shop_id where map.business_id=b and map.shop_id=p_shop and map.active and p.active and p.logic_type='CASH' and map.finance_account_id is distinct from a) then return jsonb_build_object('ok',false,'code','finance_cash_mapping_conflict');end if;
 select coalesce(max(settings_version),0) into version from public.shop_settings_versions where shop_id=p_shop;
 select coalesce(max(p.sort_order),0)+1 into sort_order from public.payment_methods p where p.shop_id=p_shop;
 begin
  result:=public.create_admin_payment_method_v2(p_actor,p_shop,btrim(p_name),p_logic,true,sort_order,'POS',false,false,true,version,'finance-method:'||p_command);
  if result->>'ok'<>'true' then failure:=result->>'code';raise exception 'finance_atomic_action' using errcode='P0002';end if;
  method_id:=(result->>'paymentMethodId')::uuid;
  if a is null then
   result:=public.create_finance_account_v1(p_actor,p_shop,p_shop,p_account_type,btrim(p_name),0,'finance-account:'||p_command);
   if result->>'ok'<>'true' then failure:=result->>'code';raise exception 'finance_atomic_action' using errcode='P0002';end if;
   a:=(result->>'accountId')::uuid;
  end if;
  result:=public.set_payment_method_finance_account_v1(p_actor,p_shop,method_id,a,0,'finance-map:'||p_command);
  if result->>'ok'<>'true' then failure:=result->>'code';raise exception 'finance_atomic_action' using errcode='P0002';end if;
  select * into previous_snapshot from public.operations_configuration_snapshots where shop_id=p_shop order by version desc limit 1 for update;
  if not found then
   -- Initial publication when there is no previous device configuration to preserve.
   result:=public.publish_shop_settings_v1(p_actor,p_shop,version);
   if result->>'ok'<>'true' then failure:=result->>'code';raise exception 'finance_atomic_action' using errcode='P0002';end if;
  else
   -- Publish only this new tender, not unrelated unpublished catalog/settings changes.
   select settings_json into published_settings from public.shop_settings_versions where shop_id=p_shop order by settings_version desc limit 1;
   if published_settings is null then
    published_settings:=private.build_effective_shop_settings_payload_v1(b,p_shop,version+1);
    published_settings:=published_settings||jsonb_strip_nulls(jsonb_build_object('settings',previous_snapshot.bundle_json#>'{snapshot,settings}',
      'orderTypes',previous_snapshot.bundle_json#>'{snapshot,orderTypes}','paymentMethods',previous_snapshot.bundle_json#>'{snapshot,paymentMethods}',
      'deliveryZones',previous_snapshot.bundle_json#>'{snapshot,deliveryZones}','reasonCodes',previous_snapshot.bundle_json#>'{snapshot,reasonCodes}'));
   end if;
   select item into new_method from jsonb_array_elements(private.build_effective_shop_settings_payload_v1(b,p_shop,version+1)->'paymentMethods') item where item->>'id'=method_id::text;
   if new_method is null then failure:='finance_method_publish_invalid';raise exception 'finance_atomic_action' using errcode='P0002';end if;
   published_settings:=jsonb_set(jsonb_set(published_settings,'{settings,version}',to_jsonb(version+1),true),'{paymentMethods}',coalesce(published_settings->'paymentMethods','[]')||jsonb_build_array(new_method),true);
   next_version:=previous_snapshot.version+1;
   bundle:=jsonb_set(jsonb_set(jsonb_set(jsonb_set(previous_snapshot.bundle_json,'{snapshot,version}',to_jsonb(next_version),true),'{snapshot,updatedAt}',to_jsonb(now()),true),'{snapshot,settings,version}',to_jsonb(version+1),true),'{snapshot,paymentMethods}',coalesce(previous_snapshot.bundle_json#>'{snapshot,paymentMethods}','[]')||jsonb_build_array(new_method),true);
   insert into public.operations_configuration_snapshots(shop_id,version,bundle_json,published_at,published_by_auth_user_id) values(p_shop,next_version,bundle,now(),null) returning bundle_json into bundle;
   insert into public.shop_settings_versions(business_id,shop_id,settings_version,operations_configuration_version,settings_json,bundle_json,published_by_employee_id,published_at) values(b,p_shop,version+1,next_version,published_settings,bundle,p_actor,now());
   result:=jsonb_build_object('ok',true,'operationsConfigurationVersion',next_version);
  end if;
  result:=jsonb_build_object('ok',true,'replayed',false,'accountId',a,'paymentMethodId',method_id,'operationsConfigurationVersion',result->'operationsConfigurationVersion');
  insert into private.finance_setup_commands(business_id,command_id,request_fingerprint,result) values(b,p_command,fingerprint,result);
 exception when no_data_found then return jsonb_build_object('ok',false,'code',coalesce(failure,'finance_command_failed'));end;
 return result;
end $$;
revoke all on function public.finance_create_payment_method_v1(uuid,uuid,text,text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.finance_create_payment_method_v1(uuid,uuid,text,text,text,uuid,text) to service_role;

-- Distribution is an immutable owner draw, never an operating expense. Snapshot recipient labels.
create table private.finance_profit_distributions (
 id uuid primary key default gen_random_uuid(),business_id uuid not null,shop_id uuid not null,
 account_id uuid not null,account_name text not null,actor_id uuid not null,
 date date not null default (now() at time zone 'Africa/Cairo')::date,
 total_minor bigint not null check(total_minor>0),allocations jsonb not null,
 command_id text not null,fingerprint text not null,created_at timestamptz not null default now(),
 unique(business_id,command_id),foreign key(business_id,shop_id) references public.business_shops(business_id,shop_id),
 foreign key(business_id,account_id) references public.finance_accounts(business_id,id),
 foreign key(business_id,actor_id) references public.business_employees(business_id,id));
revoke all on private.finance_profit_distributions from public,anon,authenticated,service_role;
create index finance_distribution_shop_idx on private.finance_profit_distributions(business_id,shop_id,created_at desc,id);
create function public.finance_record_distribution_v1(p_actor uuid,p_shop uuid,p_account uuid,p_allocations jsonb,p_command text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private,extensions as $$
declare b uuid; allowed boolean; fingerprint text; previous private.finance_profit_distributions%rowtype;
 a public.finance_accounts%rowtype; entry jsonb; recipient uuid; ename text; amount bigint; total numeric:=0; snapshot jsonb:='[]'; ids uuid[]:='{}'; batch uuid; available numeric; result jsonb;
begin
 select x.business_id,x.authorized and x.employee_role='OWNER' into b,allowed from public.resolve_admin_authorization_v1(p_actor,p_shop,'finance.adjust') x;
 if not coalesce(allowed,false) then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 if p_allocations is null or jsonb_typeof(p_allocations)<>'array' or jsonb_array_length(p_allocations)=0 or jsonb_array_length(p_allocations)>100 or nullif(btrim(p_command),'') is null or length(p_command)>120 then return jsonb_build_object('ok',false,'code','finance_distribution_invalid');end if;
 fingerprint:=encode(extensions.digest(convert_to(jsonb_build_array(p_actor,p_shop,p_account,p_allocations)::text,'UTF8'),'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended(b::text||':finance-distribution:'||p_command,0));
 select * into previous from private.finance_profit_distributions where business_id=b and command_id=p_command;
 if found then if previous.fingerprint<>fingerprint then return jsonb_build_object('ok',false,'code','finance_command_conflict');end if;return jsonb_build_object('ok',true,'batchId',previous.id,'totalMinor',previous.total_minor,'replayed',true);end if;
 for entry in select * from jsonb_array_elements(p_allocations) loop
  if jsonb_typeof(entry)<>'object' or jsonb_typeof(entry->'amountMinor')<>'number' or (entry->>'amountMinor') !~ '^[0-9]+$' then return jsonb_build_object('ok',false,'code','finance_distribution_invalid');end if;
  begin recipient:=(entry->>'employeeId')::uuid;amount:=(entry->>'amountMinor')::bigint;exception when invalid_text_representation or numeric_value_out_of_range then return jsonb_build_object('ok',false,'code','finance_distribution_invalid');end;
  if recipient is null or recipient=any(ids) or amount is null or amount>900000000000000 then return jsonb_build_object('ok',false,'code','finance_distribution_invalid');end if;
  ids:=array_append(ids,recipient);
  select display_name into ename from public.business_employees where id=recipient and business_id=b and active and role='OWNER' for share;
  if not found then return jsonb_build_object('ok',false,'code','finance_distribution_recipient_invalid');end if;
  if amount>0 then snapshot:=snapshot||jsonb_build_array(jsonb_build_object('employeeId',recipient,'displayName',ename,'amountMinor',amount));total:=total+amount;end if;
 end loop;
 if total<=0 or total>900000000000000 then return jsonb_build_object('ok',false,'code','finance_distribution_invalid');end if;
 select * into a from public.finance_accounts where id=p_account and business_id=b and (shop_id is null or shop_id=p_shop) and active and account_type<>'PENDING_SETTLEMENT' for update;
 if not found then return jsonb_build_object('ok',false,'code','finance_account_forbidden');end if;
 select a.opening_balance_minor+coalesce(sum(amount_minor),0) into available from public.finance_movements where business_id=b and finance_account_id=a.id;
 if available<total then return jsonb_build_object('ok',false,'code','finance_insufficient_funds');end if;
 batch:=gen_random_uuid();
 result:=public.execute_finance_management_v1(p_actor,p_shop,'OWNER_WITHDRAWAL',jsonb_build_object('fromAccountId',a.id,'amountMinor',total,'reason','Profit distribution '||batch::text),'distribution:'||p_command);
 if result->>'ok'<>'true' then return result;end if;
 insert into private.finance_profit_distributions(id,business_id,shop_id,account_id,account_name,actor_id,total_minor,allocations,command_id,fingerprint) values(batch,b,p_shop,a.id,a.name,p_actor,total,snapshot,p_command,fingerprint);
 return jsonb_build_object('ok',true,'batchId',batch,'totalMinor',total,'replayed',false);
end $$;
create function public.finance_distribution_history_v1(p_actor uuid,p_shop uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare b uuid; allowed boolean;
begin
 select x.business_id,x.authorized and x.employee_role='OWNER' into b,allowed from public.resolve_admin_authorization_v1(p_actor,p_shop,'finance.view') x;
 if not coalesce(allowed,false) then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 return jsonb_build_object('ok',true,'owners',coalesce((select jsonb_agg(jsonb_build_object('employeeId',id,'displayName',display_name) order by display_name,id) from public.business_employees where business_id=b and role='OWNER' and active),'[]'), 'distributions',coalesce((select jsonb_agg(jsonb_build_object('batchId',id,'accountId',account_id,'accountName',account_name,'date',date,'totalMinor',total_minor,'allocations',allocations) order by created_at desc,id) from private.finance_profit_distributions where business_id=b and shop_id=p_shop),'[]'));
end $$;
revoke all on function public.finance_record_distribution_v1(uuid,uuid,uuid,jsonb,text),public.finance_distribution_history_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.finance_record_distribution_v1(uuid,uuid,uuid,jsonb,text),public.finance_distribution_history_v1(uuid,uuid) to service_role;

-- An expense is not a purchase invoice. Report only actual payment/refund facts;
-- supplier credit remains payable, a negative reversal is not a second expense.
create function public.finance_expense_history_v1(p_actor uuid,p_shop uuid,p_from date default null,p_to date default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare b uuid; allowed boolean; show_staff boolean; result jsonb;
begin
 select x.business_id,x.authorized into b,allowed from public.resolve_admin_authorization_v1(p_actor,p_shop,'finance.view') x;
 if not coalesce(allowed,false) then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 if p_from is not null and p_to is not null and p_from>p_to then return jsonb_build_object('ok',false,'code','finance_request_invalid');end if;
 select x.authorized into show_staff from public.resolve_admin_authorization_v1(p_actor,p_shop,'staff.payments') x;
 with facts as (
 select e.id,e.shop_id,e.business_day_id,e.description,e.kind,e.amount_minor,e.paid_from,e.created_at,
 coalesce(d.expense_date,(e.created_at at time zone 'Africa/Cairo')::date) payment_date,d.finance_account_id,'MANUAL'::text source
 from public.expenses e left join public.admin_expense_finance_details d on d.business_id=b and d.shop_id=e.shop_id and d.expense_id=e.id
 where e.shop_id=p_shop and e.kind='MANUAL' and e.deleted_at is null
 union all
 select p.id,p.shop_id,null::uuid,case when coalesce(show_staff,false) then 'Employee salary — '||e.display_name else 'Employee salary' end,'STAFF_PAYMENT',p.paid_amount_minor,null,p.created_at,p.payment_date,p.finance_account_id,'EMPLOYEE_SALARY'
 from public.staff_payment_records p join public.business_employees e on e.id=p.employee_id and e.business_id=b
 where p.business_id=b and p.shop_id=p_shop
 union all
 select x.id,p.shop_id,x.business_day_id,(case when x.amount_minor<0 then 'Purchase refund' else 'Purchase payment' end)||coalesce(' — '||p.supplier_name,''),'PURCHASE_PAYMENT',x.amount_minor,x.paid_from,x.created_at,(x.created_at at time zone 'Africa/Cairo')::date,x.finance_account_id,'PURCHASE_PAYMENT'
 from private.direct_purchase_payments x join private.direct_purchases p on p.id=x.purchase_id
 where p.business_id=b and p.shop_id=p_shop
 ), filtered as (select * from facts where (p_from is null or payment_date>=p_from) and (p_to is null or payment_date<=p_to)),
 page as (select * from filtered order by payment_date desc,created_at desc,id desc limit 500)
 select jsonb_build_object('ok',true,'expenses',coalesce((select jsonb_agg(to_jsonb(page) order by payment_date desc,created_at desc,id desc) from page),'[]'),
 'paidMinor',coalesce(sum(amount_minor),0),'trackedPaidMinor',coalesce(sum(amount_minor) filter(where finance_account_id is not null),0),
 'manualMinor',coalesce(sum(amount_minor) filter(where source='MANUAL'),0),
 'salaryMinor',coalesce(sum(amount_minor) filter(where source='EMPLOYEE_SALARY'),0),
 'purchaseMinor',coalesce(sum(amount_minor) filter(where source='PURCHASE_PAYMENT'),0),
 'truncated',count(*)>500) into result from filtered;
 return result;
end $$;
revoke all on function public.finance_expense_history_v1(uuid,uuid,date,date) from public,anon,authenticated;
grant execute on function public.finance_expense_history_v1(uuid,uuid,date,date) to service_role;

-- Existing, unmapped tender onboarding remains possible: create the account,
-- then explicitly link it. Protect both paths from incompatible/cross-drawer mappings.
create function public.finance_link_payment_method_account_v1(p_actor uuid,p_shop uuid,p_method uuid,p_account uuid,p_version bigint,p_command text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare b uuid; allowed boolean; logic text; account_type text;
begin
 select x.business_id,x.authorized and x.employee_role='OWNER' into b,allowed from public.resolve_admin_authorization_v1(p_actor,p_shop,'finance.manage_accounts') x;
 if not coalesce(allowed,false) then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 if p_method is null or p_version is null or p_version<0 or nullif(btrim(p_command),'') is null or length(p_command)>160 then return jsonb_build_object('ok',false,'code','finance_input_invalid');end if;
 perform pg_advisory_xact_lock(hashtextextended(b::text||':finance-setup:'||p_command,0));
 if exists(select 1 from private.finance_setup_commands where business_id=b and command_id=p_command) then
  return public.set_payment_method_finance_account_v1(p_actor,p_shop,p_method,p_account,p_version,p_command);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop::text,0));
 select p.logic_type into logic from public.payment_methods p where p.shop_id=p_shop and p.id=p_method;
 if not found then return jsonb_build_object('ok',false,'code','finance_payment_method_forbidden');end if;
 if p_account is not null then
  select a.account_type into account_type from public.finance_accounts a where a.business_id=b and a.id=p_account and a.active and (a.shop_id is null or a.shop_id=p_shop) for update;
  if not found then return jsonb_build_object('ok',false,'code','finance_account_forbidden');end if;
  if (logic='CASH')<>(account_type='CASH') then return jsonb_build_object('ok',false,'code','finance_payment_account_type_invalid');end if;
  if logic='CASH' and exists(select 1 from public.payment_method_finance_accounts map join public.payment_methods p on p.id=map.payment_method_id and p.shop_id=map.shop_id where map.business_id=b and map.shop_id=p_shop and map.active and p.active and p.logic_type='CASH' and p.id<>p_method and map.finance_account_id<>p_account) then return jsonb_build_object('ok',false,'code','finance_cash_mapping_conflict');end if;
 end if;
 return public.set_payment_method_finance_account_v1(p_actor,p_shop,p_method,p_account,p_version,p_command);
end $$;
revoke all on function public.finance_link_payment_method_account_v1(uuid,uuid,uuid,uuid,bigint,text) from public,anon,authenticated;
grant execute on function public.finance_link_payment_method_account_v1(uuid,uuid,uuid,uuid,bigint,text) to service_role;
