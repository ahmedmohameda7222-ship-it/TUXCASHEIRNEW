-- Public restaurant hours: scope-aware fallback, restaurant OPEN gate for both fulfillment types, safe opt-in schedule.
-- Legacy service kinds with truly no configuration remain unrestricted; explicit inactive rows establish a closed schedule.
create or replace function private.catalog_public_service_kind_open_v1(
  p_settings jsonb,
  p_service_kind text,
  p_now timestamptz
)
returns boolean
language plpgsql
stable
set search_path = pg_catalog, private
as $$
declare
  v_weekly jsonb;
  v_special jsonb;
  v_local timestamp without time zone;
  v_service_date date;
  v_day_of_week integer;
  v_second_of_day numeric;
  v_previous_day integer;
  v_current_special jsonb;
  v_previous_special jsonb;
  v_hours jsonb;
  v_opens numeric;
  v_closes numeric;
  v_has_weekly boolean;
  v_has_special boolean;
begin
  if jsonb_typeof(p_settings) <> 'object'
     or p_now is null
     or p_service_kind not in ('OPEN', 'DELIVERY', 'ONLINE') then
    return false;
  end if;

  v_weekly := coalesce(p_settings -> 'weeklyHours', '[]'::jsonb);
  v_special := coalesce(p_settings -> 'specialHours', '[]'::jsonb);
  if jsonb_typeof(v_weekly) <> 'array' or jsonb_typeof(v_special) <> 'array' then
    return false;
  end if;

  select exists (
    select 1
    from jsonb_array_elements(v_weekly) hours
    where jsonb_typeof(hours) = 'object'
      and hours ->> 'serviceKind' = p_service_kind
  ) into v_has_weekly;

  select exists (
    select 1
    from jsonb_array_elements(v_special) hours
    where jsonb_typeof(hours) = 'object'
      and hours ->> 'serviceKind' = p_service_kind
  ) into v_has_special;

  if not v_has_weekly and not v_has_special then
    return true;
  end if;

  v_local := p_now at time zone 'Africa/Cairo';
  v_service_date := v_local::date;
  v_day_of_week := extract(dow from v_local)::integer;
  v_second_of_day := extract(hour from v_local)::numeric * 3600
    + extract(minute from v_local)::numeric * 60
    + extract(second from v_local);

  select candidate.hours
    into v_current_special
  from jsonb_array_elements(v_special) with ordinality candidate(hours, ordinality)
  where jsonb_typeof(candidate.hours) = 'object'
    and candidate.hours ->> 'serviceKind' = p_service_kind
    and candidate.hours ->> 'serviceDate' = to_char(v_service_date, 'YYYY-MM-DD')
  order by candidate.ordinality
  limit 1;

  if found then
    if jsonb_typeof(v_current_special -> 'closed') <> 'boolean'
       or (v_current_special ->> 'closed')::boolean
       or jsonb_typeof(v_current_special -> 'opensLocal') <> 'string'
       or jsonb_typeof(v_current_special -> 'closesLocal') <> 'string' then
      return false;
    end if;

    v_opens := private.catalog_public_local_second_v1(v_current_special ->> 'opensLocal');
    v_closes := private.catalog_public_local_second_v1(v_current_special ->> 'closesLocal');
    if v_opens is null or v_closes is null or v_opens = v_closes then
      return false;
    end if;

    if v_opens < v_closes then
      return v_second_of_day >= v_opens and v_second_of_day < v_closes;
    end if;
    return v_second_of_day >= v_opens;
  end if;

  select candidate.hours
    into v_previous_special
  from jsonb_array_elements(v_special) with ordinality candidate(hours, ordinality)
  where jsonb_typeof(candidate.hours) = 'object'
    and candidate.hours ->> 'serviceKind' = p_service_kind
    and candidate.hours ->> 'serviceDate' = to_char(v_service_date - 1, 'YYYY-MM-DD')
  order by candidate.ordinality
  limit 1;

  if found then
    if jsonb_typeof(v_previous_special -> 'closed') = 'boolean'
       and (v_previous_special ->> 'closed')::boolean is false
       and jsonb_typeof(v_previous_special -> 'opensLocal') = 'string'
       and jsonb_typeof(v_previous_special -> 'closesLocal') = 'string' then
      v_opens := private.catalog_public_local_second_v1(v_previous_special ->> 'opensLocal');
      v_closes := private.catalog_public_local_second_v1(v_previous_special ->> 'closesLocal');
      if v_opens is null or v_closes is null or v_opens = v_closes then
        return false;
      end if;
      if v_closes < v_opens and v_second_of_day < v_closes then
        return true;
      end if;
    end if;
  else
    v_previous_day := (v_day_of_week + 6) % 7;
    for v_hours in
      select candidate.hours
      from jsonb_array_elements(v_weekly) with ordinality candidate(hours, ordinality)
      where jsonb_typeof(candidate.hours) = 'object'
        and candidate.hours ->> 'serviceKind' = p_service_kind
        and candidate.hours ->> 'active' = 'true'
        and candidate.hours ->> 'dayOfWeek' ~ '^[0-6]$'
        and (candidate.hours ->> 'dayOfWeek')::integer = v_previous_day
      order by candidate.ordinality
    loop
      if jsonb_typeof(v_hours -> 'opensLocal') <> 'string'
         or jsonb_typeof(v_hours -> 'closesLocal') <> 'string' then
        return false;
      end if;
      v_opens := private.catalog_public_local_second_v1(v_hours ->> 'opensLocal');
      v_closes := private.catalog_public_local_second_v1(v_hours ->> 'closesLocal');
      if v_opens is null or v_closes is null or v_opens = v_closes then
        return false;
      end if;
      if v_closes < v_opens and v_second_of_day < v_closes then
        return true;
      end if;
    end loop;
  end if;

  for v_hours in
    select candidate.hours
    from jsonb_array_elements(v_weekly) with ordinality candidate(hours, ordinality)
    where jsonb_typeof(candidate.hours) = 'object'
      and candidate.hours ->> 'serviceKind' = p_service_kind
      and candidate.hours ->> 'active' = 'true'
      and candidate.hours ->> 'dayOfWeek' ~ '^[0-6]$'
      and (candidate.hours ->> 'dayOfWeek')::integer = v_day_of_week
    order by candidate.ordinality
  loop
    if jsonb_typeof(v_hours -> 'opensLocal') <> 'string'
       or jsonb_typeof(v_hours -> 'closesLocal') <> 'string' then
      return false;
    end if;
    v_opens := private.catalog_public_local_second_v1(v_hours ->> 'opensLocal');
    v_closes := private.catalog_public_local_second_v1(v_hours ->> 'closesLocal');
    if v_opens is null or v_closes is null or v_opens = v_closes then
      return false;
    end if;
    if v_opens < v_closes then
      if v_second_of_day >= v_opens and v_second_of_day < v_closes then
        return true;
      end if;
    elsif v_second_of_day >= v_opens then
      return true;
    end if;
  end loop;

  return false;
