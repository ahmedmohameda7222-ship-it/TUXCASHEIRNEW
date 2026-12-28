-- Polygon zones for geographic delivery; manual zones keep a null boundary.
create function private.valid_delivery_polygon_v1(b jsonb) returns boolean language plpgsql immutable
set search_path=pg_catalog as $$
declare xs numeric[];ys numeric[];n int;i int;j int;k int;l int;a numeric:=0;c1 numeric;c2 numeric;c3 numeric;c4 numeric;
begin
 if jsonb_typeof(b) is distinct from 'object' or b->>'kind' is distinct from 'POLYGON' or b-'kind'-'points'<>'{}'::jsonb or jsonb_typeof(b->'points') is distinct from 'array' then return false;end if;
 n:=jsonb_array_length(b->'points');if n not between 3 and 100 then return false;end if;
 if exists(select 1 from jsonb_array_elements(b->'points') p(v) where jsonb_typeof(v) is distinct from 'object' or v-'latitude'-'longitude'<>'{}'::jsonb or jsonb_typeof(v->'latitude') is distinct from 'number' or jsonb_typeof(v->'longitude') is distinct from 'number' or (v->>'latitude')::numeric not between -85 and 85 or (v->>'longitude')::numeric not between -180 and 180) then return false;end if;
 if (select count(distinct ((v->>'latitude')::numeric,(v->>'longitude')::numeric)) from jsonb_array_elements(b->'points') p(v))<>n then return false;end if;
 select array_agg((v->>'longitude')::numeric order by ord),array_agg((v->>'latitude')::numeric order by ord) into xs,ys from jsonb_array_elements(b->'points') with ordinality p(v,ord);
 if (select max(x)-min(x) from unnest(xs) as x)>=180 then return false;end if;
 for i in 1..n loop
  k:=i%n+1;a:=a+xs[i]*ys[k]-ys[i]*xs[k];
  for j in i+2..n loop
   if i=1 and j=n then continue;end if;l:=j%n+1;
   if greatest(xs[i],xs[k])<least(xs[j],xs[l]) or greatest(xs[j],xs[l])<least(xs[i],xs[k]) or greatest(ys[i],ys[k])<least(ys[j],ys[l]) or greatest(ys[j],ys[l])<least(ys[i],ys[k]) then continue;end if;
   c1:=(xs[k]-xs[i])*(ys[j]-ys[i])-(ys[k]-ys[i])*(xs[j]-xs[i]);
   c2:=(xs[k]-xs[i])*(ys[l]-ys[i])-(ys[k]-ys[i])*(xs[l]-xs[i]);
   c3:=(xs[l]-xs[j])*(ys[i]-ys[j])-(ys[l]-ys[j])*(xs[i]-xs[j]);
   c4:=(xs[l]-xs[j])*(ys[k]-ys[j])-(ys[l]-ys[j])*(xs[k]-xs[j]);
   if c1*c2<=0 and c3*c4<=0 then return false;end if;
  end loop;
 end loop;
 return abs(a)>0.000000000001;
exception when others then return false;
end $$;
revoke all on function private.valid_delivery_polygon_v1(jsonb) from public,anon,authenticated,service_role;

