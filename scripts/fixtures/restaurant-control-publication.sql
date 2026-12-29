-- Requires the isolated staff backfill fixture (synthetic owner/shop), after complete migrations.
do $$
declare
  b uuid:='b1000000-0000-4000-8000-000000000001'; s uuid:='b1000000-0000-4000-8000-000000000002';
  a uuid:='b1000000-0000-4000-8000-000000000003'; e uuid:='b1000000-0000-4000-8000-000000000004';
  v bigint; op integer; r jsonb; old jsonb; next jsonb; row_id uuid; staged_id uuid; public_projection jsonb; hours jsonb;
begin
  select coalesce(max(settings_version),0) into v from public.shop_settings_versions where shop_id=s;
  r:=public.publish_shop_settings_v1(a,s,v);
  if not coalesce((r->>'ok')::boolean,false) then raise exception 'Fixture baseline publish failed: %',r; end if;
  select settings_version into v from public.shop_settings_versions where shop_id=s order by settings_version desc limit 1;
  select version,bundle_json into op,old from public.operations_configuration_snapshots where shop_id=s order by version desc limit 1;
  -- Leave a deliberately unrelated identity coordinate draft and payment/receipt
  -- draft sentinel in the canonical tables by staging a checkout override.
  insert into public.shop_setting_overrides(business_id,shop_id,setting_key,value_json,version,updated_by_employee_id)
  values(b,s,'checkout.minimumOrderMinor','12345'::jsonb,1,a)
  on conflict (shop_id,setting_key) do update set value_json=excluded.value_json;
  r:=public.save_admin_restaurant_control_v1(a,s,jsonb_build_object('type','shop.identity.update','shopId',s,
    'expectedSettingsVersion',v,'name','TUX Maadi fixture','address','Maadi','contactPhone','01012345678',
    'latitude',null,'longitude',null,'expectedIdentity',jsonb_build_object('name','Synthetic backfill shop',
    'address',null,'contactPhone',null,'latitude',null,'longitude',null)));
  if not coalesce((r->>'ok')::boolean,false) then raise exception 'Live identity failed: %',r;end if;
  select bundle_json into next from public.operations_configuration_snapshots where shop_id=s order by version desc limit 1;
  if next#>>'{snapshot,settings,shopIdentity,displayName}' is distinct from 'TUX Maadi fixture'
    or next#>>'{snapshot,settings,shopIdentity,phone}' is distinct from '01012345678'
    or next#>'{snapshot,settings,values}' is distinct from old#>'{snapshot,settings,values}'
    or next#>'{snapshot,paymentMethods}' is distinct from old#>'{snapshot,paymentMethods}'
    or next#>'{snapshot,products}' is distinct from old#>'{snapshot,products}' then
    raise exception 'Identity publication mismatch: name %, phone %, values old %, new %, payment match %, products match %',next#>>'{snapshot,settings,shopIdentity,displayName}',next#>>'{snapshot,settings,shopIdentity,phone}',old#>'{snapshot,settings,values}',next#>'{snapshot,settings,values}',next#>'{snapshot,paymentMethods}' is not distinct from old#>'{snapshot,paymentMethods}',next#>'{snapshot,products}' is not distinct from old#>'{snapshot,products}'; end if;
  v:=v+1;
  -- Deliberately leave a second weekday as an unpublished draft. Targeted save must not publish it.
  insert into public.shop_weekly_hours(business_id,shop_id,service_kind,day_of_week,timezone,opens_local,closes_local,active)
    values(b,s,'ONLINE',2,'Africa/Cairo','09:00','10:00',true) returning id into staged_id;
  r:=public.save_admin_restaurant_control_v1(a,s,jsonb_build_object('type','shop.weekly-hours.upsert','shopId',s,
    'expectedSettingsVersion',v,'hoursId',null,'expectedRow',null,'serviceKind','OPEN','dayOfWeek',1,
    'opensLocal','12:00','closesLocal','01:00','active',true));
  if not coalesce((r->>'ok')::boolean,false) then raise exception 'Live weekly hours failed: %',r;end if;
  row_id:=(r->>'hoursId')::uuid;
  select bundle_json into next from public.operations_configuration_snapshots where shop_id=s order by version desc limit 1;
  if not exists(select 1 from jsonb_array_elements(next#>'{snapshot,settings,weeklyHours}') x where x->>'id'=row_id::text and x->>'opensLocal'='12:00:00') then
    raise exception 'Weekly hours were not published'; end if;
  if exists(select 1 from jsonb_array_elements(next#>'{snapshot,settings,weeklyHours}') x where x->>'id'=staged_id::text) then
    raise exception 'Unrelated weekly draft leaked into publication';end if;
  public_projection:=public.read_catalog_public_ordering_hours_v2(s);
  if public_projection#>>'{shop,timezone}' is distinct from 'Africa/Cairo'
     or not exists(select 1 from jsonb_array_elements(public_projection#>'{shop,weeklyHours}') x where x=jsonb_build_object('serviceKind','OPEN','dayOfWeek',1,'opensLocal','12:00:00','closesLocal','01:00:00','active',true))
     or exists(select 1 from jsonb_array_elements(public_projection#>'{shop,weeklyHours}') x where x->>'serviceKind'='ONLINE' and x->>'dayOfWeek'='2')
     or (public.read_catalog_public_ordering_v2(s)->'shop') ? 'weeklyHours'
     or public_projection::text like '%'||staged_id::text||'%' then
    raise exception 'Public hours missing or unpublished draft leaked: %',public_projection;end if;
  if not has_function_privilege('anon','public.read_catalog_public_ordering_hours_v2(uuid)','EXECUTE')
     or not has_function_privilege('authenticated','public.read_catalog_public_ordering_hours_v2(uuid)','EXECUTE') then
    raise exception 'Public hours RPC required grants missing';end if;
  r:=public.read_admin_restaurant_control_v1(a,s);
  if not exists(select 1 from jsonb_array_elements(r->'weeklyHours') x where x->>'id'=staged_id::text)
    or exists(select 1 from jsonb_array_elements(r#>'{publishedRestaurant,weeklyHours}') x where x->>'id'=staged_id::text)
    or not exists(select 1 from jsonb_array_elements(r#>'{publishedRestaurant,weeklyHours}') x where x->>'id'=row_id::text)
    or r#>>'{publishedRestaurant,name}' is distinct from 'TUX Maadi fixture'
    or r?'paymentMethods' then raise exception 'Narrow live publication projection invalid: %',r;end if;
  v:=v+1;
  r:=public.save_admin_restaurant_control_v1(a,s,jsonb_build_object('type','shop.special-hours.upsert','shopId',s,
    'expectedSettingsVersion',v,'hoursId',null,'expectedRow',null,'serviceKind','OPEN','serviceDate','2027-01-02',
    'closed',true,'opensLocal',null,'closesLocal',null,'note','Holiday','active',true));
  if not coalesce((r->>'ok')::boolean,false) then raise exception 'Live special hours failed: %',r;end if;
  row_id:=(r->>'hoursId')::uuid;
  select bundle_json into next from public.operations_configuration_snapshots where shop_id=s order by version desc limit 1;
  if not exists(select 1 from jsonb_array_elements(next#>'{snapshot,settings,specialHours}') x where x->>'id'=row_id::text and (x->>'closed')::boolean) then
    raise exception 'Special hours were not published'; end if;
  public_projection:=public.read_catalog_public_ordering_hours_v2(s);
  if not exists(select 1 from jsonb_array_elements(public_projection#>'{shop,specialHours}') x where x=jsonb_build_object('serviceKind','OPEN','serviceDate','2027-01-02','closed',true,'opensLocal',null,'closesLocal',null))
     or public_projection::text like '%Holiday%' or public_projection::text like '%'||row_id::text||'%' then
    raise exception 'Public holiday missing or private exception metadata leaked: %',public_projection;end if;
  r:=public.save_admin_restaurant_control_v1(a,s,jsonb_build_object('type','shop.special-hours.upsert','shopId',s,'expectedSettingsVersion',v));
  if r->>'code' is distinct from 'stale_settings_version' then raise exception 'Stale publication not fenced';end if;
  begin
    perform public.save_admin_restaurant_control_v1(e,s,jsonb_build_object('type','shop.identity.update','shopId',s,'expectedSettingsVersion',v+1));
    raise exception 'Unauthorized staff restaurant command succeeded';
  exception when others then
    if sqlerrm not like 'TUX_ADMIN_SETTINGS%' then raise;end if;
  end;
  -- Explicit geographic confirmation preserves unrelated publication fields and rejects unauthorized actors.
  select bundle_json into old from public.operations_configuration_snapshots where shop_id=s order by version desc limit 1;
  r:=public.save_admin_restaurant_control_v1(a,s,jsonb_build_object('type','shop.identity.update','shopId',s,
    'confirmLocation',true,'expectedSettingsVersion',v+1,'name','TUX Maadi fixture','address','Confirmed synthetic address',
    'contactPhone','01012345678','latitude',30.1,'longitude',31.2,'expectedIdentity',jsonb_build_object('name','TUX Maadi fixture','address','Maadi','contactPhone','01012345678','latitude',null,'longitude',null)));
  if not coalesce((r->>'ok')::boolean,false) then raise exception 'Location confirmation failed: %',r;end if;
  select bundle_json into next from public.operations_configuration_snapshots where shop_id=s order by version desc limit 1;
  if next#>>'{snapshot,settings,shopIdentity,address}' is distinct from 'Confirmed synthetic address'
    or (next#>>'{snapshot,settings,shopIdentity,latitude}')::numeric is distinct from 30.1::numeric
    or (next#>>'{snapshot,settings,shopIdentity,longitude}')::numeric is distinct from 31.2::numeric
    or next#>'{snapshot,settings,weeklyHours}' is distinct from old#>'{snapshot,settings,weeklyHours}'
    or next#>'{snapshot,settings,specialHours}' is distinct from old#>'{snapshot,settings,specialHours}'
    or not exists(select 1 from public.shops where id=s and latitude=30.1 and longitude=31.2) then
    raise exception 'Location confirmation broke publication';end if;
  public_projection:=public.read_catalog_public_ordering_hours_v2(s);
  if public_projection#>>'{shop,address}' is distinct from 'Confirmed synthetic address'
    or (public_projection#>>'{shop,latitude}')::numeric is distinct from 30.1::numeric
    or (public_projection#>>'{shop,longitude}')::numeric is distinct from 31.2::numeric then
    raise exception 'Public confirmed physical location mismatch: %',public_projection;end if;
  -- Explicit closed day and holiday precedence, overnight Cairo boundaries.
  hours:=jsonb_build_object('weeklyHours',jsonb_build_array(jsonb_build_object('serviceKind','OPEN','dayOfWeek',1,'opensLocal','15:00:00','closesLocal','03:00:00','active',true)), 'specialHours','[]'::jsonb);
  if not private.catalog_public_service_kind_open_v1(hours,'OPEN','2026-01-05 13:00:00+00'::timestamptz)
     or not private.catalog_public_service_kind_open_v1(hours,'OPEN','2026-01-06 00:59:59+00'::timestamptz)
     or private.catalog_public_service_kind_open_v1(hours,'OPEN','2026-01-06 01:00:00+00'::timestamptz)
     or private.catalog_public_service_kind_open_v1(hours,'OPEN','2026-01-06 13:00:00+00'::timestamptz) then
    raise exception 'Overnight Cairo schedule boundary mismatch';end if;
  hours:=jsonb_set(hours,'{weeklyHours,0,active}','false'::jsonb);
  if private.catalog_public_service_kind_open_v1(hours,'OPEN','2026-01-05 14:00:00+00'::timestamptz) then raise exception 'Last inactive window unexpectedly open';end if;
  hours:=jsonb_set(hours,'{weeklyHours,0,active}','true'::jsonb);
  hours:=jsonb_set(hours,'{specialHours}',jsonb_build_array(jsonb_build_object('serviceKind','OPEN','serviceDate','2026-01-06','closed',true,'opensLocal',null,'closesLocal',null)));
  if private.catalog_public_service_kind_open_v1(hours,'OPEN','2026-01-06 00:59:59+00'::timestamptz) then raise exception 'Holiday fails to override overnight carry';end if;
  if not private.catalog_public_service_kind_open_v1(jsonb_build_object('weeklyHours','[]'::jsonb,'specialHours','[]'::jsonb),'OPEN','2026-01-06 13:00:00+00'::timestamptz) then raise exception 'Legacy no-row compatibility regressed';end if;
  r:=public.read_admin_public_delivery_release_v1(a,s);
  if r is distinct from jsonb_build_object('enabled',false,'version',0) then raise exception 'Delivery release defaults not closed: %',r;end if;
  begin
    perform public.read_admin_public_delivery_release_v1(e,s);
    raise exception 'Unauthorized staff release read succeeded';
  exception when others then
    if sqlerrm not like 'TUX_ADMIN_DELIVERY_PERMISSION_REQUIRED%' then raise;end if;
  end;
  if has_function_privilege('authenticated','public.read_admin_public_delivery_release_v1(uuid,uuid)','EXECUTE') or has_function_privilege('anon','public.read_admin_public_delivery_release_v1(uuid,uuid)','EXECUTE') then
    raise exception 'Admin release read must be server-only';end if;
  if has_function_privilege('authenticated','public.save_admin_restaurant_control_v1(uuid,uuid,jsonb)','EXECUTE') then
    raise exception 'Restaurant RPC must be server-only';
  end if;
end $$;
