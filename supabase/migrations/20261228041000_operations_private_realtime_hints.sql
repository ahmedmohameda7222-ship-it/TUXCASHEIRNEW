-- Short-lived, receive-only capability derived only from verified enrolled device authority.
create table private.tux_operations_realtime_leases (
 device_id uuid primary key references public.devices(id) on delete cascade,
 auth_user_id uuid not null references auth.users(id) on delete cascade,
 shop_id uuid not null references public.shops(id) on delete cascade,
 topic text not null unique check(topic ~ '^tux:operations:hint:[0-9a-f]{64}$'),
 expires_at timestamptz not null
);
create index tux_operations_realtime_shop on private.tux_operations_realtime_leases(shop_id,expires_at);
alter table private.tux_operations_realtime_leases enable row level security;
revoke all on private.tux_operations_realtime_leases from public,anon,authenticated,service_role;
create function private.tux_operations_realtime_enabled_v1() returns boolean language sql stable security definer set search_path=pg_catalog,public,private as $$
 select exists(select 1 from pg_class where oid=to_regclass('realtime.messages') and relrowsecurity)
 and to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null
 and exists(select 1 from pg_policy where polrelid=to_regclass('realtime.messages') and polname='tux_operations_hint_read_exact')
 and exists(select 1 from pg_policy where polrelid=to_regclass('realtime.messages') and polname='tux_operations_hint_read_fence')
 and exists(select 1 from pg_policy where polrelid=to_regclass('realtime.messages') and polname='tux_operations_hint_insert_fence')
 and exists(select 1 from pg_policy where polrelid=to_regclass('realtime.messages') and polname='tux_operations_hint_update_fence')
 and exists(select 1 from pg_policy where polrelid=to_regclass('realtime.messages') and polname='tux_operations_hint_delete_fence')
$$;
revoke all on function private.tux_operations_realtime_enabled_v1() from public,anon,authenticated,service_role;


create function private.tux_operations_realtime_can_receive_v1(p_topic text) returns boolean language sql volatile security definer set search_path=pg_catalog,public,private as $$
 select p_topic ~ '^tux:operations:hint:[0-9a-f]{64}$' and exists(
 select 1 from private.tux_operations_realtime_leases l
 join public.devices d on d.id=l.device_id and d.auth_user_id=l.auth_user_id and d.shop_id=l.shop_id
 join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id
 join public.shops sh on sh.id=d.shop_id
 where l.topic=p_topic and l.expires_at>clock_timestamp() and d.active and m.active and m.role='OPERATIONS_DEVICE'
 and sh.active and sh.lifecycle_state='ACTIVE')
$$;
revoke all on function private.tux_operations_realtime_can_receive_v1(text) from public,anon,authenticated,service_role;
grant execute on function private.tux_operations_realtime_can_receive_v1(text) to anon,authenticated;
do $policies$
begin
 if to_regclass('realtime.messages') is null or to_regprocedure('realtime.topic()') is null then return;end if;
 -- Native migration smoke intentionally has no realtime schema. On actual
 -- Supabase require existing RLS; don't enable a broad provider table ourselves.
 if not exists(select 1 from pg_class where oid=to_regclass('realtime.messages') and relrowsecurity) then return;end if;
 execute $sql$create policy tux_operations_hint_read_exact on realtime.messages for select to anon,authenticated
 using (extension='broadcast' and topic=(select realtime.topic()) and private.tux_operations_realtime_can_receive_v1((select realtime.topic())))$sql$;
 execute $sql$create policy tux_operations_hint_read_fence on realtime.messages as restrictive for select to anon,authenticated
 using ((topic not like 'tux:operations:hint:%' and coalesce((select realtime.topic()),'') not like 'tux:operations:hint:%') or
 (extension='broadcast' and topic=(select realtime.topic()) and private.tux_operations_realtime_can_receive_v1((select realtime.topic()))))$sql$;
 execute $sql$create policy tux_operations_hint_insert_fence on realtime.messages as restrictive for insert to anon,authenticated
 with check (topic not like 'tux:operations:hint:%' and coalesce((select realtime.topic()),'') not like 'tux:operations:hint:%')$sql$;
 execute $sql$create policy tux_operations_hint_update_fence on realtime.messages as restrictive for update to anon,authenticated
 using (topic not like 'tux:operations:hint:%' and coalesce((select realtime.topic()),'') not like 'tux:operations:hint:%')
 with check (topic not like 'tux:operations:hint:%' and coalesce((select realtime.topic()),'') not like 'tux:operations:hint:%')$sql$;
 execute $sql$create policy tux_operations_hint_delete_fence on realtime.messages as restrictive for delete to anon,authenticated
 using (topic not like 'tux:operations:hint:%' and coalesce((select realtime.topic()),'') not like 'tux:operations:hint:%')$sql$;
