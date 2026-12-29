-- Default closed, versioned per restaurant. No seeded enablement.
create table private.public_delivery_release (
  shop_id uuid primary key references public.shops(id) on delete restrict,
  enabled boolean not null,
  version bigint not null check (version > 0),
  updated_at timestamptz not null default now()
);
alter table private.public_delivery_release enable row level security;
revoke all on private.public_delivery_release from public,anon,authenticated,service_role;

create function public.read_tux_public_delivery_release_v1(p_shop_id uuid) returns boolean
language sql stable security definer set search_path=pg_catalog,public,private as $$
 select coalesce((select r.enabled from private.public_delivery_release r join public.shops s on s.id=r.shop_id where r.shop_id=p_shop_id and s.active),false)
$$;
revoke all on function public.read_tux_public_delivery_release_v1(uuid) from public,anon,authenticated,service_role;
grant execute on function public.read_tux_public_delivery_release_v1(uuid) to anon,authenticated,service_role;

create function public.set_admin_public_delivery_release_v1(p_employee_id uuid,p_shop_id uuid,p_expected_version bigint,p_enabled boolean) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_business uuid; v_role text; v_authorized boolean; v_version bigint; v_enabled boolean;
begin
 select a.authorized,a.business_id,a.employee_role into v_authorized,v_business,v_role from public.resolve_admin_authorization_v1(p_employee_id,p_shop_id,'delivery.manage') a;
 if not coalesce(v_authorized,false) or p_shop_id is null then raise exception 'TUX_ADMIN_DELIVERY_PERMISSION_REQUIRED';end if;
 if v_role is distinct from 'OWNER' then return jsonb_build_object('ok',false,'code','delivery_release_owner_required');end if;
 if p_expected_version is null or p_expected_version < 0 or p_enabled is null then return jsonb_build_object('ok',false,'code','invalid_public_delivery_release');end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop_id::text,0));
 select r.version,r.enabled into v_version,v_enabled from private.public_delivery_release r where r.shop_id=p_shop_id for update;
 v_version:=coalesce(v_version,0);v_enabled:=coalesce(v_enabled,false);
 if v_version is distinct from p_expected_version then return jsonb_build_object('ok',false,'code','stale_public_delivery_release','currentVersion',v_version,'enabled',v_enabled);end if;
 if v_enabled is not distinct from p_enabled then return jsonb_build_object('ok',true,'version',v_version,'enabled',v_enabled);end if;
 insert into private.public_delivery_release(shop_id,enabled,version) values(p_shop_id,p_enabled,v_version+1)
 on conflict(shop_id) do update set enabled=excluded.enabled,version=excluded.version,updated_at=now();
 insert into public.admin_audit_events(business_id,shop_id,actor_kind,actor_employee_id,actor_role,action_type,entity_type,entity_id,before_value,after_value)
 values(v_business,p_shop_id,'HUMAN',p_employee_id,v_role,'PUBLIC_DELIVERY_RELEASE_CHANGED','PUBLIC_DELIVERY_RELEASE',p_shop_id::text,
 jsonb_build_object('enabled',v_enabled,'version',v_version),jsonb_build_object('enabled',p_enabled,'version',v_version+1));
 return jsonb_build_object('ok',true,'version',v_version+1,'enabled',p_enabled);
end $$;
revoke all on function public.set_admin_public_delivery_release_v1(uuid,uuid,bigint,boolean) from public,anon,authenticated,service_role;
grant execute on function public.set_admin_public_delivery_release_v1(uuid,uuid,bigint,boolean) to service_role;

-- Keep both the release and saved quote guards. Lock against concurrent
-- release closure; existing histories and idempotent retries remain intact.
create or replace function private.reject_new_public_delivery_v2() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare released boolean;
begin
 if new.fulfillment_preference='DELIVERY' then
  perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||new.shop_id::text,0));
  select r.enabled into released from private.public_delivery_release r join public.shops s on s.id=r.shop_id where r.shop_id=new.shop_id and s.active for share of r;
  if not coalesce(released,false) then raise exception 'TUX_PUBLIC_DELIVERY_TEMPORARILY_DISABLED';end if;
 end if;
 return new;
end $$;
revoke all on function private.reject_new_public_delivery_v2() from public,anon,authenticated,service_role;
