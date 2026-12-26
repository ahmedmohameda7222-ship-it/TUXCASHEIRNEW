-- Manual-only WhatsApp: one signed provider channel, durable delivery callbacks,
-- coexistence echoes and a single canonical collection of owner quick replies.
-- Repository migration; never apply to production without release authorization.

alter table public.whatsapp_admin_preferences add column verified_channel_id uuid;

create table public.whatsapp_delivery_callbacks (
  shop_id uuid not null references public.shops(id) on delete cascade,
  channel_id uuid not null,
  provider_message_id text not null check (char_length(btrim(provider_message_id)) between 1 and 512),
  status text not null check (status in ('SENT','DELIVERED','READ','FAILED')),
  failure_code text,
  provider_occurred_at timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (shop_id,provider_message_id),
  foreign key (shop_id,channel_id) references public.whatsapp_channels(shop_id,id) on delete restrict
);
alter table public.whatsapp_delivery_callbacks enable row level security;
revoke all on public.whatsapp_delivery_callbacks from public,anon,authenticated,service_role;

create function private.whatsapp_delivery_rank_v1(p_status text) returns integer
language sql immutable set search_path=pg_catalog as $$
 select case p_status when 'PENDING' then 0 when 'SENT' then 1 when 'FAILED' then 2 when 'DELIVERED' then 3 when 'READ' then 4 else -1 end
$$;
revoke all on function private.whatsapp_delivery_rank_v1(text) from public,anon,authenticated,service_role;

create function private.whatsapp_active_channel_v1(p_shop_id uuid,p_channel_id uuid) returns boolean
language sql stable set search_path=pg_catalog,public as $$
 select exists(select 1 from public.whatsapp_channels c join public.shops s on s.id=c.shop_id
 where c.shop_id=p_shop_id and c.id=p_channel_id and c.provider='META_CLOUD_API' and c.active and s.active)
$$;
revoke all on function private.whatsapp_active_channel_v1(uuid,uuid) from public,anon,authenticated,service_role;

create function public.record_tux_whatsapp_webhook_activity_v1(p_shop_id uuid,p_channel_id uuid)
returns void language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
  if not private.whatsapp_active_channel_v1(p_shop_id,p_channel_id) then raise exception 'TUX_WHATSAPP_CHANNEL_INVALID'; end if;
  update public.whatsapp_admin_preferences set channel_configured=true, webhook_health='HEALTHY',
    verified_channel_id=p_channel_id,last_webhook_at=now(),updated_at=now()
  where shop_id=p_shop_id;
end;
$$;
revoke all on function public.record_tux_whatsapp_webhook_activity_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.record_tux_whatsapp_webhook_activity_v1(uuid,uuid) to service_role;

-- All callback/attachment actors lock the same durable identity, so a webhook
-- racing the provider response is never lost. A failure after SENT is real;
-- a failure/SENT arriving after a confirmed delivery/read cannot regress it.
create function private.apply_whatsapp_delivery_callback_v1(p_shop_id uuid,p_provider_message_id text)
returns void language sql set search_path=pg_catalog,public,private as $$
  update public.whatsapp_messages m set status=c.status,
    failure_code=case when c.status='FAILED' then c.failure_code else null end,
    failure_message=case when c.status='FAILED' then 'WhatsApp could not deliver this message.' else null end,
    updated_at=now()
  from public.whatsapp_delivery_callbacks c
  where m.shop_id=p_shop_id and m.provider_message_id=p_provider_message_id and m.direction='OUTBOUND'
    and c.shop_id=m.shop_id and c.provider_message_id=m.provider_message_id
    and private.whatsapp_delivery_rank_v1(c.status)>private.whatsapp_delivery_rank_v1(m.status)
$$;
revoke all on function private.apply_whatsapp_delivery_callback_v1(uuid,text) from public,anon,authenticated,service_role;

