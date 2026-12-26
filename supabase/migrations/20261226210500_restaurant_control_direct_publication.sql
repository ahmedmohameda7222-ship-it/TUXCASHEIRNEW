-- Restaurant identity/hours are saved and published atomically, on top of the
-- last published bundle. Never rebuild a bundle from unrelated current drafts.
create function public.save_admin_restaurant_control_v1(
  p_employee_id uuid,p_shop_id uuid,p_command jsonb)
returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare
  v_business uuid; v_settings_version bigint; v_operations_version integer;
  v_bundle jsonb; v_settings jsonb; v_identity jsonb; v_result jsonb; v_row jsonb; v_rows jsonb;
  v_expected jsonb; v_kind text; v_key text; v_rowid uuid; v_now timestamptz:=now();
begin
  v_business:=private.assert_admin_settings_permission_v1(p_employee_id,p_shop_id,'settings.manage');
  perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop_id::text,0));
  if v_business is null or p_command->>'shopId' is distinct from p_shop_id::text then
    return jsonb_build_object('ok',false,'code','permission_forbidden');
  end if;
  select coalesce(max(settings_version),0) into v_settings_version
  from public.shop_settings_versions where shop_id=p_shop_id;
  if (p_command->>'expectedSettingsVersion')::bigint is distinct from v_settings_version then
    return jsonb_build_object('ok',false,'code','stale_settings_version','currentVersion',v_settings_version);
  end if;
  select version,bundle_json into v_operations_version,v_bundle
  from public.operations_configuration_snapshots where shop_id=p_shop_id order by version desc limit 1;
  v_settings:=v_bundle#>'{snapshot,settings}';
  if jsonb_typeof(v_settings) is distinct from 'object' or jsonb_typeof(v_settings->'shopIdentity') is distinct from 'object'
    or jsonb_typeof(v_settings->'weeklyHours') is distinct from 'array' or jsonb_typeof(v_settings->'specialHours') is distinct from 'array'
    or v_operations_version is null then
    return jsonb_build_object('ok',false,'code','restaurant_publication_unavailable');
  end if;
  v_kind:=p_command->>'type';
  if v_kind='shop.identity.update' then
    v_expected:=p_command->'expectedIdentity';
    -- Location coordinates are not part of this approved restaurant UI. Preserve them.
    if p_command->'latitude' is distinct from v_expected->'latitude' or
       p_command->'longitude' is distinct from v_expected->'longitude' then
      return jsonb_build_object('ok',false,'code','restaurant_location_change_not_supported');
    end if;
    v_result:=public.update_admin_shop_identity_v1(p_employee_id,p_shop_id,p_command->>'name',
      p_command->>'address',p_command->>'contactPhone',(p_command->>'latitude')::numeric,
      (p_command->>'longitude')::numeric,v_settings_version,v_expected->>'name',
      v_expected->>'address',v_expected->>'contactPhone',(v_expected->>'latitude')::numeric,
      (v_expected->>'longitude')::numeric);
    if not coalesce((v_result->>'ok')::boolean,false) then return v_result; end if;
    select jsonb_build_object('displayName',s.name,'address',s.address_text,'phone',s.contact_phone)
      into v_identity from public.shops s where s.id=p_shop_id;
    v_settings:=jsonb_set(v_settings,'{shopIdentity}',(v_settings->'shopIdentity')||v_identity);
  elsif v_kind='shop.weekly-hours.upsert' then
    v_result:=public.upsert_admin_shop_weekly_hours_v1(p_employee_id,p_shop_id,(p_command->>'hoursId')::uuid,
      p_command->>'serviceKind',(p_command->>'dayOfWeek')::smallint,(p_command->>'opensLocal')::time,
      (p_command->>'closesLocal')::time,(p_command->>'active')::boolean,v_settings_version,
      nullif(p_command->'expectedRow','null'::jsonb));
    if not coalesce((v_result->>'ok')::boolean,false) then return v_result; end if;
    v_rowid:=(v_result->>'hoursId')::uuid;
    select jsonb_build_object('id',h.id,'serviceKind',h.service_kind,'dayOfWeek',h.day_of_week,
      'timezone',h.timezone,'opensLocal',h.opens_local,'closesLocal',h.closes_local,'active',h.active)
      into v_row from public.shop_weekly_hours h where h.id=v_rowid and h.shop_id=p_shop_id and h.business_id=v_business;
    if v_row is null then raise exception 'TUX_RESTAURANT_WEEKLY_ROW_MISSING'; end if;
    v_key:='weeklyHours';
  elsif v_kind='shop.special-hours.upsert' then
    v_result:=public.upsert_admin_shop_special_hours_v1(p_employee_id,p_shop_id,(p_command->>'hoursId')::uuid,
      (p_command->>'serviceDate')::date,p_command->>'serviceKind',(p_command->>'closed')::boolean,
      (p_command->>'opensLocal')::time,(p_command->>'closesLocal')::time,p_command->>'note',
      (p_command->>'active')::boolean,v_settings_version,nullif(p_command->'expectedRow','null'::jsonb));
    if not coalesce((v_result->>'ok')::boolean,false) then return v_result; end if;
    v_rowid:=(v_result->>'hoursId')::uuid;
    select jsonb_build_object('id',h.id,'serviceDate',h.service_date,'serviceKind',h.service_kind,
      'timezone',h.timezone,'closed',h.closed,'opensLocal',h.opens_local,'closesLocal',h.closes_local,'note',h.note)
      into v_row from public.shop_special_hours h where h.id=v_rowid and h.shop_id=p_shop_id and h.business_id=v_business;
    if v_row is null and not coalesce((v_result->>'deactivated')::boolean,false) then
      raise exception 'TUX_RESTAURANT_SPECIAL_ROW_MISSING';
    end if;
    v_key:='specialHours';
  else return jsonb_build_object('ok',false,'code','restaurant_command_not_supported');
  end if;
  if v_key is not null then
    -- Change a single saved row only. Other draft rows remain unpublished even
    -- when they share the same service/day.
    select coalesce(jsonb_agg(item order by ord),'[]'::jsonb) into v_rows
      from jsonb_array_elements(v_settings->v_key) with ordinality h(item,ord)
      where item->>'id' is distinct from v_rowid::text;
    if v_row is not null then v_rows:=v_rows||jsonb_build_array(v_row); end if;
    -- The public special-hours rule requires exactly one row per service date.
    if v_key='specialHours' and exists(
      select 1 from jsonb_array_elements(v_rows) x group by x->>'serviceDate',x->>'serviceKind' having count(*)>1
    ) then raise exception 'TUX_RESTAURANT_PUBLISHED_HOURS_CONFLICT'; end if;
    v_settings:=jsonb_set(v_settings,array[v_key],v_rows);
  end if;
  v_settings_version:=v_settings_version+1;
  v_operations_version:=v_operations_version+1;
  v_settings:=jsonb_set(v_settings,'{version}',to_jsonb(v_settings_version));
  v_bundle:=jsonb_set(v_bundle,'{snapshot,version}',to_jsonb(v_operations_version));
  v_bundle:=jsonb_set(v_bundle,'{snapshot,updatedAt}',to_jsonb(v_now));
  v_bundle:=jsonb_set(v_bundle,'{snapshot,settings}',v_settings);
  insert into public.operations_configuration_snapshots(shop_id,version,bundle_json,published_at,published_by_auth_user_id)
    values(p_shop_id,v_operations_version,v_bundle,v_now,null);
  insert into public.shop_settings_versions(business_id,shop_id,settings_version,operations_configuration_version,
    settings_json,bundle_json,published_by_employee_id,published_at,settings_publication_kind)
  values(v_business,p_shop_id,v_settings_version,v_operations_version,jsonb_build_object(
    'settings',v_settings,'orderTypes',coalesce(v_bundle#>'{snapshot,orderTypes}','[]'::jsonb),
    'paymentMethods',coalesce(v_bundle#>'{snapshot,paymentMethods}','[]'::jsonb),
    'deliveryZones',coalesce(v_bundle#>'{snapshot,deliveryZones}','[]'::jsonb),
    'reasonCodes',coalesce(v_bundle#>'{snapshot,reasonCodes}','[]'::jsonb)),v_bundle,p_employee_id,v_now,'SETTINGS_PUBLISH');
  return v_result||jsonb_build_object('settingsVersion',v_settings_version,'operationsConfigurationVersion',v_operations_version);
end $$;
revoke all on function public.save_admin_restaurant_control_v1(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.save_admin_restaurant_control_v1(uuid,uuid,jsonb) to service_role;

-- Narrow read: current editable values and exact last published values are
-- deliberately distinct. No checkout, payment, catalog or schedule overfetch.
create function public.read_admin_restaurant_control_v1(p_employee_id uuid,p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare v_business uuid;v_shop jsonb;v_weekly jsonb;v_special jsonb;v_live jsonb;v_version bigint;
begin
  v_business:=private.assert_admin_settings_permission_v1(p_employee_id,p_shop_id,'settings.manage');
  select jsonb_build_object('id',s.id,'name',s.name,'active',s.active,'lifecycleState',s.lifecycle_state,
    'address',s.address_text,'contactPhone',s.contact_phone,'latitude',s.latitude,'longitude',s.longitude,
    'timezone',s.timezone,'temporaryClosed',s.temporary_closed,'onlineOrdersPaused',s.online_orders_paused)
  into v_shop from public.shops s join public.business_shops bs on bs.shop_id=s.id
  where s.id=p_shop_id and bs.business_id=v_business;
  if v_shop is null then raise exception 'TUX_ADMIN_SETTINGS_SHOP_FORBIDDEN';end if;
  select coalesce(max(settings_version),0) into v_version from public.shop_settings_versions where shop_id=p_shop_id;
  select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'serviceKind',h.service_kind,'dayOfWeek',h.day_of_week,
    'timezone',h.timezone,'opensLocal',h.opens_local,'closesLocal',h.closes_local,'active',h.active)
    order by h.day_of_week,h.service_kind,h.opens_local,h.id),'[]'::jsonb) into v_weekly
    from public.shop_weekly_hours h where h.shop_id=p_shop_id and h.business_id=v_business;
  select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'serviceDate',h.service_date,'serviceKind',h.service_kind,
    'timezone',h.timezone,'closed',h.closed,'opensLocal',h.opens_local,'closesLocal',h.closes_local,'note',h.note)
    order by h.service_date,h.service_kind,h.id),'[]'::jsonb) into v_special
    from public.shop_special_hours h where h.shop_id=p_shop_id and h.business_id=v_business;
  select bundle_json#>'{snapshot,settings}' into v_live from public.operations_configuration_snapshots
    where shop_id=p_shop_id order by version desc limit 1;
  return jsonb_build_object('shop',v_shop,'settingsVersion',v_version,'weeklyHours',v_weekly,'specialHours',v_special,
    'publishedRestaurant',case when jsonb_typeof(v_live->'shopIdentity')='object' then jsonb_build_object(
      'name',v_live#>'{shopIdentity,displayName}','address',v_live#>'{shopIdentity,address}','contactPhone',v_live#>'{shopIdentity,phone}',
      'weeklyHours',coalesce(v_live->'weeklyHours','[]'::jsonb),'specialHours',coalesce(v_live->'specialHours','[]'::jsonb)) else null end);
end $$;
revoke all on function public.read_admin_restaurant_control_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.read_admin_restaurant_control_v1(uuid,uuid) to service_role;