end $policies$;


create function public.issue_tux_operations_realtime_capability_v1(p_auth_user_id uuid,p_device_id uuid,p_jwt_expires_at timestamptz) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare shop uuid; lease private.tux_operations_realtime_leases%rowtype; stamp timestamptz:=clock_timestamp();
begin
 if p_jwt_expires_at is null or p_jwt_expires_at<=stamp then return null;end if;
 select d.shop_id into shop from public.devices d join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id
 join public.shops sh on sh.id=d.shop_id
 where d.id=p_device_id and d.auth_user_id=p_auth_user_id and d.active and m.active and m.role='OPERATIONS_DEVICE' and sh.active and sh.lifecycle_state='ACTIVE'
 for share of d,m,sh;
 if shop is null then return null;end if;
 if not private.tux_operations_realtime_enabled_v1() then return jsonb_build_object('available',false);end if;
 insert into private.tux_operations_realtime_leases(device_id,auth_user_id,shop_id,topic,expires_at)
 values(p_device_id,p_auth_user_id,shop,'tux:operations:hint:'||encode(extensions.gen_random_bytes(32),'hex'),least(p_jwt_expires_at,stamp+interval '120 seconds'))
 on conflict(device_id) do update set
 auth_user_id=excluded.auth_user_id,shop_id=excluded.shop_id,
 topic=case when private.tux_operations_realtime_leases.expires_at<=stamp+interval '30 seconds' or private.tux_operations_realtime_leases.shop_id<>excluded.shop_id or private.tux_operations_realtime_leases.auth_user_id<>excluded.auth_user_id then excluded.topic else private.tux_operations_realtime_leases.topic end,
 expires_at=case when private.tux_operations_realtime_leases.expires_at<=stamp+interval '30 seconds' or private.tux_operations_realtime_leases.shop_id<>excluded.shop_id or private.tux_operations_realtime_leases.auth_user_id<>excluded.auth_user_id then excluded.expires_at else least(p_jwt_expires_at,private.tux_operations_realtime_leases.expires_at) end
 returning * into lease;
 delete from private.tux_operations_realtime_leases where device_id in (select device_id from private.tux_operations_realtime_leases where expires_at<stamp-interval '10 minutes' limit 100 for update skip locked);
 return jsonb_build_object('shopId',shop,'topic',lease.topic,'expiresIn',greatest(0,floor(extract(epoch from lease.expires_at-clock_timestamp()))::int));
end $$;
revoke all on function public.issue_tux_operations_realtime_capability_v1(uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.issue_tux_operations_realtime_capability_v1(uuid,uuid,timestamptz) to service_role;

create function private.tux_publish_operations_hint_v1(p_shop uuid) returns void language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare l record;
begin
 if not private.tux_operations_realtime_enabled_v1() then return;end if;
 for l in select lease.topic from private.tux_operations_realtime_leases lease
 join public.devices d on d.id=lease.device_id and d.auth_user_id=lease.auth_user_id and d.shop_id=lease.shop_id
 join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id
 join public.shops sh on sh.id=d.shop_id
 where lease.shop_id=p_shop and lease.expires_at>clock_timestamp() and d.active and m.active and m.role='OPERATIONS_DEVICE' and sh.active and sh.lifecycle_state='ACTIVE'
 for share of lease,d,m,sh skip locked
 loop
  if private.tux_operations_realtime_can_receive_v1(l.topic) then
   execute 'select realtime.send($1,$2,$3,true)' using '{"kind":"invalidate"}'::jsonb,'invalidate',l.topic;
  end if;
 end loop;
end $$;
revoke all on function private.tux_publish_operations_hint_v1(uuid) from public,anon,authenticated,service_role;
create or replace function private.tux_flush_invalidation_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare r record;
begin
 for r in select shop_id,scope from private.tux_invalidation_pending where transaction_id=new.transaction_id order by shop_id,scope loop
  if exists(select 1 from public.shops s where s.id=r.shop_id) then
   insert into private.tux_invalidation_revisions(shop_id,scope,revision) values(r.shop_id,r.scope,1)
   on conflict(shop_id,scope) do update set revision=private.tux_invalidation_revisions.revision+1;
  end if;
 end loop;
 for r in select distinct shop_id from private.tux_invalidation_pending where transaction_id=new.transaction_id order by shop_id loop
  begin perform private.tux_publish_admin_hint_v1(r.shop_id);
  exception when others then null;end;
  begin perform private.tux_publish_operations_hint_v1(r.shop_id);
  exception when others then null;end;
 end loop;
 delete from private.tux_invalidation_pending where transaction_id=new.transaction_id;
 return null;
end $$;
