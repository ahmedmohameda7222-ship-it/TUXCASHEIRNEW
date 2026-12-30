-- Actual Admin settings writes/draft/publication; compare public Menu projection and POS bundle.
begin;
do $$
declare b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid();
 pickup uuid:=gen_random_uuid(); dine uuid:=gen_random_uuid(); cash uuid:=gen_random_uuid(); insta uuid:=gen_random_uuid(); card uuid:=gen_random_uuid();
 r jsonb; menu jsonb; prior jsonb; bundle jsonb; v bigint; op integer; k text; val jsonb;
begin
 insert into public.businesses(id,name) values(b,'Checkout configuration QA');
 insert into public.shops(id,name,active) values(s,'Checkout configuration QA',true);
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'Owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 insert into public.order_types(id,shop_id,name,behavior,active,sort_order) values(pickup,s,'Pickup','TAKE_AWAY',true,1),(dine,s,'Dine in','DINE_IN',true,2);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order,channel,integration_reference)
 values(cash,s,'Cash','CASH',true,true,1,'BOTH',null),(insta,s,'InstaPay','DIGITAL',true,true,2,'ONLINE','INSTAPAY'),(card,s,'Terminal','DIGITAL',true,true,3,'POS','CARD');
 r:=public.publish_shop_settings_v1(e,s,0);
 if r->>'ok' is distinct from 'true' then raise exception 'baseline settings publish failed %',r;end if;
 v:=(r->>'settingsVersion')::bigint;op:=(r->>'operationsConfigurationVersion')::int;
 select bundle_json into prior from public.operations_configuration_snapshots where shop_id=s and version=op;
 menu:=public.read_catalog_public_ordering_hours_v2(s);
 if menu#>'{ordering,fulfillmentPreferences}' is distinct from '["PICKUP"]'::jsonb or menu#>'{ordering,paymentPreferences}' is distinct from '["CASH","INSTAPAY","MIXED"]'::jsonb then raise exception 'baseline public order/payment choices invalid %',menu;end if;
 for k,val in select * from jsonb_each('{"checkout.minimumOrderMinor":12500,"checkout.serviceChargeBps":500,"checkout.taxBps":1400,"checkout.requireCustomerPhone":true}'::jsonb) loop
   r:=public.upsert_shop_setting_override_v1(e,s,k,val,null);
   if r->>'ok' is distinct from 'true' then raise exception 'Admin setting failed %: %',k,r;end if;
 end loop;
 if public.read_catalog_public_ordering_hours_v2(s)#>'{ordering,minimumOrderMinor}' is distinct from menu#>'{ordering,minimumOrderMinor}' then raise exception 'unpublished draft leaked to online Menu';end if;
 r:=public.publish_shop_settings_v1(e,s,v);
 if r->>'ok' is distinct from 'true' then raise exception 'settings publication failed %',r;end if;
 menu:=public.read_catalog_public_ordering_hours_v2(s);
 select bundle_json into bundle from public.operations_configuration_snapshots where shop_id=s and version=(r->>'operationsConfigurationVersion')::int;
 if menu#>'{ordering,minimumOrderMinor}' is distinct from '12500'::jsonb or menu#>'{ordering,serviceChargeBps}' is distinct from '500'::jsonb or menu#>'{ordering,taxBps}' is distinct from '1400'::jsonb or menu#>'{ordering,requireCustomerPhone}' is distinct from 'true'::jsonb then raise exception 'Menu published checkout settings mismatch %',menu;end if;
 for k,val in select * from jsonb_each('{"checkout.minimumOrderMinor":12500,"checkout.serviceChargeBps":500,"checkout.taxBps":1400,"checkout.requireCustomerPhone":true}'::jsonb) loop
   if bundle#>array['snapshot','settings','values',k] is distinct from val then raise exception 'Operations published checkout setting mismatch %',k;end if;
 end loop;
 if bundle#>'{snapshot,orderTypes}' is distinct from prior#>'{snapshot,orderTypes}' or bundle#>'{snapshot,paymentMethods}' is distinct from prior#>'{snapshot,paymentMethods}' then raise exception 'checkout setting accidentally mutated order/payment types';end if;
 if (select bundle_json from public.operations_configuration_snapshots where shop_id=s and version=op) is distinct from prior then raise exception 'historic Operations config mutated';end if;
end $$;
rollback;