create function public.manage_admin_delivery_zone_v3(p_employee_id uuid,p_shop_id uuid,p_zone_id uuid,p_expected_version bigint,
 p_name text,p_fee_minor bigint,p_active boolean,p_delete boolean,p_boundary jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_role text; v_authorized boolean; v_zone public.delivery_zones%rowtype; v_id uuid;v_version bigint;v_snapshot bigint;
begin
 select a.authorized,a.employee_role into v_authorized,v_role from public.resolve_admin_authorization_v1(p_employee_id,p_shop_id,'delivery.manage') a;
 if not coalesce(v_authorized,false) then raise exception 'TUX_ADMIN_DELIVERY_PERMISSION_REQUIRED';end if;
 if v_role is distinct from 'OWNER' then return jsonb_build_object('ok',false,'code','delivery_zone_owner_required');end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop_id::text,0));
 if not exists(select 1 from public.operations_configuration_snapshots where shop_id=p_shop_id) then return jsonb_build_object('ok',false,'code','delivery_configuration_not_ready');end if;
 if not p_delete and (nullif(btrim(p_name),'') is null or length(btrim(p_name))>160 or p_fee_minor is null or p_fee_minor not between 0 and 9007199254740991 or p_active is null or (p_boundary is not null and not private.valid_delivery_polygon_v1(p_boundary))) then
  return jsonb_build_object('ok',false,'code','invalid_delivery_zone');end if;
 if p_zone_id is not null then
  select * into v_zone from public.delivery_zones where id=p_zone_id and shop_id=p_shop_id and deleted_at is null for update;
  if not found then return jsonb_build_object('ok',false,'code','delivery_zone_not_found');end if;
  if v_zone.admin_version is distinct from p_expected_version then return jsonb_build_object('ok',false,'code','stale_delivery_zone_version','currentVersion',v_zone.admin_version);end if;
 elsif p_delete or p_expected_version is not null then return jsonb_build_object('ok',false,'code','invalid_delivery_zone');end if;
 if not p_delete and exists(select 1 from public.delivery_zones where shop_id=p_shop_id and deleted_at is null and lower(name)=lower(btrim(p_name)) and id is distinct from p_zone_id) then
  return jsonb_build_object('ok',false,'code','delivery_zone_name_conflict');end if;
 if p_delete then
  update public.delivery_zones set active=false,deleted_at=now(),admin_version=admin_version+1,updated_at=now() where id=p_zone_id returning id,admin_version into v_id,v_version;
 elsif p_zone_id is null then
  insert into public.delivery_zones(id,shop_id,name,fee_minor,active,sort_order,boundary_json,priority,minimum_order_minor,fallback_shop_id,fallback_enabled,admin_version)
  values(gen_random_uuid(),p_shop_id,btrim(p_name),p_fee_minor,p_active,coalesce((select max(sort_order)+1 from public.delivery_zones where shop_id=p_shop_id),0),p_boundary,0,0,null,false,1)
  returning id,admin_version into v_id,v_version;
 else
  update public.delivery_zones set name=btrim(p_name),fee_minor=p_fee_minor,active=p_active,boundary_json=p_boundary,priority=0,minimum_order_minor=0,fallback_shop_id=null,fallback_enabled=false,admin_version=admin_version+1,updated_at=now()
  where id=p_zone_id returning id,admin_version into v_id,v_version;
 end if;
 v_snapshot:=private.publish_delivery_zone_snapshot_v2(p_shop_id);
 return jsonb_build_object('ok',true,'zoneId',v_id,'version',v_version,'configurationVersion',v_snapshot);
end $$;
revoke all on function public.manage_admin_delivery_zone_v3(uuid,uuid,uuid,bigint,text,bigint,boolean,boolean,jsonb) from public,anon,authenticated;
grant execute on function public.manage_admin_delivery_zone_v3(uuid,uuid,uuid,bigint,text,bigint,boolean,boolean,jsonb) to service_role;

-- Older Admin deployments can still edit an existing zone's label/fee/status
-- without erasing its configured boundary. The owner/version lock is held by v3.
create or replace function public.manage_admin_delivery_zone_v2(p_employee_id uuid,p_shop_id uuid,p_zone_id uuid,p_expected_version bigint,p_name text,p_fee_minor bigint,p_active boolean,p_delete boolean) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare boundary jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop_id::text,0));
 select boundary_json into boundary from public.delivery_zones where id=p_zone_id and shop_id=p_shop_id;
 return public.manage_admin_delivery_zone_v3(p_employee_id,p_shop_id,p_zone_id,p_expected_version,p_name,p_fee_minor,p_active,p_delete,boundary);
