begin;
-- Explicit catalog removal uses the existing version-fenced publishing transaction.
-- Tombstones are never hard-deleted; previous releases remain immutable.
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
  v_delete_entity text;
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
    elsif v_kind='delete' then
      v_delete_entity:=p_patch->>'entity';
      v_id:=p_patch->>'id';
      v_collection:=case v_delete_entity when 'product' then 'products' when 'category' then 'categories' when 'modifier' then 'modifiers' end;
      if v_collection is null or v_id is null or v_id !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
        raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
      end if;
      v_rows:=v_snapshot->v_collection;
      select value into v_previous from jsonb_array_elements(v_rows) where value->>'id'=v_id;
      if v_previous is null or (v_previous->>'active')::boolean is distinct from true then
        v_result:=jsonb_build_object('ok',false,'code','catalog_identity_changed');
        raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
      end if;
      -- A live dependent must be moved/edited by its owner first.
      if v_delete_entity='category' and exists(
        select 1 from jsonb_array_elements(v_snapshot->'products') p
        where p->>'categoryId'=v_id and (p->>'active')::boolean
      ) then
        v_result:=jsonb_build_object('ok',false,'code','catalog_category_has_products');
        raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
      end if;
      if v_delete_entity='product' and (
        exists(select 1 from jsonb_array_elements(v_snapshot->'comboBeverageOptions') x
          join jsonb_array_elements(v_snapshot->'products') p on p->>'id'=x->>'comboProductId'
          where x->>'beverageProductId'=v_id and (p->>'active')::boolean)
        or exists(select 1 from jsonb_array_elements(v_snapshot->'modifiers') m
          where m->>'standaloneProductId'=v_id and (m->>'active')::boolean)
      ) then
        v_result:=jsonb_build_object('ok',false,'code','catalog_product_in_use');
        raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
      end if;
      if v_delete_entity='modifier' and exists(
        select 1 from jsonb_array_elements(v_snapshot->'productModifierLinks') x
        join jsonb_array_elements(v_snapshot->'products') p on p->>'id'=x->>'productId'
        where x->>'modifierId'=v_id and (p->>'active')::boolean
      ) then
        v_result:=jsonb_build_object('ok',false,'code','catalog_extra_in_use');
        raise exception using errcode='P0001',message='TUX_DIRECT_REJECT';
      end if;
      -- Soft-retire the current entity only: keep primary keys, item relations,
      -- historical catalog versions and every finance/ledger/order fact intact.
      select coalesce(jsonb_agg(case when value->>'id'=v_id then
        value || jsonb_build_object('active',false) else value end order by ordinal),'[]'::jsonb)
        into v_replacement from jsonb_array_elements(v_rows) with ordinality as x(value,ordinal);
      v_snapshot:=jsonb_set(v_snapshot,array[v_collection],v_replacement);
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
-- Public tiles and their relationship arrays expose only the current living graph.
-- Historical tombstones stay in the database and immutable releases, not public payloads.
create or replace function public.read_catalog_public_v1(p_shop_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  with live_categories as (
    select c.* from public.menu_categories c where c.shop_id=p_shop_id and c.active
  ), live_products as (
    select p.* from public.products p join live_categories c on c.id=p.category_id
    where p.shop_id=p_shop_id and p.active
  ), live_modifiers as (
    select m.* from public.modifiers m
    where m.shop_id=p_shop_id and m.active and
      (m.standalone_product_id is null or exists(select 1 from live_products p where p.id=m.standalone_product_id))
  )
  select case
    when s.id is null then null
    else jsonb_build_object(
      'shop', jsonb_build_object('id', s.id, 'active', s.active),
      'categories', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', c.id,
            'shop_id', c.shop_id,
            'slug', c.slug,
            'name', c.name,
            'description', c.description,
            'active', c.active,
            'sort_order', c.sort_order
          ) order by c.sort_order, c.id
        )
        from live_categories c
      ), '[]'::jsonb),
      'products', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', p.id,
            'shop_id', p.shop_id,
            'category_id', p.category_id,
            'slug', p.slug,
            'name', p.name,
            'description', p.description,
            'price_minor', p.price_minor,
            'image_key', p.image_key,
            'family', p.family,
            'best_seller', p.best_seller,
            'active', p.active,
            'sold_out', p.sold_out,
            'is_combo', p.is_combo,
            'sort_order', p.sort_order
          ) order by p.category_id, p.sort_order, p.id
        )
        from live_products p
      ), '[]'::jsonb),
      'modifiers', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', m.id,
            'shop_id', m.shop_id,
            'name', m.name,
            'price_minor', m.price_minor,
            'standalone_product_id', m.standalone_product_id,
            'active', m.active,
            'sort_order', m.sort_order
          ) order by m.sort_order, m.id
        )
        from live_modifiers m
      ), '[]'::jsonb),
      'productModifierLinks', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'shop_id', pm.shop_id,
            'product_id', pm.product_id,
            'modifier_id', pm.modifier_id,
            'max_quantity', pm.max_quantity,
            'sort_order', pm.sort_order
          ) order by pm.product_id, pm.sort_order, pm.modifier_id
        )
        from public.product_modifiers pm
        join live_products p on p.id=pm.product_id
        join live_modifiers m on m.id=pm.modifier_id
        where pm.shop_id = p_shop_id
      ), '[]'::jsonb),
      'comboBeverageOptions', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'shop_id', cbo.shop_id,
            'combo_product_id', cbo.combo_product_id,
            'beverage_product_id', cbo.beverage_product_id,
            'sort_order', cbo.sort_order
          ) order by cbo.combo_product_id, cbo.sort_order, cbo.beverage_product_id
        )
        from public.combo_beverage_options cbo
        join live_products cp on cp.id=cbo.combo_product_id
        join live_products bp on bp.id=cbo.beverage_product_id
        where cbo.shop_id = p_shop_id
      ), '[]'::jsonb)
    )
  end
  from (
    select sh.id, sh.active
    from public.shops sh
    where sh.id = p_shop_id and sh.active = true
  ) s
  right join (select 1) anchor on true;
$$;

commit;