create function public.record_tux_whatsapp_delivery_status_v1(
  p_shop_id uuid,p_channel_id uuid,p_provider_message_id text,p_status text,
  p_failure_code text,p_provider_occurred_at timestamptz
) returns void language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
  if not private.whatsapp_active_channel_v1(p_shop_id,p_channel_id) then raise exception 'TUX_WHATSAPP_CHANNEL_INVALID'; end if;
  if p_status not in ('SENT','DELIVERED','READ','FAILED') or p_provider_occurred_at is null or
     char_length(btrim(coalesce(p_provider_message_id,''))) not between 1 and 512 then raise exception 'TUX_WHATSAPP_MESSAGE_STATUS_INVALID'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||p_provider_message_id,0));
  insert into public.whatsapp_delivery_callbacks as c(shop_id,channel_id,provider_message_id,status,failure_code,provider_occurred_at)
  values(p_shop_id,p_channel_id,p_provider_message_id,p_status,
    case when p_status='FAILED' and p_failure_code ~ '^[0-9]{1,15}$' then p_failure_code end,p_provider_occurred_at)
  on conflict(shop_id,provider_message_id) do update set status=excluded.status,failure_code=excluded.failure_code,
      provider_occurred_at=excluded.provider_occurred_at,updated_at=now()
  where c.channel_id=excluded.channel_id and private.whatsapp_delivery_rank_v1(excluded.status)>private.whatsapp_delivery_rank_v1(c.status);
  perform private.apply_whatsapp_delivery_callback_v1(p_shop_id,p_provider_message_id);
  if p_status in ('SENT','DELIVERED','READ') then
    update public.whatsapp_admin_preferences set last_outbound_at=greatest(last_outbound_at,least(p_provider_occurred_at,now())),updated_at=now()
    where shop_id=p_shop_id;
  end if;
end;
$$;
revoke all on function public.record_tux_whatsapp_delivery_status_v1(uuid,uuid,text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.record_tux_whatsapp_delivery_status_v1(uuid,uuid,text,text,text,timestamptz) to service_role;

create or replace function public.attach_tux_whatsapp_provider_message_v1(p_shop_id uuid,p_message_id uuid,p_provider_message_id text,p_status text default 'SENT')
returns void language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
  if char_length(btrim(coalesce(p_provider_message_id,''))) not between 1 and 512 then raise exception 'TUX_WHATSAPP_PROVIDER_MESSAGE_ID_INVALID'; end if;
  if p_status not in ('SENT','DELIVERED','READ','FAILED') then raise exception 'TUX_WHATSAPP_MESSAGE_STATUS_INVALID'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||p_provider_message_id,0));
  update public.whatsapp_messages m set provider_message_id=p_provider_message_id,
    status=case when private.whatsapp_delivery_rank_v1(p_status)>private.whatsapp_delivery_rank_v1(m.status) then p_status else m.status end,
    updated_at=now()
  where m.shop_id=p_shop_id and m.id=p_message_id and m.direction='OUTBOUND' and m.sender_kind='WORKER'
    and (m.provider_message_id is null or m.provider_message_id=p_provider_message_id);
  if not found then raise exception 'TUX_WHATSAPP_OUTBOUND_MESSAGE_INVALID'; end if;
  perform private.apply_whatsapp_delivery_callback_v1(p_shop_id,p_provider_message_id);
end;
$$;

-- Historical automatic dispatches retain attribution; echoed messages have no
-- fabricated actor, device, outbound send intent, or customer-service window.
alter table public.whatsapp_messages drop constraint whatsapp_messages_sender_authority_check;
alter table public.whatsapp_messages add constraint whatsapp_messages_sender_authority_check check (
  (direction='INBOUND' and sender_kind is null and outbound_intent_key is null and sent_by_worker_id is null and initiated_by_device_id is null and initiated_at is null and system_event_intent_id is null)
  or (direction='OUTBOUND' and sender_kind='WORKER' and btrim(coalesce(outbound_intent_key,''))<>'' and sent_by_worker_id is not null and initiated_by_device_id is not null and initiated_at is not null and system_event_intent_id is null)
  or (direction='OUTBOUND' and sender_kind='SYSTEM' and btrim(coalesce(outbound_intent_key,''))<>'' and sent_by_worker_id is null and initiated_by_device_id is null and initiated_at is not null and system_event_intent_id is not null)
  or (direction='OUTBOUND' and sender_kind='BUSINESS_APP' and provider_message_id is not null and outbound_intent_key is null and sent_by_worker_id is null and initiated_by_device_id is null and initiated_at is null and system_event_intent_id is null and status<>'PENDING')
);

