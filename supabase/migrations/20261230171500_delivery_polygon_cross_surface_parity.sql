-- Edge-inclusive ray cast shared with packages/domain/src/posDeliveryLocation.ts.
-- Native PostgreSQL point <@ polygon uses a looser implicit tolerance, which
-- can disagree with both clients for coordinates just outside an edge.
-- Preserve the published polygon and fee authority; never expand a zone.
create function private.delivery_polygon_contains_v2(b jsonb, py double precision, px double precision)
returns boolean language plpgsql immutable
set search_path=pg_catalog,private as $$
declare xs double precision[]; ys double precision[]; n integer;
 i integer; j integer; cross_product double precision; inside boolean:=false;
begin
 if py is null or px is null or py not between -85 and 85 or px not between -180 and 180
  or not private.valid_delivery_polygon_v1(b) then return false;end if;
 select array_agg((v->>'longitude')::double precision order by ord),
        array_agg((v->>'latitude')::double precision order by ord)
 into xs,ys from jsonb_array_elements(b->'points') with ordinality p(v,ord);
 n:=array_length(xs,1);j:=n;
 for i in 1..n loop
  cross_product:=(xs[j]-xs[i])*(py-ys[i])-(ys[j]-ys[i])*(px-xs[i]);
  if abs(cross_product)<=1e-12
   and py between least(ys[i],ys[j]) and greatest(ys[i],ys[j])
   and px between least(xs[i],xs[j]) and greatest(xs[i],xs[j]) then return true;end if;
  if (ys[i]>py) is distinct from (ys[j]>py) then
   if px < ((xs[j]-xs[i])*(py-ys[i]))/(ys[j]-ys[i])+xs[i] then inside:=not inside;end if;
  end if;
  j:=i;
 end loop;
 return inside;
exception when others then return false;
end $$;
revoke all on function private.delivery_polygon_contains_v2(jsonb,double precision,double precision) from public,anon,authenticated,service_role;

create or replace function private.guard_saved_delivery_quote_v1() returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare a public.menu_customer_saved_addresses%rowtype;z public.delivery_zones%rowtype;winning_zone uuid;s jsonb;config_version bigint;
begin
 if tg_op='UPDATE' and private.menu_customer_exact_redaction_v1(old,new) then return new; end if;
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
 if not found or not z.active or z.boundary_json is null or not private.delivery_polygon_contains_v2(z.boundary_json,new.delivery_latitude,new.delivery_longitude) or z.admin_version is distinct from (s->>'zoneVersion')::bigint or z.fee_minor is distinct from new.delivery_fee_minor or z.name is distinct from new.delivery_zone_name then raise exception 'TUX_DELIVERY_QUOTE_CHANGED';end if;
 select candidate.id into winning_zone from public.delivery_zones candidate
  where candidate.shop_id=new.shop_id and candidate.deleted_at is null and candidate.active
    and not candidate.custom_fee_allowed
    and private.delivery_polygon_contains_v2(candidate.boundary_json,new.delivery_latitude,new.delivery_longitude)
  order by candidate.priority desc,candidate.sort_order,candidate.id limit 1;
 if winning_zone is distinct from new.delivery_zone_id then raise exception 'TUX_DELIVERY_QUOTE_CHANGED';end if;
 select max(version) into config_version from public.operations_configuration_snapshots where shop_id=new.shop_id;
 if config_version is distinct from (s->>'configurationVersion')::bigint then raise exception 'TUX_DELIVERY_QUOTE_CHANGED';end if;
 return new;
end $$;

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
   and private.delivery_polygon_contains_v2(z.value->'boundary',py,px)
   order by coalesce((z.value->>'priority')::integer,0) desc,(z.value->>'sortOrder')::integer,z.value->>'id' limit 1;
  if matched is null and not custom or matched is not null and matched->>'id' is distinct from d->>'zoneId' then raise exception 'TUX_POS_DELIVERY_OUTSIDE_ZONE';end if;
 elsif custom then raise exception 'TUX_POS_CUSTOM_LOCATION_REQUIRED';
 end if;
 if custom then
  if v_zone->'boundary' is distinct from 'null'::jsonb or fee is null or fee<=0 or fee> (v_zone->>'feeMinor')::numeric or trunc(fee)<>fee then raise exception 'TUX_POS_DELIVERY_ZONE_FEE_MISMATCH';end if;
 elsif fee is distinct from (v_zone->>'feeMinor')::numeric then raise exception 'TUX_POS_DELIVERY_ZONE_FEE_MISMATCH';end if;
end $$;
