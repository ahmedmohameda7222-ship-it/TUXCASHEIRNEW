begin;

-- Keep the existing immutable catalog release and draft history, but expose a
-- single scoped, revision-fenced transaction for the streamlined owner UI.
create table private.admin_catalog_direct_publish_receipts (
  shop_id uuid not null references public.shops(id),
  employee_id uuid not null references public.business_employees(id),
  command_id uuid not null,
  request_json jsonb not null,
  result_json jsonb not null,
  created_at timestamptz not null default now(),
  primary key (shop_id, employee_id, command_id)
);
alter table private.admin_catalog_direct_publish_receipts enable row level security;
revoke all on private.admin_catalog_direct_publish_receipts from public, anon, authenticated;

-- The existing validator accepted only the old shop/file path. The current
-- authenticated upload owner writes business/shop/product/file. Accept that
-- exact scoped shape, keeping the legacy shop-scoped form for older work.
create or replace function private.validate_admin_catalog_changed_image_keys_v1(p_shop_id uuid,p_bundle jsonb)
returns void language plpgsql security definer set search_path=pg_catalog,public,storage,private as $$
declare v_product record;
begin
  if p_shop_id is null or jsonb_typeof(p_bundle) is distinct from 'object'
    or jsonb_typeof(p_bundle #> '{snapshot,products}') is distinct from 'array' then
    raise exception 'TUX_ADMIN_CATALOG_BUNDLE_INVALID';
  end if;
  for v_product in
    select candidate.id,candidate."imageKey" from jsonb_to_recordset(p_bundle #> '{snapshot,products}') as candidate(id uuid,"imageKey" text)
    left join public.products current_product on current_product.id=candidate.id and current_product.shop_id=p_shop_id
    where candidate."imageKey" is not null and candidate."imageKey"<>'' and
      (current_product.id is null or current_product.image_key is distinct from candidate."imageKey")
  loop
    if not (
      (split_part(v_product."imageKey",'/',1)=p_shop_id::text and v_product."imageKey" ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.[a-z0-9]{2,8}$')
      or (
        v_product."imageKey" ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(png|jpg|webp|avif)$'
        and split_part(v_product."imageKey",'/',2)=p_shop_id::text
        and split_part(v_product."imageKey",'/',3)=v_product.id::text
        and exists(select 1 from public.business_shops bs where bs.shop_id=p_shop_id and bs.business_id::text=split_part(v_product."imageKey",'/',1))
      )
    ) then raise exception 'TUX_ADMIN_CATALOG_IMAGE_KEY_FORBIDDEN'; end if;
    if not exists(select 1 from storage.objects o where o.bucket_id='catalog-product-images' and o.name=v_product."imageKey") then
      raise exception 'TUX_ADMIN_CATALOG_IMAGE_OBJECT_MISSING';
    end if;
  end loop;
end;
$$;
revoke all on function private.validate_admin_catalog_changed_image_keys_v1(uuid,jsonb) from public,anon,authenticated;

-- An authorized new-product photo can be uploaded before the single Publish
-- action without writing a product, draft, or catalog release.
create table private.admin_catalog_new_image_reservations (
  product_id uuid primary key,
  shop_id uuid not null references public.shops(id),
  employee_id uuid not null references public.business_employees(id),
  expires_at timestamptz not null
);
alter table private.admin_catalog_new_image_reservations enable row level security;
revoke all on private.admin_catalog_new_image_reservations from public, anon, authenticated;

create or replace function public.reserve_admin_catalog_new_image_v1(p_employee_id uuid,p_shop_id uuid,p_product_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
  perform private.assert_admin_catalog_permission_v1(p_employee_id,p_shop_id,'catalog.edit');
  perform private.assert_admin_catalog_permission_v1(p_employee_id,p_shop_id,'catalog.pricing');
  perform private.assert_admin_catalog_permission_v1(p_employee_id,p_shop_id,'catalog.publish');
  perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop_id::text,0));
  if p_product_id is null or exists(select 1 from public.products where id=p_product_id) then
    return jsonb_build_object('ok',false,'code','image_product_exists');
  end if;
  delete from private.admin_catalog_new_image_reservations
    where shop_id=p_shop_id and employee_id=p_employee_id and expires_at<=now();
  if not exists(select 1 from private.admin_catalog_new_image_reservations
      where product_id=p_product_id and shop_id=p_shop_id and employee_id=p_employee_id)
    and (select count(*) from private.admin_catalog_new_image_reservations
         where shop_id=p_shop_id and employee_id=p_employee_id)>=32 then
    return jsonb_build_object('ok',false,'code','image_reservation_limit');
  end if;
  insert into private.admin_catalog_new_image_reservations(product_id,shop_id,employee_id,expires_at)
    values(p_product_id,p_shop_id,p_employee_id,now()+interval '24 hours')
    on conflict(product_id) do update set expires_at=excluded.expires_at
    where admin_catalog_new_image_reservations.shop_id=excluded.shop_id
      and admin_catalog_new_image_reservations.employee_id=excluded.employee_id;
  if not found then return jsonb_build_object('ok',false,'code','image_scope_invalid'); end if;
  return jsonb_build_object('ok',true);
end;
$$;
revoke all on function public.reserve_admin_catalog_new_image_v1(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.reserve_admin_catalog_new_image_v1(uuid,uuid,uuid) to service_role;

create or replace function public.publish_admin_catalog_change_v1(
  p_employee_id uuid, p_shop_id uuid, p_expected_version bigint,
  p_command_id uuid, p_patch jsonb
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, private
as $$
declare
  v_business uuid;
  v_receipt private.admin_catalog_direct_publish_receipts%rowtype;
  v_request jsonb;
  v_result jsonb;
  v_created jsonb;
  v_saved jsonb;
  v_preview jsonb;
  v_bundle jsonb;
  v_snapshot jsonb;
  v_entity jsonb;
  v_previous jsonb;
  v_rows jsonb;
  v_advanced jsonb;
  v_replacement jsonb;
  v_kind text;
  v_collection text;
  v_target_key text;
  v_payload_key text;
  v_id text;
  v_category_id text;
  v_image_key text;
  v_draft_id uuid;
  v_create boolean;
begin
  if p_command_id is null or p_expected_version is null or p_expected_version < 0
     or jsonb_typeof(p_patch) is distinct from 'object' then
    return jsonb_build_object('ok',false,'code','invalid_catalog_change');
  end if;
  v_business := private.assert_admin_catalog_permission_v1(p_employee_id,p_shop_id,'catalog.edit');
  perform private.assert_admin_catalog_permission_v1(p_employee_id,p_shop_id,'catalog.publish');
  perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:' || p_shop_id::text,0));
  v_request := jsonb_build_object('version',p_expected_version,'patch',p_patch);
  select * into v_receipt from private.admin_catalog_direct_publish_receipts
   where shop_id=p_shop_id and employee_id=p_employee_id and command_id=p_command_id;
  if found then
    if v_receipt.request_json is distinct from v_request then
      return jsonb_build_object('ok',false,'code','command_id_conflict');
    end if;
    return v_receipt.result_json || jsonb_build_object('idempotentReplay',true);
  end if;

  -- A failed result must roll back even the internal draft, not leave saved
  -- partial work. Exception block is a Postgres subtransaction.
  begin
    v_created := public.create_catalog_draft_v1(p_employee_id,p_shop_id,p_expected_version,'Direct catalog change');
    if v_created->>'ok' is distinct from 'true' then
      return v_created;
    end if;
    v_draft_id := (v_created->>'draftId')::uuid;
    v_bundle := v_created->'bundleJson';
    v_snapshot := v_bundle->'snapshot';
    v_kind := p_patch->>'kind';
    v_result := jsonb_build_object('ok',false,'code','invalid_catalog_change');

    if v_kind in ('product','category','modifier') then
      v_collection := case v_kind when 'product' then 'products' when 'category' then 'categories' else 'modifiers' end;
      v_entity := case when v_kind='product' then p_patch->'product' else p_patch->'definition' end;
      v_id := v_entity->>'id';
      v_create := (p_patch->>'create')::boolean;
      if v_entity->>'shopId' is distinct from p_shop_id::text or v_id is null or v_create is null then
        raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
      end if;
      v_rows := v_snapshot->v_collection;
      select value into v_previous from jsonb_array_elements(v_rows) where value->>'id'=v_id;
      if v_create = (v_previous is not null) then
        v_result := jsonb_build_object('ok',false,'code','catalog_identity_changed');
        raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
      end if;
      if v_kind='product' then
        -- Existing ownership checks in validation prevent identity collisions.
        -- Changed image keys must belong to this exact business/shop/product.
        v_image_key := v_entity->>'imageKey';
        if v_image_key is not null and v_image_key is distinct from v_previous->>'imageKey'
           and (v_image_key not like (v_business::text||'/'||p_shop_id::text||'/'||v_id||'/%')
             or split_part(v_image_key,'/',4) !~ '^[0-9a-fA-F-]{36}\.(png|jpg|webp|avif)$'
             or cardinality(string_to_array(v_image_key,'/'))<>4) then
          raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
        end if;
        if v_create and v_image_key is not null and not exists(
          select 1 from private.admin_catalog_new_image_reservations
            where product_id=v_id::uuid and shop_id=p_shop_id and employee_id=p_employee_id and expires_at>now()
        ) then
          v_result:=jsonb_build_object('ok',false,'code','image_reservation_required');
          raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
        end if;
      elsif v_kind='modifier' then
        -- Do not overwrite an existing standalone product link from the simple editor.
        if v_previous is not null and v_previous ? 'standaloneProductId' then
          v_entity := v_entity || jsonb_build_object('standaloneProductId',v_previous->'standaloneProductId');
        end if;
      end if;
      v_entity := coalesce(v_previous,'{}'::jsonb) || v_entity;
      select coalesce(jsonb_agg(value order by ordinal),'[]'::jsonb) into v_replacement
        from jsonb_array_elements(v_rows) with ordinality as x(value,ordinal) where value->>'id'<>v_id;
      v_snapshot := jsonb_set(v_snapshot,array[v_collection],v_replacement || jsonb_build_array(v_entity));

      if v_kind='product' then
        v_advanced := p_patch->'advanced';
        if v_advanced is not null then
          -- Replace only this product's three relationship collections.
          for v_collection,v_target_key,v_payload_key in
            select * from (values ('productModifierLinks','productId','modifierLinks'),
                                  ('comboBeverageOptions','comboProductId','comboBeverageOptions'),
                                  ('recipeLines','productId','recipeLines')) as x(a,b,c)
          loop
            if jsonb_typeof(v_advanced->v_payload_key) is distinct from 'array' or exists(
              select 1 from jsonb_array_elements(v_advanced->v_payload_key) r
                where r->>'shopId' is distinct from p_shop_id::text or r->>v_target_key is distinct from v_id
            ) then raise exception using errcode='P0001',message='TUX_DIRECT_REJECT'; end if;
            select coalesce(jsonb_agg(value order by ordinal),'[]'::jsonb) into v_replacement
              from jsonb_array_elements(v_snapshot->v_collection) with ordinality as x(value,ordinal)
              where value->>v_target_key<>v_id;
            v_snapshot := jsonb_set(v_snapshot,array[v_collection],v_replacement || (v_advanced->v_payload_key));
          end loop;
        elsif (v_entity->>'isCombo')::boolean is false then
          select coalesce(jsonb_agg(value order by ordinal),'[]'::jsonb) into v_replacement
            from jsonb_array_elements(v_snapshot->'comboBeverageOptions') with ordinality as x(value,ordinal)
            where value->>'comboProductId'<>v_id;
          v_snapshot := jsonb_set(v_snapshot,'{comboBeverageOptions}',v_replacement);
        end if;
      end if;
    elsif v_kind='reorder' then
      v_collection:=p_patch->>'collection';
      v_category_id:=p_patch->>'categoryId';
      if v_collection is null or v_collection not in ('products','categories','modifiers')
         or (v_collection='products') is distinct from (v_category_id is not null)
         or jsonb_typeof(p_patch->'orderedIds') is distinct from 'array' then
        raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
      end if;
      v_rows:=v_snapshot->v_collection;
      if (select count(*) from jsonb_array_elements(v_rows) r where v_collection<>'products' or r->>'categoryId'=v_category_id)
         <> jsonb_array_length(p_patch->'orderedIds') or
         (select count(distinct value) from jsonb_array_elements_text(p_patch->'orderedIds')) <> jsonb_array_length(p_patch->'orderedIds') or
         exists(select 1 from jsonb_array_elements_text(p_patch->'orderedIds') o
         where not exists(select 1 from jsonb_array_elements(v_rows) r
           where r->>'id'=o and (v_collection<>'products' or r->>'categoryId'=v_category_id))) then
        raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
      end if;
      select coalesce(jsonb_agg(case when o.ordinal is not null
        then r.value || jsonb_build_object('sortOrder',(o.ordinal-1)*10) else r.value end order by r.ordinal),'[]'::jsonb)
        into v_replacement
        from jsonb_array_elements(v_rows) with ordinality as r(value,ordinal)
        left join jsonb_array_elements_text(p_patch->'orderedIds') with ordinality o(value,ordinal)
        on r.value->>'id'=o.value;
      v_snapshot:=jsonb_set(v_snapshot,array[v_collection],v_replacement);
    else
      raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
    end if;

    v_bundle:=jsonb_set(v_bundle,'{snapshot}',v_snapshot);
    v_saved:=public.apply_catalog_draft_change_v1(p_employee_id,v_draft_id,1,
      jsonb_build_object('kind','bundle.replace','bundleJson',v_bundle));
    if v_saved->>'ok' is distinct from 'true' then
      v_result:=v_saved; raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
    end if;
    v_preview:=public.preview_admin_catalog_price_publish_v1(p_employee_id,v_draft_id,
      (v_saved->>'draftRevision')::bigint,p_expected_version);
    if v_preview->>'ok' is distinct from 'true' then
      v_result:=v_preview; raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
    end if;
    v_result:=public.publish_catalog_draft_v1(p_employee_id,v_draft_id,
      (v_saved->>'draftRevision')::bigint,p_expected_version);
    if v_result->>'ok' is distinct from 'true' then
      raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
    end if;
    if v_kind='product' and v_create then
      delete from private.admin_catalog_new_image_reservations
        where product_id=v_id::uuid and shop_id=p_shop_id and employee_id=p_employee_id;
    end if;
    insert into private.admin_catalog_direct_publish_receipts(shop_id,employee_id,command_id,request_json,result_json)
      values(p_shop_id,p_employee_id,p_command_id,v_request,v_result);
    return v_result;
  exception when sqlstate 'P0001' then
    if sqlerrm='TUX_DIRECT_REJECT' then return v_result; end if;
    raise;
  end;
end;
$$;
revoke all on function public.publish_admin_catalog_change_v1(uuid,uuid,bigint,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.publish_admin_catalog_change_v1(uuid,uuid,bigint,uuid,jsonb) to service_role;
commit;
