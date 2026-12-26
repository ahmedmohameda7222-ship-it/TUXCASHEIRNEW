-- Page the Operations inbox transport while leaving v2 unchanged for older clients.
-- Pages seek by full-precision update instant + ID and cap both row count and serialized message bytes.
create index if not exists whatsapp_messages_shop_update_cursor_idx
  on public.whatsapp_messages(shop_id,updated_at,id);

create function public.get_tux_whatsapp_inbox_page_v1(
  p_shop_id uuid,p_cursor text default null,p_page_timestamp timestamptz default null,
  p_page_id uuid default null,p_include_metadata boolean default true
) returns jsonb language sql stable security definer
set search_path=pg_catalog,public,private as $$
  with candidates as materialized (
    select m.* from public.whatsapp_messages m
    where m.shop_id=p_shop_id
      and (p_cursor is null or m.updated_at > p_cursor::timestamptz)
      and ((p_page_timestamp is null and p_page_id is null) or
           (p_page_timestamp is not null and p_page_id is not null and (m.updated_at,m.id) > (p_page_timestamp,p_page_id)))
    order by m.updated_at,m.id limit 2001
  ), payloads as materialized (
    select message.updated_at,message.id,message.created_at,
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
        ) as item
    from candidates message
    left join public.whatsapp_media_objects media
      on media.shop_id=message.shop_id and media.media_key=message.media_ref
  ), sized as (
    select *,row_number() over(order by updated_at,id) as position,
      sum(octet_length(item::text)+2) over(order by updated_at,id) as running_bytes
    from payloads
  ), returned as materialized (
    select * from sized where position<=2000 and (running_bytes<=1400000 or position=1)
  ), metadata as (
    -- v2 with an infinite cursor provides authoritative metadata without history.
    select case when p_include_metadata then public.get_tux_whatsapp_inbox_v2(p_shop_id,'infinity')
      else jsonb_build_object('conversations','[]'::jsonb,'quickReplies','[]'::jsonb,'orderLinks','[]'::jsonb) end as value
  )
  select metadata.value || jsonb_build_object(
    'messages',coalesce((select jsonb_agg(item order by created_at,id) from returned),'[]'::jsonb),
    'cursorThrough', case when (select count(*) from candidates)=(select count(*) from returned) then statement_timestamp() else null end,
    'nextPage', case when (select count(*) from candidates)>(select count(*) from returned) then (
      select updated_at::text || '|' || id::text from returned order by updated_at desc,id desc limit 1
    ) else null end
  ) from metadata;
$$;
revoke all on function public.get_tux_whatsapp_inbox_page_v1(uuid,text,timestamptz,uuid,boolean)
  from public,anon,authenticated;
grant execute on function public.get_tux_whatsapp_inbox_page_v1(uuid,text,timestamptz,uuid,boolean)
  to service_role;
