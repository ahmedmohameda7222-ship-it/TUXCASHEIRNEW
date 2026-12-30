-- Isolated regression: settings, core/catalog and immutable snapshots must agree.
begin;
do $$
declare b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); other_shop uuid:=gen_random_uuid();
 owner_id uuid:=gen_random_uuid(); mapped uuid:=gen_random_uuid(); custom uuid:=gen_random_uuid(); removed uuid:=gen_random_uuid();
 other_zone uuid:=gen_random_uuid(); pickup uuid:=gen_random_uuid(); delivery uuid:=gen_random_uuid();
 boundary jsonb:='{"kind":"POLYGON","points":[{"latitude":29,"longitude":31},{"latitude":29,"longitude":32},{"latitude":30,"longitude":32}]}';
 zones jsonb; prior jsonb; new_bundle jsonb; new_settings jsonb; settings_bundle jsonb; r jsonb; current_version bigint; op integer;
begin
 insert into public.businesses(id,name) values(b,'Settings zone regression QA');
 insert into public.shops(id,name,active) values(s,'Settings zone QA',true),(other_shop,'Isolation QA',true);
 insert into public.business_shops(business_id,shop_id) values(b,s),(b,other_shop);
 insert into public.business_employees(id,business_id,display_name,role,active) values(owner_id,b,'Owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,owner_id,s);
 insert into public.order_types(id,shop_id,name,behavior,active,sort_order) values(pickup,s,'Pickup','TAKE_AWAY',true,1),(delivery,s,'Delivery','DELIVERY',true,2);
 insert into public.delivery_zones(id,shop_id,name,fee_minor,active,sort_order,boundary_json,priority,minimum_order_minor,fallback_enabled,admin_version,custom_fee_allowed) values
 (mapped,s,'Mapped',2500,true,1,boundary,7,0,false,1,false),
 (custom,s,'Custom',6200,true,2,null,3,0,false,1,true),
 (removed,s,'Removed',999,false,3,null,0,0,false,1,false),
 (other_zone,other_shop,'Different shop',1234,true,1,boundary,5,0,false,1,false);
 update public.delivery_zones set deleted_at=now() where id=removed;
 zones:=private.delivery_zone_snapshot_v2(s);
 if jsonb_array_length(zones)<>2 or zones#>'{0,boundary}' is distinct from boundary or zones#>>'{0,priority}'<>'7' or zones#>>'{1,customFeeAllowed}'<>'true' then raise exception 'Fixture canonical baseline invalid';end if;
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json,published_at)
 values(s,1,jsonb_build_object('snapshot',jsonb_build_object('shopId',s,'version',1,'updatedAt',now(),'deliveryZones',zones,'orderTypes',jsonb_build_array(jsonb_build_object('id',pickup,'name','Pickup','behavior','TAKE_AWAY','active',true)) )),now());
 select bundle_json into prior from public.operations_configuration_snapshots where shop_id=s and version=1;
 -- Actual business/shop-scoped settings preview and core catalog preview.
 if private.build_effective_shop_settings_payload_v1(b,s,1)->'deliveryZones' is distinct from zones then raise exception 'SETTINGS_ZONE_PREVIEW_STRIPPED';end if;
 if private.build_admin_catalog_core_bundle_v1(s,2,now())#>'{snapshot,deliveryZones}' is distinct from zones then raise exception 'CATALOG_ZONE_PREVIEW_STRIPPED';end if;
 select coalesce(max(settings_version),0) into current_version from public.shop_settings_versions where shop_id=s;
 r:=public.publish_shop_settings_v1(owner_id,s,current_version);
 if r->>'ok' is distinct from 'true' then raise exception 'SETTINGS_PUBLISH_FAILED: %',r;end if;
 op:=(r->>'operationsConfigurationVersion')::integer;
 select bundle_json into new_bundle from public.operations_configuration_snapshots where shop_id=s and version=op;
 select settings_json,bundle_json into new_settings,settings_bundle from public.shop_settings_versions where shop_id=s and settings_version=current_version+1;
 if new_bundle#>'{snapshot,deliveryZones}' is distinct from zones or new_settings->'deliveryZones' is distinct from zones or settings_bundle#>'{snapshot,deliveryZones}' is distinct from zones then raise exception 'SETTINGS_ZONE_PUBLICATION_MISMATCH';end if;
 if not exists(select 1 from jsonb_array_elements(new_bundle#>'{snapshot,orderTypes}') x where x->>'id'=delivery::text and x->>'behavior'='DELIVERY' and x->>'active'='true')
 or not exists(select 1 from jsonb_array_elements(new_bundle#>'{snapshot,orderTypes}') x where x->>'id'=pickup::text and x->>'behavior'='TAKE_AWAY' and x->>'active'='true') then raise exception 'ORDER_TYPE_PUBLICATION_MISMATCH';end if;
 if (select bundle_json from public.operations_configuration_snapshots where shop_id=s and version=1) is distinct from prior then raise exception 'HISTORICAL_SNAPSHOT_REWRITTEN';end if;
 -- A dedicated zone edit after settings publication must remain canonical even with stale stored settings.
 update public.delivery_zones set fee_minor=3500,priority=9 where id=mapped;
 zones:=private.delivery_zone_snapshot_v2(s);
 if private.build_admin_catalog_bundle_v1(s,op+1,now())#>'{snapshot,deliveryZones}' is distinct from zones then raise exception 'STALE_SETTINGS_OVERRIDES_CANONICAL_CATALOG';end if;
 -- Direct narrow settings publication carries the prior revision across the save,
 -- but must persist the same current zones as the new Operations snapshot.
 r:=public.save_admin_restaurant_control_v1(owner_id,s,jsonb_build_object('type','shop.weekly-hours.upsert','shopId',s,'expectedSettingsVersion',current_version+1,'hoursId',null,'expectedRow',null,'serviceKind','OPEN','dayOfWeek',1,'opensLocal','12:00','closesLocal','01:00','active',true));
 if r->>'ok' is distinct from 'true' then raise exception 'NARROW_SETTINGS_PUBLISH_FAILED: %',r;end if;
 select settings_json,bundle_json into new_settings,settings_bundle from public.shop_settings_versions where shop_id=s and settings_version=current_version+2;
 if new_settings->'deliveryZones' is distinct from zones or settings_bundle#>'{snapshot,deliveryZones}' is distinct from zones then raise exception 'NARROW_SETTINGS_ZONE_PUBLICATION_MISMATCH';end if;
 if has_function_privilege('anon','private.canonical_settings_delivery_zone_snapshot_v1()','EXECUTE') or has_function_privilege('authenticated','private.canonical_settings_delivery_zone_snapshot_v1()','EXECUTE') or has_function_privilege('service_role','private.canonical_settings_delivery_zone_snapshot_v1()','EXECUTE') then raise exception 'NEW_TRIGGER_HELPER_EXPOSED';end if;
 if not exists(select 1 from public.delivery_zones where id=removed and deleted_at is not null) or not exists(select 1 from public.delivery_zones where id=other_zone and shop_id=other_shop and fee_minor=1234) then raise exception 'ZONE_HISTORY_OR_TENANT_MUTATED';end if;
 if has_function_privilege('anon','private.delivery_zone_snapshot_v2(uuid)','EXECUTE') or has_function_privilege('authenticated','private.delivery_zone_snapshot_v2(uuid)','EXECUTE') then raise exception 'ZONE_HELPER_EXPOSED';end if;
end $$;
rollback;
