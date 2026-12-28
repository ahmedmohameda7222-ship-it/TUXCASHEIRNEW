-- Exact stock ledger proof after canonical inventory convergence. No ability
-- to activate prepared openings. A changed canonical baseline requires sync.
begin;
create table private.operations_multidevice_stock_baselines (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,proof_id uuid primary key,
 activation_id uuid not null,watermark bigint not null,movement_count bigint not null,item_count bigint not null,
 digest text not null check(digest~'^[0-9a-f]{64}$'),recorded_at timestamptz not null default clock_timestamp(),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_open_intents(shop_id,business_day_id,epoch) on delete restrict
);
alter table private.operations_multidevice_stock_baselines enable row level security;
revoke all on private.operations_multidevice_stock_baselines from public,anon,authenticated,service_role;
create function private.tux_ops_stock_field_v1(v text) returns text language sql immutable set search_path=pg_catalog as $$ select octet_length(coalesce(v,''))::text||':'||coalesce(v,'') $$;
create function private.tux_ops_stock_baseline_snapshot_v1(s uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare item uuid;wm bigint;mc bigint;ic bigint;movement_text text;item_text text;digest text;
begin
 -- Align existing catalog and per-item writer locks; also serialize cursor
 -- publication. Feed assigns only committed rows, so no lower late commit is lost.
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||s::text,0));
 for item in select id from public.inventory_items where shop_id=s order by id loop
  perform pg_advisory_xact_lock(hashtextextended('tux-inventory:'||s::text||':'||item::text,0));
 end loop;
 perform pg_advisory_xact_lock(hashtextextended('tux-inventory-feed-reader:'||s::text,0));
 if exists(select 1 from public.inventory_movement_feed where shop_id=s and delivered_sequence is null) or exists(select 1 from public.inventory_movements m where m.shop_id=s and not exists(select 1 from public.inventory_movement_feed f where f.shop_id=s and f.movement_id=m.id)) then return jsonb_build_object('state','SYNC_REQUIRED');end if;
 select coalesce(max(delivered_sequence),0) into wm from public.inventory_movement_feed where shop_id=s;
 select count(*),coalesce(string_agg(private.tux_ops_stock_field_v1(m.id::text)||private.tux_ops_stock_field_v1(m.inventory_item_id::text)||private.tux_ops_stock_field_v1(m.business_day_id::text)||private.tux_ops_stock_field_v1(m.movement_type)||private.tux_ops_stock_field_v1(m.quantity_delta_micros::text)||private.tux_ops_stock_field_v1(m.reserved_delta_micros::text)||private.tux_ops_stock_field_v1(m.worker_id::text)||private.tux_ops_stock_field_v1(m.order_id::text)||private.tux_ops_stock_field_v1(m.compensates_movement_id::text)||private.tux_ops_stock_field_v1(m.idempotency_key)||private.tux_ops_stock_field_v1(to_char(m.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))||private.tux_ops_stock_field_v1(round(m.unit_cost_minor::numeric,6)::numeric(20,6)::text),'' order by m.id),'') into mc,movement_text from public.inventory_movements m where m.shop_id=s;
 select count(*),coalesce(string_agg(private.tux_ops_stock_field_v1(i.id::text)||private.tux_ops_stock_field_v1(i.name)||private.tux_ops_stock_field_v1(i.unit_label)||private.tux_ops_stock_field_v1(i.tracking_mode)||private.tux_ops_stock_field_v1(case when i.active then '1' else '0' end)||private.tux_ops_stock_field_v1(i.low_stock_threshold_micros::text)||private.tux_ops_stock_field_v1(coalesce(c.version,0)::text)||private.tux_ops_stock_field_v1(round(c.weighted_unit_cost_minor::numeric,6)::numeric(20,6)::text),'' order by i.id),'') into ic,item_text from public.inventory_items i left join public.inventory_cost_state c on c.shop_id=i.shop_id and c.inventory_item_id=i.id where i.shop_id=s;
 digest:=encode(sha256(convert_to('TUX_MANAGED_INVENTORY_V1:'||s::text||':'||wm::text||':'||mc::text||':'||ic::text||':'||movement_text||item_text,'UTF8')),'hex');
 return jsonb_build_object('state','MATCHABLE','watermark',wm::text,'movementCount',mc,'itemCount',ic,'digest',digest);