create function public.record_tux_whatsapp_business_echo_v1(
 p_shop_id uuid,p_channel_id uuid,p_provider_message_id text,p_normalized_phone text,p_display_phone text,
 p_kind text,p_text text,p_media_metadata jsonb,p_provider_occurred_at timestamptz,p_provider_media_id text,p_stored_media jsonb
) returns uuid language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_conversation uuid; v_message uuid; v_customer uuid; v_name text; v_media_key text; v_created timestamptz;
begin
  if not private.whatsapp_active_channel_v1(p_shop_id,p_channel_id) then raise exception 'TUX_WHATSAPP_CHANNEL_INVALID'; end if;
  if p_normalized_phone !~ '^01[0125][0-9]{8}$' or p_display_phone<>'+2'||p_normalized_phone or p_provider_occurred_at is null or
    char_length(btrim(coalesce(p_provider_message_id,''))) not between 1 and 512 or p_kind not in ('TEXT','IMAGE','DOCUMENT','AUDIO','LOCATION') then raise exception 'TUX_WHATSAPP_ECHO_INVALID'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||p_provider_message_id,0));
  select m.id into v_message from public.whatsapp_messages m where m.shop_id=p_shop_id and m.provider_message_id=p_provider_message_id;
  if v_message is not null then return v_message; end if;
  if p_kind in ('IMAGE','DOCUMENT','AUDIO') then
    v_media_key:=p_stored_media->>'mediaKey';
    if jsonb_typeof(p_stored_media)<>'object' or btrim(coalesce(v_media_key,''))='' or btrim(coalesce(p_provider_media_id,''))='' or
       p_stored_media->>'bucketId'<>'tux-whatsapp-media' or p_stored_media->>'objectPath'<>'media/'||p_shop_id::text||'/'||v_media_key or
       (p_stored_media->>'expiresAt')::timestamptz<>(p_stored_media->>'storedAt')::timestamptz+interval '30 days' then raise exception 'TUX_WHATSAPP_ECHO_MEDIA_INVALID'; end if;
  elsif p_stored_media is not null or p_provider_media_id is not null then raise exception 'TUX_WHATSAPP_ECHO_MEDIA_INVALID'; end if;
  v_created:=least(p_provider_occurred_at,now());
  select id,name into v_customer,v_name from public.customer_contacts where shop_id=p_shop_id and normalized_phone=p_normalized_phone;
  insert into public.whatsapp_conversations as c(shop_id,normalized_phone,display_phone,customer_contact_id,customer_name,last_message_at)
  values(p_shop_id,p_normalized_phone,p_display_phone,v_customer,v_name,v_created)
  on conflict(shop_id,normalized_phone) do update set last_message_at=greatest(c.last_message_at,excluded.last_message_at),updated_at=now()
  returning c.id into v_conversation;
  insert into public.whatsapp_messages(shop_id,conversation_id,provider_message_id,direction,kind,text,media_ref,media_metadata,status,sender_kind,provider_occurred_at,created_at)
  values(p_shop_id,v_conversation,p_provider_message_id,'OUTBOUND',p_kind,p_text,v_media_key,coalesce(p_media_metadata,'{}'::jsonb),'SENT','BUSINESS_APP',p_provider_occurred_at,v_created)
  on conflict(shop_id,provider_message_id) where provider_message_id is not null do nothing returning id into v_message;
  if v_message is null then select id into v_message from public.whatsapp_messages where shop_id=p_shop_id and provider_message_id=p_provider_message_id; return v_message; end if;
  if v_media_key is not null then
    insert into public.whatsapp_media_objects(media_key,shop_id,message_id,kind,bucket_id,object_path,mime_type,file_name,byte_size,sha256,provider_media_id,stored_at,expires_at)
    values(v_media_key,p_shop_id,v_message,p_kind,p_stored_media->>'bucketId',p_stored_media->>'objectPath',p_stored_media->>'mimeType',p_stored_media->>'fileName',(p_stored_media->>'byteSize')::bigint,p_stored_media->>'sha256',p_provider_media_id,(p_stored_media->>'storedAt')::timestamptz,(p_stored_media->>'expiresAt')::timestamptz);
  end if;
  perform private.apply_whatsapp_delivery_callback_v1(p_shop_id,p_provider_message_id);
  return v_message;
