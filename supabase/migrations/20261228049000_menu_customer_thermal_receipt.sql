-- Owner-only thermal receipt. Do not return an Operations snapshot or public
-- tracking capability. Customer-facing order number alone is never authorization.
create function public.read_tux_menu_customer_thermal_receipt_v1(p_order_number text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare
 v_owner uuid:=auth.uid();
 v_order public.orders%rowtype;
 v_snapshot jsonb;
 v_intent jsonb;
 v_payments jsonb;
 v_number bigint;
begin
 if v_owner is null or not private.menu_customer_has_verified_email_v1() or not exists(
   select 1 from public.menu_customer_profiles where user_id=v_owner
 ) then raise exception 'TUX_MENU_ACCOUNT_NOT_VERIFIED' using errcode='42501';end if;
 if p_order_number is null or p_order_number !~ '^ON-[1-9][0-9]{0,18}$'
 or substring(p_order_number from 4)::numeric>9223372036854775807 then return null;end if;
 v_number:=substring(p_order_number from 4)::bigint;
 -- The immutable authenticated subject is the sole ownership authority.
 -- Duplicate numbers across shops cannot select an arbitrary receipt.
 begin
 select o.* into strict v_order
 from public.online_order_requests r
 join private.tux_online_order_public_tracking t on t.request_id=r.id and t.shop_id=r.shop_id
 join public.orders o on o.id=r.accepted_order_id and o.shop_id=r.shop_id
 where r.customer_auth_user_id=v_owner and t.order_number=v_number
 and r.status='ACCEPTED' and o.source='ONLINE' and o.status in ('ACTIVE','DONE');
 exception when no_data_found or too_many_rows then return null;end;
 v_snapshot:=v_order.snapshot_json;
 if jsonb_typeof(v_snapshot) is distinct from 'object'
    or jsonb_typeof(v_snapshot->'items') is distinct from 'array'
    or v_snapshot->>'status' is distinct from v_order.status
    or (v_snapshot->>'onlineOrderNumber' is not null and v_snapshot->>'onlineOrderNumber'<>p_order_number)
 then return null;end if;
 if v_order.status='ACTIVE' then
   -- Undo retains immutable tender history. Never call it paid or unpaid until
   -- canonical settlement is reinstated. Historic non-deferred orders are
   -- also withheld until there is unambiguous canonical settlement.
   if jsonb_typeof(v_snapshot->'onlinePaymentIntent') is distinct from 'object'
      or v_snapshot ? 'onlinePaymentSettlement' or exists(select 1 from public.payments where order_id=v_order.id and shop_id=v_order.shop_id)
      or v_snapshot->'payments' is distinct from '[]'::jsonb then return null;end if;
   v_intent:=jsonb_build_object('paymentAllocations',v_snapshot#>'{onlinePaymentIntent,paymentAllocations}');
   v_payments:='[]'::jsonb;
 else
   if v_snapshot ? 'onlinePaymentIntent' and not(v_snapshot ? 'onlinePaymentSettlement') then return null;end if;
   -- Financially authoritative tender rows, not request estimates.
   select coalesce(jsonb_agg(jsonb_build_object('method',jsonb_build_object('label',payment_method_label_snapshot),
    'allocatedMinor',allocated_minor,'receivedMinor',received_minor,'changeMinor',change_minor) order by part_index),'[]'::jsonb)
   into v_payments from public.payments where order_id=v_order.id and shop_id=v_order.shop_id;
   if coalesce((select sum((p->>'allocatedMinor')::numeric) from jsonb_array_elements(v_payments) p),0)<>v_order.total_minor then return null;end if;
 end if;
 return jsonb_build_object('schemaVersion',1,'orderNumber',p_order_number,'status',v_order.status,
 'order',jsonb_build_object(
   'displayOrderLabel',p_order_number,'operatorName',v_order.operator_name_snapshot,'createdAt',v_order.created_at,
   'fulfillment',jsonb_build_object('behavior',v_order.order_type_behavior_snapshot,'orderTypeLabel',v_order.order_type_label_snapshot,
    'delivery',case when v_order.order_type_behavior_snapshot='DELIVERY' then jsonb_build_object(
      'customerName',v_order.customer_name_snapshot,'normalizedPhone',v_order.normalized_phone_snapshot,
      'address',v_order.address_snapshot,'zoneLabel',v_order.delivery_zone_label_snapshot) else null end),
   'onlineCustomer',case when jsonb_typeof(v_snapshot->'onlineCustomer')='object' then jsonb_build_object(
      'name',v_snapshot#>'{onlineCustomer,name}','normalizedPhone',v_snapshot#>'{onlineCustomer,normalizedPhone}') else null end,
   'receiptSnapshot',case when jsonb_typeof(v_snapshot->'receiptSnapshot')='object' then jsonb_build_object(
      'shopDisplayName',v_snapshot#>'{receiptSnapshot,shopDisplayName}','address',v_snapshot#>'{receiptSnapshot,address}',
      'contactPhone',v_snapshot#>'{receiptSnapshot,contactPhone}','footer',v_snapshot#>'{receiptSnapshot,footer}') else null end,
   'items', (select coalesce(jsonb_agg(jsonb_build_object(
     'productName',i->'productName','unitPriceMinor',i->'unitPriceMinor','quantity',i->'quantity','itemNote',i->'itemNote',
     'modifiers',(select coalesce(jsonb_agg(jsonb_build_object('label',m->'label','quantity',m->'quantity','unitPriceMinor',m->'unitPriceMinor') order by mi),'[]'::jsonb)
                 from jsonb_array_elements(i->'modifiers') with ordinality as modifiers(m,mi)),
     'comboBeverages',(select coalesce(jsonb_agg(jsonb_build_object('productId',d->'productId','label',d->'label') order by di),'[]'::jsonb)
                 from jsonb_array_elements(i->'comboBeverages') with ordinality as drinks(d,di))) order by ii),'[]'::jsonb)
     from jsonb_array_elements(v_snapshot->'items') with ordinality as items(i,ii)),
   'orderNote',v_order.order_note,'itemsSubtotalMinor',v_order.items_subtotal_minor,
   'discountMinor',v_order.discount_minor,'deliveryFeeMinor',v_order.final_delivery_fee_minor,
   'serviceChargeMinor',v_order.service_charge_minor,'taxMinor',v_order.tax_minor,
   'checkoutSnapshot',case when jsonb_typeof(v_snapshot->'checkoutSnapshot')='object' then jsonb_build_object(
       'serviceChargeBps',v_snapshot#>'{checkoutSnapshot,serviceChargeBps}','taxBps',v_snapshot#>'{checkoutSnapshot,taxBps}') else null end,
   'totalMinor',v_order.total_minor,'onlinePaymentIntent',v_intent,'payments',v_payments));
end $$;
revoke all on function public.read_tux_menu_customer_thermal_receipt_v1(text) from public,anon,authenticated,service_role;
grant execute on function public.read_tux_menu_customer_thermal_receipt_v1(text) to authenticated;
