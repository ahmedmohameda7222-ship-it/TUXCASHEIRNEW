-- Additive, POS-only custom zones. Existing mapped and fixed manual zones retain their prices.
alter table public.delivery_zones add column custom_fee_allowed boolean not null default false;
alter table public.delivery_zones add constraint delivery_zone_custom_fee_ck check(not custom_fee_allowed or (boundary_json is null and fee_minor>0));

create or replace function private.delivery_zone_snapshot_v2(p_shop uuid) returns jsonb language sql stable security definer
set search_path=pg_catalog,public,private as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'shopId',shop_id,'name',name,'feeMinor',fee_minor,'active',active,'sortOrder',sort_order,'boundary',boundary_json,'priority',priority,'customFeeAllowed',custom_fee_allowed)
 order by sort_order,id),'[]'::jsonb) from public.delivery_zones where shop_id=p_shop and deleted_at is null;
$$;

create function public.manage_admin_delivery_zone_v4(p_employee_id uuid,p_shop_id uuid,p_zone_id uuid,p_expected_version bigint,
 p_name text,p_fee_minor bigint,p_active boolean,p_delete boolean,p_boundary jsonb,p_custom_fee_allowed boolean) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_role text; v_authorized boolean; v_zone public.delivery_zones%rowtype; v_id uuid;v_version bigint;v_snapshot bigint;
begin
 select a.authorized,a.employee_role into v_authorized,v_role from public.resolve_admin_authorization_v1(p_employee_id,p_shop_id,'delivery.manage') a;
 if not coalesce(v_authorized,false) then raise exception 'TUX_ADMIN_DELIVERY_PERMISSION_REQUIRED';end if;
 if v_role is distinct from 'OWNER' then return jsonb_build_object('ok',false,'code','delivery_zone_owner_required');end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop_id::text,0));
 if not exists(select 1 from public.operations_configuration_snapshots where shop_id=p_shop_id) then return jsonb_build_object('ok',false,'code','delivery_configuration_not_ready');end if;
 if not p_delete and (nullif(btrim(p_name),'') is null or length(btrim(p_name))>160 or p_fee_minor is null or p_fee_minor not between 0 and 9007199254740991 or p_active is null or (p_boundary is not null and not private.valid_delivery_polygon_v1(p_boundary)) or p_custom_fee_allowed is null or (p_custom_fee_allowed and (p_boundary is not null or p_fee_minor<=0))) then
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
  insert into public.delivery_zones(id,shop_id,name,fee_minor,active,sort_order,boundary_json,priority,minimum_order_minor,fallback_shop_id,fallback_enabled,admin_version,custom_fee_allowed)
  values(gen_random_uuid(),p_shop_id,btrim(p_name),p_fee_minor,p_active,coalesce((select max(sort_order)+1 from public.delivery_zones where shop_id=p_shop_id),0),p_boundary,0,0,null,false,1,p_custom_fee_allowed)
  returning id,admin_version into v_id,v_version;
 else
  update public.delivery_zones set name=btrim(p_name),fee_minor=p_fee_minor,active=p_active,boundary_json=p_boundary,custom_fee_allowed=p_custom_fee_allowed,priority=0,minimum_order_minor=0,fallback_shop_id=null,fallback_enabled=false,admin_version=admin_version+1,updated_at=now()
  where id=p_zone_id returning id,admin_version into v_id,v_version;
 end if;
 v_snapshot:=private.publish_delivery_zone_snapshot_v2(p_shop_id);
 return jsonb_build_object('ok',true,'zoneId',v_id,'version',v_version,'configurationVersion',v_snapshot);
end $$;
revoke all on function public.manage_admin_delivery_zone_v4(uuid,uuid,uuid,bigint,text,bigint,boolean,boolean,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.manage_admin_delivery_zone_v4(uuid,uuid,uuid,bigint,text,bigint,boolean,boolean,jsonb,boolean) to service_role;


-- Preserve an existing exception flag for old Admin clients; mapped conversion requires explicit v4.
create or replace function public.manage_admin_delivery_zone_v3(p_employee_id uuid,p_shop_id uuid,p_zone_id uuid,p_expected_version bigint,p_name text,p_fee_minor bigint,p_active boolean,p_delete boolean,p_boundary jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare custom boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop_id::text,0));
 select custom_fee_allowed into custom from public.delivery_zones where id=p_zone_id and shop_id=p_shop_id;
 return public.manage_admin_delivery_zone_v4(p_employee_id,p_shop_id,p_zone_id,p_expected_version,p_name,p_fee_minor,p_active,p_delete,p_boundary,coalesce(custom,false));
