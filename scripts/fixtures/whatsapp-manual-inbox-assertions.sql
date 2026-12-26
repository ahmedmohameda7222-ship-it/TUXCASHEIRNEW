-- All identifiers below refer to an isolated synthetic migration fixture.
do $$
declare
  b uuid := 'b1000000-0000-4000-8000-000000000001';
  shop uuid := 'b1000000-0000-4000-8000-000000000002';
  owner uuid := 'b1000000-0000-4000-8000-000000000003';
  worker uuid := 'b1000000-0000-4000-8000-000000000005';
  dev uuid := gen_random_uuid(); channel uuid := gen_random_uuid();
  other_shop uuid := gen_random_uuid(); other_channel uuid := gen_random_uuid();
  conv uuid; msg uuid; msg2 uuid; echo uuid; duplicate uuid;
  data jsonb; original_inbound timestamptz; observed_inbound timestamptz;
begin
  insert into public.shops(id,name,active) values(other_shop,'Synthetic other shop',true);
  insert into public.whatsapp_channels(id,shop_id,provider,provider_phone_number_id,active)
  values(channel,shop,'META_CLOUD_API','test-channel-one',true),(other_channel,other_shop,'META_CLOUD_API','test-channel-two',true);
  insert into public.whatsapp_shop_messaging_config(shop_id,storefront_url) values(shop,'https://example.test/');
  insert into public.devices(id,shop_id,label) values(dev,shop,'Synthetic device');
  insert into public.whatsapp_conversations(shop_id,normalized_phone,display_phone,unread_count)
  values(shop,'01012345678','+201012345678',3) returning id into conv;
  insert into public.whatsapp_messages(shop_id,conversation_id,direction,kind,text,status,provider_message_id,created_at)
  values(shop,conv,'INBOUND','TEXT','Synthetic inbound','DELIVERED','inbound-unique',now()-interval '25 hours');
  select last_inbound_at into original_inbound from public.get_tux_whatsapp_messaging_policy_v1(shop,conv);
  insert into public.whatsapp_messages(shop_id,conversation_id,direction,kind,text,status,sender_kind,outbound_intent_key,sent_by_worker_id,initiated_by_device_id,initiated_at)
  values(shop,conv,'OUTBOUND','TEXT','Test 1','PENDING','WORKER','intent-one',worker,dev,now()) returning id into msg;
  perform public.record_tux_whatsapp_delivery_status_v1(shop,channel,'provider-one','READ',null,now());
  perform public.attach_tux_whatsapp_provider_message_v1(shop,msg,'provider-one','SENT');
  if (select status from public.whatsapp_messages where id=msg)<>'READ' then raise exception 'Lost early read callback';end if;
  perform public.record_tux_whatsapp_delivery_status_v1(shop,channel,'provider-one','FAILED','131001',now());
  perform public.record_tux_whatsapp_delivery_status_v1(shop,channel,'provider-one','SENT',null,now());
  if (select status from public.whatsapp_messages where id=msg)<>'READ' then raise exception 'Read regressed';end if;
  insert into public.whatsapp_messages(shop_id,conversation_id,direction,kind,text,status,sender_kind,outbound_intent_key,sent_by_worker_id,initiated_by_device_id,initiated_at)
  values(shop,conv,'OUTBOUND','TEXT','Test 2','PENDING','WORKER','intent-two',worker,dev,now()) returning id into msg2;
  perform public.attach_tux_whatsapp_provider_message_v1(shop,msg2,'provider-two','SENT');
  perform public.record_tux_whatsapp_delivery_status_v1(shop,channel,'provider-two','FAILED','131001',now());
  if not exists(select 1 from public.whatsapp_messages where id=msg2 and status='FAILED' and failure_code='131001') then raise exception 'Failure not applied';end if;
  perform public.record_tux_whatsapp_delivery_status_v1(other_shop,other_channel,'provider-two','READ',null,now());
  if (select status from public.whatsapp_messages where id=msg2)<>'FAILED' then raise exception 'Other shop modified status';end if;
  perform public.record_tux_whatsapp_delivery_status_v1(shop,channel,'provider-two','DELIVERED',null,now());
  if not exists(select 1 from public.whatsapp_messages where id=msg2 and status='DELIVERED' and failure_code is null) then raise exception 'Delivery not applied';end if;
  perform public.record_tux_whatsapp_webhook_activity_v1(shop,channel);
  if not exists(select 1 from public.whatsapp_admin_preferences where shop_id=shop and verified_channel_id=channel and webhook_health='HEALTHY' and last_webhook_at is not null) then raise exception 'Signed activity not recorded';end if;
  echo:=public.record_tux_whatsapp_business_echo_v1(shop,channel,'echo-one','01012345678','+201012345678','TEXT','Synthetic reply','{}',now(),null,null);
  duplicate:=public.record_tux_whatsapp_business_echo_v1(shop,channel,'echo-one','01012345678','+201012345678','TEXT','Synthetic reply','{}',now(),null,null);
  if duplicate<>echo or (select count(*) from public.whatsapp_messages where shop_id=shop and provider_message_id='echo-one')<>1 then raise exception 'Echo duplicated';end if;
  if not exists(select 1 from public.whatsapp_messages where id=echo and direction='OUTBOUND' and sender_kind='BUSINESS_APP' and sent_by_worker_id is null and outbound_intent_key is null) then raise exception 'Echo attribution incorrect';end if;
  if (select unread_count from public.whatsapp_conversations where id=conv)<>3 then raise exception 'Echo changed unread';end if;
  select last_inbound_at into observed_inbound from public.get_tux_whatsapp_messaging_policy_v1(shop,conv);
  if observed_inbound is distinct from original_inbound then raise exception 'Echo opened service window';end if;
  if exists(select 1 from public.get_tux_whatsapp_retry_source_v1(shop,echo)) then raise exception 'Echo retry exposed';end if;
  insert into public.whatsapp_admin_quick_replies(business_id,shop_id,title,body,enabled,updated_by_employee_id)
  values(b,shop,'Welcome','Thank you',true,owner),(b,shop,'Disabled','Old text',false,owner);
  data:=public.get_tux_whatsapp_inbox_v2(shop,null);
  if not exists(select 1 from jsonb_array_elements(data->'messages') m where m->>'id'=echo::text and m->>'sender_kind'='BUSINESS_APP') then raise exception 'Echo not in Operations inbox';end if;
  if not exists(select 1 from jsonb_array_elements(data->'quickReplies') r where r->>'title'='Welcome' and r->>'text'='Thank you') or exists(select 1 from jsonb_array_elements(data->'quickReplies') r where r->>'title'='Disabled') then raise exception 'Snippets not canonical';end if;
  begin
    perform public.record_tux_whatsapp_delivery_status_v1(shop,other_channel,'provider-one','DELIVERED',null,now());
    raise exception 'Wrong channel accepted';
  exception when others then if sqlerrm not like '%TUX_WHATSAPP_CHANNEL_INVALID%' then raise; end if;end;
  update public.whatsapp_conversations set unread_count=4 where id=conv;
  perform public.mark_tux_whatsapp_conversation_read_v1(shop,conv,0);
  if (select unread_count from public.whatsapp_conversations where id=conv)<>4 then raise exception 'Stale read cleared new message';end if;
  perform public.mark_tux_whatsapp_conversation_read_v1(other_shop,conv,1);
  if (select unread_count from public.whatsapp_conversations where id=conv)<>4 then raise exception 'Cross-shop read changed unread';end if;
  perform public.mark_tux_whatsapp_conversation_read_v1(shop,conv,1);
  if not exists(select 1 from public.whatsapp_conversations where id=conv and unread_count=0 and read_version=2) then raise exception 'Current read acknowledgement failed';end if;
  if has_function_privilege('authenticated','public.record_tux_whatsapp_delivery_status_v1(uuid,uuid,text,text,text,timestamptz)','execute') then raise exception 'Public callback RPC callable';end if;
  if has_function_privilege('authenticated','public.record_tux_whatsapp_business_echo_v1(uuid,uuid,text,text,text,text,text,jsonb,timestamptz,text,jsonb)','execute') then raise exception 'Public echo RPC callable';end if;
end $$;