end $$;

-- Stale quote, address edits and zone edits must serialize with insertion.
-- The pre-existing public-delivery kill switch remains in place. Activation
-- remains a separate release decision after Operations delivery settlement parity.
create function private.guard_saved_delivery_quote_v1() returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare a public.menu_customer_saved_addresses%rowtype;z public.delivery_zones%rowtype;s jsonb;config_version bigint;
begin
 if tg_op='UPDATE' then
  if old.delivery_routing_snapshot ? 'deliveryAddressId' and (new.delivery_routing_snapshot is distinct from old.delivery_routing_snapshot or new.delivery_address is distinct from old.delivery_address or new.delivery_latitude is distinct from old.delivery_latitude or new.delivery_longitude is distinct from old.delivery_longitude or new.delivery_zone_id is distinct from old.delivery_zone_id or new.delivery_zone_name is distinct from old.delivery_zone_name or new.delivery_minimum_order_minor is distinct from old.delivery_minimum_order_minor or new.delivery_fallback_used is distinct from old.delivery_fallback_used or new.delivery_fee_minor is distinct from old.delivery_fee_minor or new.customer_auth_user_id is distinct from old.customer_auth_user_id) then raise exception 'TUX_DELIVERY_QUOTE_CHANGED';end if;
  return new;
 end if;
 if new.fulfillment_preference<>'DELIVERY' then return new;end if;
 s:=new.delivery_routing_snapshot;
 if new.customer_auth_user_id is null or new.delivery_latitude is null or new.delivery_longitude is null or s->>'deliveryAddressId' is null or s->>'deliveryAddressRevision' is null or s->>'zoneVersion' is null or s->>'configurationVersion' is null or new.requested_total_minor is null or new.requested_shop_id is distinct from new.shop_id or new.delivery_fallback_used then raise exception 'TUX_DELIVERY_QUOTE_CHANGED';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||new.shop_id::text,0));
 select * into a from public.menu_customer_saved_addresses where id=(s->>'deliveryAddressId')::uuid and auth_user_id=new.customer_auth_user_id for share;
 if not found or a.latitude is null or a.longitude is null or a.revision is distinct from (s->>'deliveryAddressRevision')::bigint or a.latitude is distinct from new.delivery_latitude or a.longitude is distinct from new.delivery_longitude or concat_ws(', ',a.address,'Building '||a.building_number,'Apartment '||a.apartment_number,a.landmark) is distinct from new.delivery_address then raise exception 'TUX_DELIVERY_QUOTE_CHANGED';end if;
 select * into z from public.delivery_zones where id=new.delivery_zone_id and shop_id=new.shop_id and deleted_at is null for share;
 if not found or not z.active or z.boundary_json is null or not private.valid_delivery_polygon_v1(z.boundary_json) or not ((point(new.delivery_longitude,new.delivery_latitude)) <@ (select polygon('('||string_agg('('||(v->>'longitude')||','||(v->>'latitude')||')',',' order by ord)||')') from jsonb_array_elements(z.boundary_json->'points') with ordinality p(v,ord))) or z.admin_version is distinct from (s->>'zoneVersion')::bigint or z.fee_minor is distinct from new.delivery_fee_minor or z.name is distinct from new.delivery_zone_name then raise exception 'TUX_DELIVERY_QUOTE_CHANGED';end if;
 select max(version) into config_version from public.operations_configuration_snapshots where shop_id=new.shop_id;
 if config_version is distinct from (s->>'configurationVersion')::bigint then raise exception 'TUX_DELIVERY_QUOTE_CHANGED';end if;
 return new;
end $$;
revoke all on function private.guard_saved_delivery_quote_v1() from public,anon,authenticated,service_role;
create trigger zz_guard_saved_delivery_quote_v1 before insert or update on public.online_order_requests for each row execute function private.guard_saved_delivery_quote_v1();