end $$;

-- Preserve historical captured versions. Newly published bundles include the geometry.
do $$ declare v_shop uuid;v_bundle jsonb;
begin
 for v_shop in select distinct shop_id from public.operations_configuration_snapshots order by shop_id loop
  perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||v_shop::text,0));
  select bundle_json into v_bundle from public.operations_configuration_snapshots where shop_id=v_shop order by version desc limit 1;
  if coalesce(v_bundle#>'{snapshot,deliveryZones}','[]'::jsonb) is distinct from private.delivery_zone_snapshot_v2(v_shop) then
    perform private.publish_delivery_zone_snapshot_v2(v_shop);
  end if;
 end loop;
end $$;

-- Require a known, outside-area point for custom fees and retain exact price
-- matching for every regular zone. Legacy manual orders without coordinates
-- remain valid under their immutable configuration version.
create or replace function private.assert_pos_delivery_fee_v2(p_shop uuid,p_envelope jsonb) returns void language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare v_order jsonb:=p_envelope#>'{payload,order}';d jsonb;v_zone jsonb;zones jsonb;v_version integer;loc jsonb;matched jsonb;custom boolean;fee numeric;px numeric;py numeric;
begin
 if v_order->>'source' is distinct from 'POS' or v_order#>>'{fulfillment,behavior}' is distinct from 'DELIVERY' then return;end if;
 d:=v_order#>'{fulfillment,delivery}';v_version:=(p_envelope#>>'{payload,configurationVersion}')::integer;
 select s.bundle_json#>'{snapshot,deliveryZones}' into zones from public.operations_configuration_snapshots s where s.shop_id=p_shop and s.version=v_version;
 select value into v_zone from jsonb_array_elements(zones) z(value) where value->>'id'=d->>'zoneId';
 if not found or v_zone->>'active' is distinct from 'true' or v_zone->>'name' is distinct from d->>'zoneLabel' or (v_zone->>'feeMinor')::numeric is distinct from (d->>'configuredFeeMinor')::numeric then raise exception 'TUX_POS_DELIVERY_ZONE_FEE_MISMATCH';end if;
 custom:=coalesce((v_zone->>'customFeeAllowed')::boolean,false);fee:=(d->>'finalFeeMinor')::numeric;loc:=d->'location';
 if loc is not null and loc<>'null'::jsonb then
  if jsonb_typeof(loc) is distinct from 'object' or jsonb_typeof(loc->'latitude') is distinct from 'number' or jsonb_typeof(loc->'longitude') is distinct from 'number' then raise exception 'TUX_POS_DELIVERY_LOCATION_INVALID';end if;
  py:=(loc->>'latitude')::numeric;px:=(loc->>'longitude')::numeric;
  if py not between -85 and 85 or px not between -180 and 180 then raise exception 'TUX_POS_DELIVERY_LOCATION_INVALID';end if;
  select z.value into matched from jsonb_array_elements(zones) z(value)
   where z.value->>'active'='true' and coalesce((z.value->>'customFeeAllowed')::boolean,false)=false
   and case when private.valid_delivery_polygon_v1(z.value->'boundary') then point(px,py) <@ (select polygon('('||string_agg('('||(p.v->>'longitude')||','||(p.v->>'latitude')||')',',' order by p.ord)||')') from jsonb_array_elements(z.value#>'{boundary,points}') with ordinality p(v,ord)) else false end
   order by coalesce((z.value->>'priority')::integer,0) desc,(z.value->>'sortOrder')::integer,z.value->>'id' limit 1;
  if matched is null and not custom or matched is not null and matched->>'id' is distinct from d->>'zoneId' then raise exception 'TUX_POS_DELIVERY_OUTSIDE_ZONE';end if;
 elsif custom then raise exception 'TUX_POS_CUSTOM_LOCATION_REQUIRED';
 end if;
 if custom then
  if v_zone->'boundary' is distinct from 'null'::jsonb or fee is null or fee<=0 or fee> (v_zone->>'feeMinor')::numeric or trunc(fee)<>fee then raise exception 'TUX_POS_DELIVERY_ZONE_FEE_MISMATCH';end if;
 elsif fee is distinct from (v_zone->>'feeMinor')::numeric then raise exception 'TUX_POS_DELIVERY_ZONE_FEE_MISMATCH';end if;
end $$;
