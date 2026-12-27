-- Standalone read-only revision-probe foundation; no Realtime or signing-key change.
create table private.tux_invalidation_revisions(
 shop_id uuid not null references public.shops(id) on delete cascade,
 scope text not null check(scope in ('configuration','orders','inventory','purchasing','finance','staff','customers','whatsapp')),
 revision bigint not null check(revision>0), primary key(shop_id,scope)
);
create table private.tux_invalidation_pending(
 transaction_id xid8 not null,
 shop_id uuid not null,
 scope text not null,
 primary key(transaction_id,shop_id,scope)
);
alter table private.tux_invalidation_revisions enable row level security;
alter table private.tux_invalidation_pending enable row level security;
revoke all on private.tux_invalidation_revisions,private.tux_invalidation_pending from public,anon,authenticated,service_role;

-- Statement-level transition relations collapse large batches. The pending
-- queue further coalesces all statements in a transaction. No canonical rows,
-- employee/worker IDs, order IDs, amounts, or other personal data are sent.
create function private.tux_queue_invalidation_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare src text; q text;
begin
 if tg_op='INSERT' then src:='select * from new_rows';
 elsif tg_op='DELETE' then src:='select * from old_rows';
 else src:='select * from old_rows union all select * from new_rows'; end if;
 if tg_argv[1]='shop' then
   q:='select distinct r.shop_id from ('||src||') r where r.shop_id is not null';
 elsif tg_argv[1]='business' then
   q:='select distinct s.shop_id from ('||src||') r join public.business_shops s on s.business_id=r.business_id';
 elsif tg_argv[1]='shop_or_business' then
   q:='select distinct coalesce(r.shop_id,s.shop_id) from ('||src||') r left join public.business_shops s on r.shop_id is null and s.business_id=r.business_id where coalesce(r.shop_id,s.shop_id) is not null';
 elsif tg_argv[1]='purchase' then
   q:='select distinct p.shop_id from ('||src||') r join private.direct_purchases p on p.id=r.purchase_id';
 else raise exception 'unsupported invalidation mapping'; end if;
 execute 'insert into private.tux_invalidation_pending(transaction_id,shop_id,scope) select pg_current_xact_id(),shops.shop_id,$1 from ('||q||') shops(shop_id) on conflict do nothing' using tg_argv[0];
 return null;
end $$;

create function private.tux_flush_invalidation_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare r record;
begin
 -- First deferred invocation drains transaction in a fixed order, subsequent
 -- deferred invocations are no-ops. Scope locks are acquired only at end.
 for r in select shop_id,scope from private.tux_invalidation_pending
   where transaction_id=new.transaction_id order by shop_id,scope
 loop
   if exists(select 1 from public.shops s where s.id=r.shop_id) then
     insert into private.tux_invalidation_revisions(shop_id,scope,revision)
       values(r.shop_id,r.scope,1)
       on conflict(shop_id,scope) do update set revision=private.tux_invalidation_revisions.revision+1
       ;
   end if;
 end loop;
 delete from private.tux_invalidation_pending where transaction_id=new.transaction_id;
 return null;
end $$;
create constraint trigger tux_invalidation_flush after insert on private.tux_invalidation_pending
 deferrable initially deferred for each row execute function private.tux_flush_invalidation_v1();
revoke all on function private.tux_queue_invalidation_v1(),private.tux_flush_invalidation_v1() from public,anon,authenticated,service_role;

-- Raw revision map remains private, even from service_role. Only narrow
-- service wrappers perform a same-statement authoritative auth+scope check.
create function private.tux_read_revision_map_v1(p_shop uuid,p_scopes text[]) returns jsonb
language sql stable security definer set search_path=pg_catalog,public,private as $$
 select jsonb_build_object('shopId',p_shop,'scopes',
  (select jsonb_object_agg(wanted.scope,coalesce(r.revision,0)::text)
   from unnest(p_scopes) wanted(scope)
   left join private.tux_invalidation_revisions r on r.shop_id=p_shop and r.scope=wanted.scope))
$$;
revoke all on function private.tux_read_revision_map_v1(uuid,text[]) from public,anon,authenticated,service_role;

