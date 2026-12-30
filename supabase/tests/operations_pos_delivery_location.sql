-- Run on a disposable DB, with the migration applied. Test transaction rolls back.
begin;
do $$
declare owner_id uuid:='00000000-0000-4000-8000-000000000001';business_id uuid:=gen_random_uuid();new_custom uuid; s uuid:='90000000-0000-4000-8000-000000000001';a uuid:='90000000-0000-4000-8000-000000000002';b uuid:='90000000-0000-4000-8000-000000000003';c uuid:='90000000-0000-4000-8000-000000000004';zones jsonb;env jsonb;d jsonb;outer_point jsonb:='{"latitude":28,"longitude":31.5}';inside_point jsonb:='{"latitude":29.5,"longitude":31.5}';r jsonb;boundary jsonb:='{"kind":"POLYGON","points":[{"latitude":29,"longitude":31},{"latitude":29,"longitude":32},{"latitude":30,"longitude":32},{"latitude":30,"longitude":31}]}';
begin
 zones:=jsonb_build_array(jsonb_build_object('id',a,'name','A','active',true,'feeMinor',2000,'sortOrder',1,'priority',0,'boundary',boundary,'customFeeAllowed',false),jsonb_build_object('id',b,'name','B','active',true,'feeMinor',3000,'sortOrder',2,'priority',0,'boundary',boundary,'customFeeAllowed',false),jsonb_build_object('id',c,'name','Custom','active',true,'feeMinor',6000,'sortOrder',3,'priority',0,'boundary',null,'customFeeAllowed',true));
 -- In real DB the parent shop must exist; this test is also runnable against
 -- the isolated schema fixture that exercises the exact functions.
 if to_regclass('public.shops') is not null then
  insert into public.businesses(id,name) values(business_id,'POS delivery QA');
  insert into public.shops(id,name,active) values(s,'POS polygon QA',true);
  insert into public.business_shops(business_id,shop_id) values(business_id,s);
  insert into public.business_employees(id,business_id,display_name,role,active) values(owner_id,business_id,'Owner','OWNER',true);
  insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(business_id,owner_id,s);
 end if;
 -- canonical trigger reads rows instead of trusting arbitrary JSON.
 insert into public.delivery_zones(id,shop_id,name,fee_minor,active,sort_order,boundary_json,priority,minimum_order_minor,fallback_enabled,admin_version,custom_fee_allowed) values(a,s,'A',2000,true,1,boundary,0,0,false,1,false),(b,s,'B',3000,true,2,boundary,0,0,false,1,false),(c,s,'Custom',6000,true,3,null,0,0,false,1,true);
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json,published_at) values(s,1,jsonb_build_object('snapshot',jsonb_build_object('deliveryZones',zones,'version',1,'shopId',s,'updatedAt',now())),now());
 r:=public.manage_admin_delivery_zone_v4(owner_id,s,null,null,'Owner custom',8000,true,false,null,true);
 if r->>'ok' is distinct from 'true' then raise exception 'owner custom creation failed: %',r;end if;new_custom:=(r->>'zoneId')::uuid;
 if not exists(select 1 from public.delivery_zones where id=new_custom and custom_fee_allowed and boundary_json is null and fee_minor=8000) then raise exception 'custom zone permission missing';end if;
 r:=public.manage_admin_delivery_zone_v4(owner_id,s,null,null,'Invalid custom',8000,true,false,boundary,true);
 if r->>'code' is distinct from 'invalid_delivery_zone' then raise exception 'mapped custom creation passed: %',r;end if;
 r:=public.manage_admin_delivery_zone_v3(owner_id,s,new_custom,1,'Owner custom edited',7000,true,false,null);
 if r->>'ok' is distinct from 'true' or not exists(select 1 from public.delivery_zones where id=new_custom and custom_fee_allowed and fee_minor=7000) then raise exception 'older admin edit lost flag: %',r;end if;
 d:=jsonb_build_object('zoneId',a,'zoneLabel','A','configuredFeeMinor',2000,'finalFeeMinor',2000,'location',inside_point);
 env:=jsonb_build_object('payload',jsonb_build_object('configurationVersion',1,'order',jsonb_build_object('source','POS','fulfillment',jsonb_build_object('behavior','DELIVERY','delivery',d))));
 perform private.assert_pos_delivery_fee_v2(s,env);
 perform private.assert_pos_delivery_fee_v2(s,jsonb_set(env,'{payload,order,fulfillment,delivery,location}','{"latitude":29,"longitude":31.5}'));
 perform private.assert_pos_delivery_fee_v2(s,env#-'{payload,order,fulfillment,delivery,location}');
 perform private.assert_pos_delivery_fee_v2(s,jsonb_set(env,'{payload,order,fulfillment,delivery,location}','{"latitude":30,"longitude":31.5}'));
 begin perform private.assert_pos_delivery_fee_v2(s,jsonb_set(env,'{payload,order,fulfillment,delivery,location}','{"latitude":30.000000001,"longitude":31.5}'));raise exception 'near outside accepted';exception when raise_exception then if sqlerrm<>'TUX_POS_DELIVERY_OUTSIDE_ZONE' then raise;end if;end;
 begin perform private.assert_pos_delivery_fee_v2(s,jsonb_set(env,'{payload,order,fulfillment,delivery,location}',outer_point));raise exception 'outside accepted';exception when raise_exception then if sqlerrm<>'TUX_POS_DELIVERY_OUTSIDE_ZONE' then raise;end if;end;
 begin perform private.assert_pos_delivery_fee_v2(s,jsonb_set(env,'{payload,order,fulfillment,delivery}',jsonb_build_object('zoneId',b,'zoneLabel','B','configuredFeeMinor',3000,'finalFeeMinor',3000,'location',inside_point)));raise exception 'incorrect overlap zone accepted';exception when raise_exception then if sqlerrm<>'TUX_POS_DELIVERY_OUTSIDE_ZONE' then raise;end if;end;
 d:=jsonb_build_object('zoneId',c,'zoneLabel','Custom','configuredFeeMinor',6000,'finalFeeMinor',4500,'location',outer_point);env:=jsonb_set(env,'{payload,order,fulfillment,delivery}',d);
 perform private.assert_pos_delivery_fee_v2(s,env);
 begin perform private.assert_pos_delivery_fee_v2(s,jsonb_set(env,'{payload,order,fulfillment,delivery,finalFeeMinor}','6001'));raise exception 'over cap accepted';exception when raise_exception then if sqlerrm<>'TUX_POS_DELIVERY_ZONE_FEE_MISMATCH' then raise;end if;end;
 begin perform private.assert_pos_delivery_fee_v2(s,env#-'{payload,order,fulfillment,delivery,location}');
 perform private.assert_pos_delivery_fee_v2(s,jsonb_set(env,'{payload,order,fulfillment,delivery,location}','{"latitude":30,"longitude":31.5}'));
 begin perform private.assert_pos_delivery_fee_v2(s,jsonb_set(env,'{payload,order,fulfillment,delivery,location}','{"latitude":30.000000001,"longitude":31.5}'));raise exception 'near outside accepted';exception when raise_exception then if sqlerrm<>'TUX_POS_DELIVERY_OUTSIDE_ZONE' then raise;end if;end;raise exception 'unlocated custom accepted';exception when raise_exception then if sqlerrm<>'TUX_POS_CUSTOM_LOCATION_REQUIRED' then raise;end if;end;
 begin perform private.assert_pos_delivery_fee_v2(s,jsonb_set(env,'{payload,order,fulfillment,delivery,location}',inside_point));raise exception 'custom inside accepted';exception when raise_exception then if sqlerrm<>'TUX_POS_DELIVERY_OUTSIDE_ZONE' then raise;end if;end;
end $$;
rollback;