end;
$$;
revoke all on function public.record_tux_whatsapp_business_echo_v1(uuid,uuid,text,text,text,text,text,jsonb,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.record_tux_whatsapp_business_echo_v1(uuid,uuid,text,text,text,text,text,jsonb,timestamptz,text,jsonb) to service_role;

-- Retire scheduled delivery without deleting history or replaying an uncertain send.
update public.whatsapp_admin_preferences set automation_enabled=false,version=version+1,updated_at=now() where automation_enabled;
update public.whatsapp_event_message_rules set enabled=false,version=version+1,updated_at=now() where enabled;
with previous as (select id,business_id,shop_id,status,lease_owner,provider_attempted_at from public.whatsapp_event_send_intents where status in ('PENDING','LEASED') for update), changed as (
  update public.whatsapp_event_send_intents i set status=case when previous.provider_attempted_at is not null then 'UNCERTAIN' else 'CANCELLED' end,
   last_error_code='MANUAL_ONLY',lease_owner=null,lease_token=null,lease_until=null,updated_at=now() from previous where i.id=previous.id
   returning i.id,i.business_id,i.shop_id,i.status,previous.status previous_status,previous.lease_owner
)
insert into public.whatsapp_event_intent_audit(business_id,shop_id,intent_id,from_status,to_status,error_code,dispatch_owner)
select business_id,shop_id,id,previous_status,status,'MANUAL_ONLY',lease_owner from changed;

-- Import only existing legacy snippets without pretending an owner authored them.
-- The canonical Admin mutation always attributes subsequent edits to the real owner.
alter table public.whatsapp_admin_quick_replies alter column updated_by_employee_id drop not null;
insert into public.whatsapp_admin_quick_replies(id,business_id,shop_id,title,body,enabled,sort_position,updated_by_employee_id,created_at,updated_at)
select r.id,bs.business_id,r.shop_id,left(btrim(r.text),120),btrim(r.text),r.active,0,null,r.created_at,r.updated_at
from public.whatsapp_quick_replies r join public.business_shops bs on bs.shop_id=r.shop_id
where char_length(btrim(r.text))<=1024
on conflict(id) do nothing;

create or replace function public.get_tux_whatsapp_inbox_v2(
  p_shop_id uuid,
  p_cursor text default null
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, private
as $$
  select jsonb_build_object(
    'conversations', coalesce((
      select jsonb_agg(to_jsonb(conversation) order by conversation.last_message_at desc nulls last, conversation.id)
      from public.whatsapp_conversations conversation
      where conversation.shop_id = p_shop_id
    ), '[]'::jsonb),
    'messages', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', message.id,
          'shop_id', message.shop_id,
          'conversation_id', message.conversation_id,
          'provider_message_id', message.provider_message_id,
          'outbound_intent_key', message.outbound_intent_key,
          'direction', message.direction,
          'sender_kind', message.sender_kind,
          'kind', message.kind,
          'text', message.text,
          'media_ref', message.media_ref,
          'status', message.status,
          'sent_by_worker_id', message.sent_by_worker_id,
          'initiated_by_device_id', message.initiated_by_device_id,
          'initiated_at', message.initiated_at,
          'created_at', message.created_at,
          'updated_at', message.updated_at,
          'media', case
            when message.kind in ('IMAGE', 'DOCUMENT', 'AUDIO') and media.media_key is not null then
              jsonb_build_object(
                'mediaKey', media.media_key,
                'kind', media.kind,
                'mimeType', media.mime_type,
                'fileName', media.file_name,
                'byteSize', media.byte_size,
                'storedAt', media.stored_at,
                'expiresAt', media.expires_at,
                'availability', case
                  when media.deleted_at is not null or media.expires_at <= now() then 'EXPIRED'
                  else 'AVAILABLE'
                end
              )
            else null
          end,
          'location', case
            when message.kind = 'LOCATION' then
              jsonb_build_object(
                'latitude', message.media_metadata -> 'latitude',
                'longitude', message.media_metadata -> 'longitude',
                'name', message.media_metadata -> 'name',
                'address', message.media_metadata -> 'address'
              )
            else null
          end
        )
        order by message.created_at, message.id
      )
      from public.whatsapp_messages message
      left join public.whatsapp_media_objects media
        on media.shop_id = message.shop_id
       and media.media_key = message.media_ref
      where message.shop_id = p_shop_id
        and (
          p_cursor is null
          or message.updated_at > p_cursor::timestamptz
        )
    ), '[]'::jsonb),
    'quickReplies', coalesce((
      select jsonb_agg(jsonb_build_object('id',r.id,'shop_id',p_shop_id,'category','GENERAL','language',case when r.body ~ '[؀-ۿ]' then 'ar-EG' else 'en' end,'text',r.body,'title',r.title,'sort_position',r.sort_position,'usage_count',0,'active',r.enabled) order by r.sort_position,r.id)
      from public.whatsapp_admin_quick_replies r join public.business_shops bs on bs.business_id=r.business_id
      where bs.shop_id=p_shop_id and (r.shop_id=p_shop_id or r.shop_id is null) and r.enabled
    ), '[]'::jsonb),
    'orderLinks', coalesce((
      select jsonb_agg(to_jsonb(link) order by link.linked_at, link.id)
      from public.whatsapp_conversation_order_links link
      where link.shop_id = p_shop_id and link.unlinked_at is null
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.get_tux_whatsapp_inbox_v2(uuid, text)
  from public, anon, authenticated;
grant execute on function public.get_tux_whatsapp_inbox_v2(uuid, text)
  to service_role;


-- Only a worker-authored failed send can be retried.
create or replace function public.get_tux_whatsapp_retry_source_v1(
  p_shop_id uuid,
  p_message_id uuid
)
returns table(
  message_json jsonb,
  media_json jsonb,
  location_json jsonb
)
language sql
stable
security definer
set search_path = pg_catalog, public, private
as $$
  select
    to_jsonb(message),
    case
      when message.kind in ('IMAGE', 'DOCUMENT', 'AUDIO') and media.media_key is not null then
        jsonb_build_object(
          'media_key', media.media_key,
          'kind', media.kind,
          'mime_type', media.mime_type,
          'file_name', media.file_name,
          'byte_size', media.byte_size,
          'stored_at', media.stored_at,
          'expires_at', media.expires_at,
          'availability', case
            when media.deleted_at is not null or media.expires_at <= now() then 'EXPIRED'
            else 'AVAILABLE'
          end
        )
      else null
    end,
    case
      when message.kind = 'LOCATION' then
        jsonb_build_object(
          'latitude', message.media_metadata -> 'latitude',
          'longitude', message.media_metadata -> 'longitude',
          'name', message.media_metadata -> 'name',
          'address', message.media_metadata -> 'address'
        )
      else null
    end
  from public.whatsapp_messages message
  left join public.whatsapp_media_objects media
    on media.shop_id = message.shop_id
   and media.media_key = message.media_ref
  where message.shop_id = p_shop_id
    and message.id = p_message_id
    and message.sender_kind = 'WORKER'
$$;

revoke all on function public.get_tux_whatsapp_retry_source_v1(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.get_tux_whatsapp_retry_source_v1(uuid, uuid)
  to service_role;

create or replace function public.claim_tux_whatsapp_retry_intent_v1(
  p_shop_id uuid,
  p_business_day_id uuid,
  p_claimed_worker_id uuid,
  p_device_id uuid,
  p_failed_message_id uuid,
  p_outbound_intent_key text,
  p_initiated_at timestamptz
)
returns table(
  created boolean,
  recipient_normalized_phone text,
  message_json jsonb,
  media_json jsonb,
  location_json jsonb
)
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare
  v_verified_worker_id uuid;
  v_failed public.whatsapp_messages%rowtype;
  v_message public.whatsapp_messages%rowtype;
  v_media public.whatsapp_media_objects%rowtype;
  v_message_id uuid;
  v_created boolean := false;
  v_recipient_normalized_phone text;
  v_media_json jsonb := null;
  v_location_json jsonb := null;
begin
  if btrim(coalesce(p_outbound_intent_key, '')) = '' then
    raise exception 'TUX_WHATSAPP_OUTBOUND_INTENT_INVALID';
  end if;
  if p_initiated_at is null then
    raise exception 'TUX_WHATSAPP_INITIATED_AT_REQUIRED';
  end if;

  select current_operator.worker_id
    into v_verified_worker_id
  from public.resolve_tux_whatsapp_current_operator_v1(
    p_shop_id,
    p_business_day_id,
    p_claimed_worker_id
  ) current_operator;

  if v_verified_worker_id is null then
    raise exception 'TUX_WHATSAPP_OPERATOR_NOT_SYNCHRONIZED';
  end if;

  if not exists (
    select 1
    from public.devices device
    where device.id = p_device_id
      and device.shop_id = p_shop_id
      and device.active
  ) then
    raise exception 'TUX_WHATSAPP_DEVICE_INVALID';
  end if;

  select message.*
    into v_failed
  from public.whatsapp_messages message
  where message.shop_id = p_shop_id
    and message.id = p_failed_message_id;

  if v_failed.id is null then
    raise exception 'TUX_WHATSAPP_RETRY_NOT_ALLOWED';
  end if;
  if v_failed.direction <> 'OUTBOUND'
     or v_failed.sender_kind is distinct from 'WORKER'
     or v_failed.status <> 'FAILED' then
    raise exception 'TUX_WHATSAPP_RETRY_NOT_ALLOWED';
  end if;
  if v_failed.kind not in ('TEXT', 'IMAGE', 'DOCUMENT', 'AUDIO', 'LOCATION') then
    raise exception 'TUX_WHATSAPP_RETRY_NOT_ALLOWED';
  end if;

  select conversation.normalized_phone
    into v_recipient_normalized_phone
  from public.whatsapp_conversations conversation
  where conversation.shop_id = p_shop_id
    and conversation.id = v_failed.conversation_id;

  if v_recipient_normalized_phone is null then
    raise exception 'TUX_WHATSAPP_RETRY_NOT_ALLOWED';
  end if;

  if v_failed.kind in ('IMAGE', 'DOCUMENT', 'AUDIO') then
    select media.*
      into v_media
    from public.whatsapp_media_objects media
    where media.shop_id = p_shop_id
      and media.media_key = v_failed.media_ref;

    if v_media.media_key is null
       or v_media.deleted_at is not null
       or v_media.expires_at <= now() then
      raise exception 'TUX_WHATSAPP_MEDIA_EXPIRED';
    end if;
  end if;

  insert into public.whatsapp_messages as message (
    shop_id,
    conversation_id,
    provider_message_id,
    outbound_intent_key,
    direction,
    kind,
    text,
    media_ref,
    media_metadata,
    status,
    sent_by_worker_id,
    initiated_by_device_id,
    initiated_at,
    retry_of_message_id,
    created_at,
    updated_at
  ) values (
    p_shop_id,
    v_failed.conversation_id,
    null,
    p_outbound_intent_key,
    'OUTBOUND',
    v_failed.kind,
    v_failed.text,
    v_failed.media_ref,
    v_failed.media_metadata,
    'PENDING',
    v_verified_worker_id,
    p_device_id,
    p_initiated_at,
    p_failed_message_id,
    now(),
    now()
  )
  on conflict (shop_id, outbound_intent_key)
    where outbound_intent_key is not null
  do nothing
  returning message.id into v_message_id;

  v_created := v_message_id is not null;

  if v_created then
    select message.*
      into v_message
    from public.whatsapp_messages message
    where message.shop_id = p_shop_id
      and message.id = v_message_id;
  else
    select message.*
      into v_message
    from public.whatsapp_messages message
    where message.shop_id = p_shop_id
      and message.outbound_intent_key = p_outbound_intent_key;

    if v_message.id is null
       or v_message.direction <> 'OUTBOUND'
       or v_message.conversation_id <> v_failed.conversation_id
       or v_message.kind <> v_failed.kind
       or v_message.text is distinct from v_failed.text
       or v_message.media_ref is distinct from v_failed.media_ref
       or v_message.media_metadata is distinct from v_failed.media_metadata
       or v_message.sent_by_worker_id <> v_verified_worker_id
       or v_message.initiated_by_device_id <> p_device_id
       or v_message.retry_of_message_id is distinct from p_failed_message_id then
      raise exception 'TUX_WHATSAPP_OUTBOUND_INTENT_CONFLICT';
    end if;
  end if;

  if v_message.kind in ('IMAGE', 'DOCUMENT', 'AUDIO') then
    if v_media.media_key is null then
      select media.*
        into v_media
      from public.whatsapp_media_objects media
      where media.shop_id = p_shop_id
        and media.media_key = v_message.media_ref;
    end if;

    if v_media.media_key is null
       or v_media.deleted_at is not null
       or v_media.expires_at <= now() then
      raise exception 'TUX_WHATSAPP_MEDIA_EXPIRED';
    end if;

    v_media_json := jsonb_build_object(
      'media_key', v_media.media_key,
      'kind', v_media.kind,
      'mime_type', v_media.mime_type,
      'file_name', v_media.file_name,
      'byte_size', v_media.byte_size,
      'stored_at', v_media.stored_at,
      'expires_at', v_media.expires_at,
      'availability', 'AVAILABLE'
    );
  elsif v_message.kind = 'LOCATION' then
    v_location_json := jsonb_build_object(
      'latitude', v_message.media_metadata -> 'latitude',
      'longitude', v_message.media_metadata -> 'longitude',
      'name', v_message.media_metadata -> 'name',
      'address', v_message.media_metadata -> 'address'
    );
  end if;

  return query
  select
    v_created,
    v_recipient_normalized_phone,
    to_jsonb(v_message),
    v_media_json,
    v_location_json;
end;
$$;

revoke all on function public.claim_tux_whatsapp_retry_intent_v1(
  uuid, uuid, uuid, uuid, uuid, text, timestamptz
) from public, anon, authenticated;
grant execute on function public.claim_tux_whatsapp_retry_intent_v1(
  uuid, uuid, uuid, uuid, uuid, text, timestamptz
) to service_role;

-- Local unread acknowledgement is compare-and-clear, never a provider message.
alter table public.whatsapp_conversations add column read_version integer not null default 0 check(read_version>=0);
create function private.advance_whatsapp_read_version_v1() returns trigger
language plpgsql set search_path=pg_catalog,public as $$
begin
  if new.unread_count is distinct from old.unread_count then new.read_version:=old.read_version+1;
  else new.read_version:=old.read_version; end if;
  return new;
end;
$$;
create trigger whatsapp_read_version_v1 before update on public.whatsapp_conversations
for each row execute function private.advance_whatsapp_read_version_v1();

create function public.mark_tux_whatsapp_conversation_read_v1(p_shop_id uuid,p_conversation_id uuid,p_read_version integer)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if p_read_version is null or p_read_version<0 then raise exception 'TUX_WHATSAPP_READ_VERSION_INVALID';end if;
  update public.whatsapp_conversations set unread_count=0,updated_at=now()
  where shop_id=p_shop_id and id=p_conversation_id and read_version=p_read_version and unread_count>0;
end;
$$;
revoke all on function public.mark_tux_whatsapp_conversation_read_v1(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.mark_tux_whatsapp_conversation_read_v1(uuid,uuid,integer) to service_role;