create function public.read_tux_admin_revision_probe_v1(p_token_hash text) returns jsonb
language sql stable security definer set search_path=pg_catalog,public,private as $$
 with authorized_scope as (
  select sh.id
  from public.admin_sessions s
  join public.business_employees e on e.id=s.employee_id and e.business_id=s.business_id
  join public.business_shops bs on bs.business_id=e.business_id
  join public.shops sh on sh.id=bs.shop_id
  where s.token_hash=p_token_hash and p_token_hash ~ '^[0-9a-f]{64}$'
    and s.revoked_at is null and s.expires_at>now() and e.active and e.role='OWNER'
    and e.pin_hash is not null and s.credential_version=e.credential_version
    and sh.active and sh.lifecycle_state='ACTIVE'
 ), single_shop as (select array_agg(id) shops from authorized_scope)
 select case when cardinality(shops)=1 then private.tux_read_revision_map_v1(shops[1],
   array['configuration','orders','inventory','purchasing','finance','staff','customers','whatsapp'])
 else null end from single_shop
$$;
revoke all on function public.read_tux_admin_revision_probe_v1(text) from public,anon,authenticated;
grant execute on function public.read_tux_admin_revision_probe_v1(text) to service_role;

create function public.read_tux_operations_revision_probe_v1(p_auth_user_id uuid,p_device_id uuid) returns jsonb
language sql stable security definer set search_path=pg_catalog,public,private as $$
 select private.tux_read_revision_map_v1(d.shop_id,
 array['configuration','orders','inventory','purchasing','staff','whatsapp'])
 from public.devices d join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id
 join public.shops sh on sh.id=d.shop_id
 where d.id=p_device_id and d.auth_user_id=p_auth_user_id and d.active and m.active and m.role='OPERATIONS_DEVICE'
 and sh.active and sh.lifecycle_state='ACTIVE'
$$;
revoke all on function public.read_tux_operations_revision_probe_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.read_tux_operations_revision_probe_v1(uuid,uuid) to service_role;

do $$
declare m record; op text; refs text;
begin
 for m in select * from (values
 ('public.operations_configuration_snapshots','configuration','shop'),
 ('public.orders','orders','shop'),('public.online_order_requests','orders','shop'),
 ('public.payments','orders','shop'),('public.admin_order_refunds','orders','shop'),
 ('public.inventory_items','inventory','shop'),('public.inventory_movements','inventory','shop'),
 ('public.inventory_reservations','inventory','shop'),('public.inventory_unit_conversions','inventory','shop'),
 ('private.direct_purchases','purchasing','shop'),('private.direct_purchase_payments','purchasing','purchase'),
 ('private.direct_purchase_returns','purchasing','purchase'),('public.suppliers','purchasing','business'),
 ('public.finance_accounts','finance','shop_or_business'),('public.finance_movements','finance','shop_or_business'),
 ('public.expenses','finance','shop'),('public.cashier_reconciliations','finance','shop'),
 ('public.reconciliations','finance','shop'),('public.reconciliation_lines','finance','shop'),
 ('private.finance_profit_distributions','finance','shop'),
 ('public.workers','staff','shop'),('public.worker_sessions','staff','shop'),('public.business_days','staff','shop'),
 ('public.business_employees','staff','business'),('public.employee_compensation','staff','business'),
 ('public.employee_shop_assignments','staff','shop'),('public.customer_contacts','customers','shop'),
 ('public.whatsapp_messages','whatsapp','shop'),('public.whatsapp_conversations','whatsapp','shop'),
 ('public.whatsapp_channels','whatsapp','shop'),('public.whatsapp_admin_preferences','whatsapp','shop')
 ) as t(tab,scope,mapping)
 loop
  foreach op in array array['insert','update','delete'] loop
    refs:=case op when 'insert' then 'new table as new_rows' when 'delete' then 'old table as old_rows' else 'old table as old_rows new table as new_rows' end;
    execute format('create trigger %I after %s on %s referencing %s for each statement execute function private.tux_queue_invalidation_v1(%L,%L)',
      'tux_invalidate_'||op,op,m.tab,refs,m.scope,m.mapping);
  end loop;
 end loop;
end $$;
