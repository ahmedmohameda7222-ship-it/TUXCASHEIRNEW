-- Receive-only private Admin Realtime lease. The random topic is a short-lived,
-- narrow read capability: never publish session hash, shop ID, or business data.
create table private.tux_admin_realtime_leases (
 session_id uuid primary key references public.admin_sessions(id) on delete cascade,
 shop_id uuid not null references public.shops(id) on delete cascade,
 topic text not null unique check(topic ~ '^tux:admin:hint:[0-9a-f]{64}$'),
 expires_at timestamptz not null
);
create index tux_admin_realtime_shop on private.tux_admin_realtime_leases(shop_id,expires_at);
alter table private.tux_admin_realtime_leases enable row level security;
revoke all on private.tux_admin_realtime_leases from public,anon,authenticated,service_role;

create function private.tux_admin_realtime_enabled_v1() returns boolean language sql stable security definer set search_path=pg_catalog,public,private as $$
 select exists(select 1 from pg_class where oid=to_regclass('realtime.messages') and relrowsecurity)
 and to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null
 and exists(select 1 from pg_policy where polrelid=to_regclass('realtime.messages') and polname='tux_admin_hint_read_exact')
 and exists(select 1 from pg_policy where polrelid=to_regclass('realtime.messages') and polname='tux_admin_hint_read_fence')
 and exists(select 1 from pg_policy where polrelid=to_regclass('realtime.messages') and polname='tux_admin_hint_insert_fence')
 and exists(select 1 from pg_policy where polrelid=to_regclass('realtime.messages') and polname='tux_admin_hint_update_fence')
 and exists(select 1 from pg_policy where polrelid=to_regclass('realtime.messages') and polname='tux_admin_hint_delete_fence')
$$;
revoke all on function private.tux_admin_realtime_enabled_v1() from public,anon,authenticated,service_role;

-- Match the existing single-shop OWNER session rule. Realtime caches join
-- authorization, so the publisher repeats this check for each committed signal.
create function private.tux_admin_realtime_can_receive_v1(p_topic text) returns boolean language sql volatile security definer set search_path=pg_catalog,public,private as $$
 select p_topic ~ '^tux:admin:hint:[0-9a-f]{64}$' and exists(
 select 1 from private.tux_admin_realtime_leases l
 join public.admin_sessions s on s.id=l.session_id
 join public.business_employees e on e.id=s.employee_id and e.business_id=s.business_id
 join public.business_shops bs on bs.business_id=e.business_id and bs.shop_id=l.shop_id
 join public.shops sh on sh.id=bs.shop_id
 where l.topic=p_topic and l.expires_at>clock_timestamp() and s.expires_at>clock_timestamp() and s.revoked_at is null
 and e.active and e.role='OWNER' and e.pin_hash is not null and s.credential_version=e.credential_version
 and sh.active and sh.lifecycle_state='ACTIVE'
 and not exists(select 1 from public.business_shops extra join public.shops x on x.id=extra.shop_id where extra.business_id=e.business_id and x.id<>sh.id and x.active and x.lifecycle_state='ACTIVE'))
$$;
revoke all on function private.tux_admin_realtime_can_receive_v1(text) from public,anon,authenticated,service_role;
grant execute on function private.tux_admin_realtime_can_receive_v1(text) to anon,authenticated;

-- RLS is both permissive for a valid capability and restrictive within our
-- namespace even if other applications have broad Realtime policies. No INSERT,
-- UPDATE, DELETE, replay/presence privileges on protected topics.
do $policies$
begin
 if to_regclass('realtime.messages') is null or to_regprocedure('realtime.topic()') is null then return;end if;
 -- Native migration smoke intentionally has no realtime schema. On actual
 -- Supabase require existing RLS; don't enable a broad provider table ourselves.
 if not exists(select 1 from pg_class where oid=to_regclass('realtime.messages') and relrowsecurity) then return;end if;
 execute $sql$create policy tux_admin_hint_read_exact on realtime.messages for select to anon,authenticated
 using (extension='broadcast' and topic=(select realtime.topic()) and private.tux_admin_realtime_can_receive_v1((select realtime.topic())))$sql$;
 execute $sql$create policy tux_admin_hint_read_fence on realtime.messages as restrictive for select to anon,authenticated
 using ((topic not like 'tux:admin:hint:%' and coalesce((select realtime.topic()),'') not like 'tux:admin:hint:%') or
 (extension='broadcast' and topic=(select realtime.topic()) and private.tux_admin_realtime_can_receive_v1((select realtime.topic()))))$sql$;
 execute $sql$create policy tux_admin_hint_insert_fence on realtime.messages as restrictive for insert to anon,authenticated
 with check (topic not like 'tux:admin:hint:%' and coalesce((select realtime.topic()),'') not like 'tux:admin:hint:%')$sql$;
 execute $sql$create policy tux_admin_hint_update_fence on realtime.messages as restrictive for update to anon,authenticated
 using (topic not like 'tux:admin:hint:%' and coalesce((select realtime.topic()),'') not like 'tux:admin:hint:%')
 with check (topic not like 'tux:admin:hint:%' and coalesce((select realtime.topic()),'') not like 'tux:admin:hint:%')$sql$;
 execute $sql$create policy tux_admin_hint_delete_fence on realtime.messages as restrictive for delete to anon,authenticated
 using (topic not like 'tux:admin:hint:%' and coalesce((select realtime.topic()),'') not like 'tux:admin:hint:%')$sql$;