end;
$$;

create or replace function private.catalog_public_online_ordering_open_v1(
  p_settings jsonb,
  p_now timestamptz
)
returns boolean
language sql
stable
set search_path = pg_catalog, private
as $$
  select private.catalog_public_service_kind_open_v1(p_settings, 'ONLINE', p_now);
$$;

create or replace function public.read_catalog_public_ordering_v2(p_shop_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_bundle jsonb;
  v_snapshot jsonb;
  v_settings jsonb;
  v_identity jsonb;
  v_values jsonb;
  v_order_types jsonb;
  v_payment_methods jsonb;
  v_minimum_order_minor numeric;
  v_service_charge_bps numeric;
  v_tax_bps numeric;
  v_allow_discount_stacking boolean;
  v_require_customer_phone boolean;
  v_has_pickup boolean;
  v_has_delivery boolean;
  v_has_cash boolean;
  v_has_instapay boolean;
  v_fulfillment_preferences jsonb := '[]'::jsonb;
  v_payment_preferences jsonb := '[]'::jsonb;
  v_now timestamptz := now();
begin
  if p_shop_id is null then
    return null;
  end if;

  select configuration.bundle_json
    into v_bundle
  from public.operations_configuration_snapshots configuration
  where configuration.shop_id = p_shop_id
  order by configuration.version desc
  limit 1;

  if v_bundle is null or jsonb_typeof(v_bundle) <> 'object' then
    return null;
  end if;

  v_snapshot := v_bundle -> 'snapshot';
  if jsonb_typeof(v_snapshot) <> 'object'
     or v_snapshot ->> 'shopId' is distinct from p_shop_id::text then
    return null;
  end if;

  v_settings := v_snapshot -> 'settings';
  if jsonb_typeof(v_settings) <> 'object' then
    return null;
  end if;

  v_identity := v_settings -> 'shopIdentity';
  v_values := v_settings -> 'values';
  v_order_types := v_snapshot -> 'orderTypes';
  v_payment_methods := v_snapshot -> 'paymentMethods';

  if jsonb_typeof(v_identity) <> 'object'
     or v_identity ->> 'shopId' is distinct from p_shop_id::text
     or jsonb_typeof(v_values) <> 'object'
     or jsonb_typeof(v_order_types) <> 'array'
     or jsonb_typeof(v_payment_methods) <> 'array'
     or jsonb_typeof(v_identity -> 'displayName') <> 'string'
     or jsonb_typeof(v_identity -> 'temporaryClosed') <> 'boolean'
     or jsonb_typeof(v_identity -> 'onlineOrdersPaused') <> 'boolean'
     or jsonb_typeof(v_identity -> 'lifecycleState') <> 'string' then
    return null;
  end if;

  if v_values ? 'checkout.minimumOrderMinor' then
    if jsonb_typeof(v_values -> 'checkout.minimumOrderMinor') <> 'number' then
      return null;
    end if;
    v_minimum_order_minor := (v_values ->> 'checkout.minimumOrderMinor')::numeric;
    if v_minimum_order_minor <> trunc(v_minimum_order_minor)
       or v_minimum_order_minor < 0
       or v_minimum_order_minor > 9007199254740991 then
      return null;
    end if;
  else
    v_minimum_order_minor := 0;
  end if;

  if v_values ? 'checkout.serviceChargeBps' then
    if jsonb_typeof(v_values -> 'checkout.serviceChargeBps') <> 'number' then
      return null;
    end if;
    v_service_charge_bps := (v_values ->> 'checkout.serviceChargeBps')::numeric;
    if v_service_charge_bps <> trunc(v_service_charge_bps)
       or v_service_charge_bps < 0
       or v_service_charge_bps > 10000 then
      return null;
    end if;
  else
    v_service_charge_bps := 0;
  end if;

  if v_values ? 'checkout.taxBps' then
    if jsonb_typeof(v_values -> 'checkout.taxBps') <> 'number' then
      return null;
    end if;
    v_tax_bps := (v_values ->> 'checkout.taxBps')::numeric;
    if v_tax_bps <> trunc(v_tax_bps)
       or v_tax_bps < 0
       or v_tax_bps > 10000 then
      return null;
    end if;
  else
    v_tax_bps := 0;
  end if;

  if v_values ? 'checkout.allowDiscountStacking' then
    if jsonb_typeof(v_values -> 'checkout.allowDiscountStacking') <> 'boolean' then
      return null;
    end if;
    v_allow_discount_stacking := (v_values ->> 'checkout.allowDiscountStacking')::boolean;
  else
    v_allow_discount_stacking := false;
  end if;

  if v_values ? 'checkout.requireCustomerPhone' then
    if jsonb_typeof(v_values -> 'checkout.requireCustomerPhone') <> 'boolean' then
      return null;
    end if;
    v_require_customer_phone := (v_values ->> 'checkout.requireCustomerPhone')::boolean;
  else
    v_require_customer_phone := false;
  end if;

  select exists (
    select 1
    from jsonb_array_elements(v_order_types) order_type
    where jsonb_typeof(order_type) = 'object'
      and order_type ->> 'active' = 'true'
      and order_type ->> 'behavior' = 'TAKE_AWAY'
  ) into v_has_pickup;

  select exists (
    select 1
    from jsonb_array_elements(v_order_types) order_type
    where jsonb_typeof(order_type) = 'object'
      and order_type ->> 'active' = 'true'
      and order_type ->> 'behavior' = 'DELIVERY'
  ) into v_has_delivery;

  if v_has_pickup
     and private.catalog_public_service_kind_open_v1(v_settings, 'OPEN', v_now) then
    v_fulfillment_preferences := v_fulfillment_preferences || jsonb_build_array('PICKUP');
  end if;
  if v_has_delivery
     and private.catalog_public_service_kind_open_v1(v_settings, 'OPEN', v_now)
     and private.catalog_public_service_kind_open_v1(v_settings, 'DELIVERY', v_now) then
    v_fulfillment_preferences := v_fulfillment_preferences || jsonb_build_array('DELIVERY');
  end if;

  select exists (
    select 1
    from jsonb_array_elements(v_payment_methods) payment_method
    where jsonb_typeof(payment_method) = 'object'
      and payment_method ->> 'active' = 'true'
      and coalesce(payment_method ->> 'channel', 'BOTH') in ('ONLINE', 'BOTH')
      and payment_method ->> 'logicType' = 'CASH'
  ) into v_has_cash;

  select exists (
    select 1
    from jsonb_array_elements(v_payment_methods) payment_method
    where jsonb_typeof(payment_method) = 'object'
      and payment_method ->> 'active' = 'true'
      and coalesce(payment_method ->> 'channel', 'BOTH') in ('ONLINE', 'BOTH')
      and payment_method ->> 'logicType' = 'DIGITAL'
      and (
        upper(btrim(payment_method ->> 'integrationReference')) = 'INSTAPAY'
        or (
          payment_method ->> 'integrationReference' is null
          and upper(regexp_replace(coalesce(payment_method ->> 'displayName', ''), '\s+', '', 'g')) = 'INSTAPAY'
        )
      )
  ) into v_has_instapay;

  if v_has_cash then
    v_payment_preferences := v_payment_preferences || jsonb_build_array('CASH');
  end if;
  if v_has_instapay then
    v_payment_preferences := v_payment_preferences || jsonb_build_array('INSTAPAY');
  end if;
  if v_has_cash and v_has_instapay then
    v_payment_preferences := v_payment_preferences || jsonb_build_array('MIXED');
  end if;

  return jsonb_build_object(
    'shop', jsonb_build_object(
      'displayName', v_identity ->> 'displayName',
      'address', case
        when jsonb_typeof(v_identity -> 'address') = 'string' then v_identity ->> 'address'
        else null
      end,
      'phone', case
        when jsonb_typeof(v_identity -> 'phone') = 'string' then v_identity ->> 'phone'
        else null
      end,
      'latitude', case
        when jsonb_typeof(v_identity -> 'latitude') = 'number' then v_identity -> 'latitude'
        else 'null'::jsonb
      end,
      'longitude', case
        when jsonb_typeof(v_identity -> 'longitude') = 'number' then v_identity -> 'longitude'
        else 'null'::jsonb
      end
    ),
    'ordering', jsonb_build_object(
      'available',
        (v_identity ->> 'lifecycleState') = 'ACTIVE'
        and (v_identity ->> 'temporaryClosed')::boolean is false
        and (v_identity ->> 'onlineOrdersPaused')::boolean is false
        and private.catalog_public_online_ordering_open_v1(v_settings, v_now)
        and private.catalog_public_service_kind_open_v1(v_settings, 'OPEN', v_now),
      'temporaryClosed', (v_identity ->> 'temporaryClosed')::boolean,
      'onlineOrdersPaused', (v_identity ->> 'onlineOrdersPaused')::boolean,
      'minimumOrderMinor', v_minimum_order_minor,
      'serviceChargeBps', v_service_charge_bps,
      'taxBps', v_tax_bps,
      'allowDiscountStacking', v_allow_discount_stacking,
      'requireCustomerPhone', v_require_customer_phone,
      'fulfillmentPreferences', v_fulfillment_preferences,
      'paymentPreferences', v_payment_preferences
    )
  );
end;
$$;

revoke all on function private.catalog_public_service_kind_open_v1(jsonb, text, timestamptz) from public;
revoke all on function private.catalog_public_online_ordering_open_v1(jsonb, timestamptz) from public;
revoke all on function public.read_catalog_public_ordering_v2(uuid) from public;

do $$
begin
  if to_regrole('anon') is not null then
    revoke all on function private.catalog_public_service_kind_open_v1(jsonb, text, timestamptz) from anon;
    grant execute on function public.read_catalog_public_ordering_v2(uuid) to anon;
  end if;
  if to_regrole('authenticated') is not null then
    revoke all on function private.catalog_public_service_kind_open_v1(jsonb, text, timestamptz) from authenticated;
    grant execute on function public.read_catalog_public_ordering_v2(uuid) to authenticated;
  end if;
end $$;


-- Separate opt-in RPC keeps deployed legacy V2 parser contracts unchanged.
-- Both projections read the same latest Operations snapshot in one stable SQL
-- statement. Whitelist ONLY public date/time fields; never return internal row
-- UUIDs, exception notes, staff identity, unpublished drafts, or the bundle.
create or replace function public.read_catalog_public_ordering_hours_v2(p_shop_id uuid)
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, public as $$
declare
  v_projection jsonb;
  v_snapshot jsonb;
  v_settings jsonb;
  v_weekly jsonb;
  v_special jsonb;
  v_timezone text;
begin
  v_projection := public.read_catalog_public_ordering_v2(p_shop_id);
  if v_projection is null then return null; end if;
  select bundle_json -> 'snapshot' into v_snapshot
  from public.operations_configuration_snapshots where shop_id=p_shop_id
  order by version desc limit 1;
  if v_snapshot ->> 'shopId' is distinct from p_shop_id::text then return null; end if;
  v_settings := v_snapshot -> 'settings';
  v_timezone := v_settings #>> '{shopIdentity,timezone}';
  v_weekly := coalesce(v_settings->'weeklyHours','[]'::jsonb);
  v_special := coalesce(v_settings->'specialHours','[]'::jsonb);
  if v_timezone is distinct from 'Africa/Cairo' or jsonb_typeof(v_weekly) is distinct from 'array'
     or jsonb_typeof(v_special) is distinct from 'array' then return null;end if;
  select coalesce(jsonb_agg(jsonb_build_object('serviceKind',h->'serviceKind','dayOfWeek',h->'dayOfWeek',
    'opensLocal',h->'opensLocal','closesLocal',h->'closesLocal','active',h->'active') order by ord),'[]'::jsonb)
    into v_weekly from jsonb_array_elements(v_weekly) with ordinality r(h,ord);
  select coalesce(jsonb_agg(jsonb_build_object('serviceKind',h->'serviceKind','serviceDate',h->'serviceDate',
    'closed',h->'closed','opensLocal',h->'opensLocal','closesLocal',h->'closesLocal') order by ord),'[]'::jsonb)
    into v_special from jsonb_array_elements(v_special) with ordinality r(h,ord);
  return jsonb_set(v_projection,'{shop}',(v_projection->'shop')||jsonb_build_object(
    'timezone',v_timezone,'weeklyHours',v_weekly,'specialHours',v_special));
end $$;
revoke all on function public.read_catalog_public_ordering_hours_v2(uuid) from public,anon,authenticated,service_role;
grant execute on function public.read_catalog_public_ordering_hours_v2(uuid) to anon,authenticated;

-- Publish explicit owner-confirmed address and coordinates together; no data backfill or production settings mutation.
-- Restaurant identity/hours are saved and published atomically, on top of the
-- last published bundle. Never rebuild a bundle from unrelated current drafts.
create or replace function public.save_admin_restaurant_control_v1(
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
    if p_command->'confirmLocation' = 'true'::jsonb then
      if not exists(select 1 from public.resolve_admin_authorization_v1(p_employee_id,p_shop_id,'delivery.manage') r where r.authorized and r.employee_role='OWNER') then
        return jsonb_build_object('ok',false,'code','restaurant_location_owner_required');
      end if;
      if jsonb_typeof(p_command->'latitude') is distinct from 'number' or jsonb_typeof(p_command->'longitude') is distinct from 'number' or
        (p_command->>'latitude')::numeric not between -85 and 85 or (p_command->>'longitude')::numeric not between -180 and 180 or
        nullif(btrim(p_command->>'address'),'') is null or p_command->>'name' is distinct from v_expected->>'name' or
        p_command->>'contactPhone' is distinct from v_expected->>'contactPhone' then
        return jsonb_build_object('ok',false,'code','invalid_restaurant_location');
      end if;
    elsif p_command->'latitude' is distinct from v_expected->'latitude' or
       p_command->'longitude' is distinct from v_expected->'longitude' then
      return jsonb_build_object('ok',false,'code','restaurant_location_change_not_supported');
    end if;
    v_result:=public.update_admin_shop_identity_v1(p_employee_id,p_shop_id,p_command->>'name',
      p_command->>'address',p_command->>'contactPhone',(p_command->>'latitude')::numeric,
      (p_command->>'longitude')::numeric,v_settings_version,v_expected->>'name',
      v_expected->>'address',v_expected->>'contactPhone',(v_expected->>'latitude')::numeric,
      (v_expected->>'longitude')::numeric);
    if not coalesce((v_result->>'ok')::boolean,false) then return v_result; end if;
    if p_command->'confirmLocation' = 'true'::jsonb then
      select jsonb_build_object('address',s.address_text,'latitude',s.latitude,'longitude',s.longitude) into v_identity from public.shops s where s.id=p_shop_id;
    else
      select jsonb_build_object('displayName',s.name,'address',s.address_text,'phone',s.contact_phone)
        into v_identity from public.shops s where s.id=p_shop_id;
    end if;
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