end $$;
create function private.tux_ops_ack_stock_baseline_v1(p_auth uuid,p_device uuid,p_activation uuid,p_proof uuid,p_watermark bigint,p_movement_count bigint,p_item_count bigint,p_digest text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;r private.operations_multidevice_open_intents%rowtype;old private.operations_multidevice_stock_baselines%rowtype;snapshot jsonb;
begin
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 select * into r from private.operations_multidevice_open_intents where shop_id=b.shop_id and device_id=p_device and binding_id=b.binding_id and activation_id=p_activation for update;
 if r.activation_id is null or not exists(select 1 from private.operations_multidevice_open_hydrations where shop_id=r.shop_id and business_day_id=r.business_day_id and activation_id=r.activation_id) or p_proof is null or p_watermark is null or p_watermark<0 or p_movement_count is null or p_movement_count<0 or p_item_count is null or p_item_count<0 or p_digest is null or p_digest!~'^[0-9a-f]{64}$' then raise exception 'TUX_MULTIDEVICE_BASELINE_INVALID';end if;
 perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,r.business_day_id);perform private.tux_ops_protocol_writer_v1(b.shop_id,p_device,r.business_day_id,r.epoch);
 select * into old from private.operations_multidevice_stock_baselines where proof_id=p_proof;
 if old.proof_id is not null and (old.shop_id<>r.shop_id or old.business_day_id<>r.business_day_id or old.epoch<>r.epoch or old.activation_id<>r.activation_id or old.watermark<>p_watermark or old.movement_count<>p_movement_count or old.item_count<>p_item_count or old.digest<>p_digest) then raise exception 'TUX_MULTIDEVICE_BASELINE_CONFLICT';end if;
 snapshot:=private.tux_ops_stock_baseline_snapshot_v1(r.shop_id);
 if snapshot->>'state'<>'MATCHABLE' or snapshot->>'watermark' is distinct from p_watermark::text or snapshot->>'movementCount' is distinct from p_movement_count::text or snapshot->>'itemCount' is distinct from p_item_count::text or snapshot->>'digest' is distinct from p_digest then return jsonb_build_object('state','SYNC_REQUIRED');end if;
 if old.proof_id is null then insert into private.operations_multidevice_stock_baselines(shop_id,business_day_id,epoch,proof_id,activation_id,watermark,movement_count,item_count,digest) values(r.shop_id,r.business_day_id,r.epoch,p_proof,r.activation_id,p_watermark,p_movement_count,p_item_count,p_digest);end if;
 return jsonb_build_object('state','BASELINE_RECORDED','proofId',p_proof,'activationId',r.activation_id,'watermark',p_watermark::text,'digest',p_digest);
end $$;
revoke all on function private.tux_ops_stock_field_v1(text),private.tux_ops_stock_baseline_snapshot_v1(uuid),private.tux_ops_ack_stock_baseline_v1(uuid,uuid,uuid,uuid,bigint,bigint,bigint,text) from public,anon,authenticated,service_role;
create or replace function public.tux_ops_managed_primary_open_gateway_v1(p_auth uuid,p_device uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;a private.operations_multidevice_primary_open_attempts%rowtype;now_at timestamptz:=clock_timestamp();
begin
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 if p_action='PIN_CANDIDATES' and p_input='{}'::jsonb then
  select * into a from private.operations_multidevice_primary_open_attempts where shop_id=b.shop_id and device_id=p_device for update;
  if a.device_id is not null and a.window_started_at>now_at-interval '5 minutes' and a.attempts>=5 then raise exception 'TUX_MULTIDEVICE_OPEN_RATE_LIMIT';end if;
  insert into private.operations_multidevice_primary_open_attempts(shop_id,device_id,window_started_at,attempts) values(b.shop_id,p_device,now_at,1)
  on conflict(shop_id,device_id) do update set window_started_at=case when operations_multidevice_primary_open_attempts.window_started_at<=now_at-interval '5 minutes' then now_at else operations_multidevice_primary_open_attempts.window_started_at end,attempts=case when operations_multidevice_primary_open_attempts.window_started_at<=now_at-interval '5 minutes' then 1 else operations_multidevice_primary_open_attempts.attempts+1 end;
  return (select coalesce(jsonb_agg(jsonb_build_object('workerId',id,'pinHash',pin_hash) order by id),'[]') from public.workers where shop_id=b.shop_id and active);
 elsif p_action='PREPARE' and private.tux_ops_gateway_keys_v1(p_input,array['workerId','credentialDigest','activationId']) then
  return private.tux_ops_prepare_primary_open_v1(p_auth,p_device,(p_input->>'workerId')::uuid,p_input->>'credentialDigest',(p_input->>'activationId')::uuid);
 elsif p_action='ACK_STOCK_BASELINE' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','proofId','watermark','movementCount','itemCount','digest']) then
  return private.tux_ops_ack_stock_baseline_v1(p_auth,p_device,(p_input->>'activationId')::uuid,(p_input->>'proofId')::uuid,(p_input->>'watermark')::bigint,(p_input->>'movementCount')::bigint,(p_input->>'itemCount')::bigint,p_input->>'digest');
 elsif p_action='ACK_HYDRATION' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','hydrationId','genesisDigest']) then
  return private.tux_ops_ack_primary_hydration_v1(p_auth,p_device,(p_input->>'activationId')::uuid,(p_input->>'hydrationId')::uuid,p_input->>'genesisDigest');
 end if;
 raise exception 'TUX_MULTIDEVICE_OPEN_INVALID';
end $$;
commit;