end $policies$;

create function public.issue_tux_admin_realtime_capability_v1(p_token_hash text,p_csrf_hash text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare sid uuid; shop uuid; session_expires timestamptz; lease private.tux_admin_realtime_leases%rowtype; stamp timestamptz:=clock_timestamp();
begin
 if coalesce(p_token_hash,'') !~ '^[0-9a-f]{64}$' or coalesce(p_csrf_hash,'') !~ '^[0-9a-f]{64}$' then return null;end if;
 select s.id,sh.id,s.expires_at into sid,shop,session_expires
 from public.admin_sessions s join public.business_employees e on e.id=s.employee_id and e.business_id=s.business_id
 join public.business_shops bs on bs.business_id=e.business_id join public.shops sh on sh.id=bs.shop_id
 where s.token_hash=p_token_hash and s.csrf_token_hash=p_csrf_hash and s.revoked_at is null and s.expires_at>stamp
 and e.active and e.role='OWNER' and e.pin_hash is not null and s.credential_version=e.credential_version and sh.active and sh.lifecycle_state='ACTIVE'
 and not exists(select 1 from public.business_shops extra join public.shops x on x.id=extra.shop_id where extra.business_id=e.business_id and x.id<>sh.id and x.active and x.lifecycle_state='ACTIVE')
 for share of s,e;
 if sid is null then return null;end if;
 if not private.tux_admin_realtime_enabled_v1() then return jsonb_build_object('available',false);end if;
 -- One lease per admin session, reuse within the 120 second window; rotate near
 -- expiry. No raw session token/hash or privileged provider key leave server.
 insert into private.tux_admin_realtime_leases(session_id,shop_id,topic,expires_at)
 values(sid,shop,'tux:admin:hint:'||encode(extensions.gen_random_bytes(32),'hex'),least(session_expires,stamp+interval '120 seconds'))
 on conflict(session_id) do update set
 shop_id=excluded.shop_id,
 topic=case when private.tux_admin_realtime_leases.expires_at<=stamp+interval '30 seconds' or private.tux_admin_realtime_leases.shop_id<>excluded.shop_id then excluded.topic else private.tux_admin_realtime_leases.topic end,
 expires_at=case when private.tux_admin_realtime_leases.expires_at<=stamp+interval '30 seconds' or private.tux_admin_realtime_leases.shop_id<>excluded.shop_id then excluded.expires_at else private.tux_admin_realtime_leases.expires_at end
 returning * into lease;
 delete from private.tux_admin_realtime_leases where session_id in (select session_id from private.tux_admin_realtime_leases where expires_at<stamp-interval '10 minutes' limit 100 for update skip locked);
 return jsonb_build_object('shopId',shop,'topic',lease.topic,'expiresIn',greatest(0,floor(extract(epoch from lease.expires_at-clock_timestamp()))::int));
end $$;
revoke all on function public.issue_tux_admin_realtime_capability_v1(text,text) from public,anon,authenticated;
grant execute on function public.issue_tux_admin_realtime_capability_v1(text,text) to service_role;

create function private.tux_publish_admin_hint_v1(p_shop uuid) returns void language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare l record;
begin
 if not private.tux_admin_realtime_enabled_v1() then return;end if;
 for l in select lease.topic from private.tux_admin_realtime_leases lease
 join public.admin_sessions s on s.id=lease.session_id
 join public.business_employees e on e.id=s.employee_id and e.business_id=s.business_id
 where lease.shop_id=p_shop and lease.expires_at>clock_timestamp() and s.expires_at>clock_timestamp() and s.revoked_at is null
 and e.active and e.role='OWNER' and e.pin_hash is not null and s.credential_version=e.credential_version
 for share of lease,s,e skip locked
 loop
  if private.tux_admin_realtime_can_receive_v1(l.topic) then
   -- DB broadcast occurs in the durable transaction. No business content in payload.
   execute 'select realtime.send($1,$2,$3,true)' using '{"kind":"invalidate"}'::jsonb,'invalidate',l.topic;
  end if;
 end loop;
end $$;
revoke all on function private.tux_publish_admin_hint_v1(uuid) from public,anon,authenticated,service_role;

-- Preserve existing revision path and transactional coalescing; add one hint per
-- affected shop/transaction. Hint failure cannot roll back canonical business data.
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
 end loop;
 delete from private.tux_invalidation_pending where transaction_id=new.transaction_id;
 return null;
end $$;
