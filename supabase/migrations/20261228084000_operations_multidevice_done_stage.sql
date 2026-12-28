-- Private secondary first collection for modern unpaid online pickup only.
-- No client-selected tender override, POS/delivery/redo, route, grant or activation.
begin;
create function private.tux_ops_assert_collection_admissible_v1(
 p_shop uuid,p_day uuid,p_order uuid,p_revision bigint,p_config integer
) returns public.orders language plpgsql set search_path=pg_catalog,public,private as $$
declare o public.orders%rowtype; version integer;
begin
 -- Serialize with existing catalog/settings publication. Ordinary day lock
 -- is already held by every caller; no concurrent change can pass unnoticed.
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop::text,0));
 select max(c.version) into version from public.operations_configuration_snapshots c where c.shop_id=p_shop;
 if p_config is null or p_config<=0 or version is distinct from p_config then raise exception 'TUX_MULTIDEVICE_STALE_CONFIGURATION';end if;
 select * into o from public.orders where shop_id=p_shop and business_day_id=p_day and id=p_order for update;
 if o.id is null or o.operational_revision is distinct from p_revision then raise exception 'TUX_MULTIDEVICE_STALE_ORDER_REVISION';end if;
 if o.source<>'ONLINE' or o.order_type_behavior_snapshot<>'TAKE_AWAY' or o.status<>'ACTIVE'
 or o.snapshot_json#>>'{lifecycle,readyForPickupAt}' is null
 or jsonb_typeof(o.snapshot_json->'onlinePaymentIntent') is distinct from 'object'
 or o.snapshot_json->'onlinePaymentSettlement' is not null
 or o.snapshot_json->'payments' is distinct from '[]'::jsonb
 or exists(select 1 from public.payments where shop_id=p_shop and order_id=o.id)
 then raise exception 'TUX_MULTIDEVICE_COLLECTION_INVALID';end if;
 return o;
end $$;

create function private.tux_ops_presence_enqueue_done_v1(
 p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_command uuid,p_order uuid,p_revision bigint,p_configuration integer
) returns jsonb language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype;
begin
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 if p_command is null or p_order is null or p_revision is null or p_revision<0 or p_revision>=9007199254740991 or p_configuration is null or p_configuration<1
 then raise exception 'TUX_MULTIDEVICE_COMMAND_INVALID';end if;
 -- Existing command retry is evaluated by exact original input/actor, even
 -- after its successful collection changed status and revision.
 if not exists(select 1 from private.operations_multidevice_commands where shop_id=p.shop_id and business_day_id=p_day and command_id=p_command)
 then perform private.tux_ops_assert_collection_admissible_v1(p.shop_id,p_day,p_order,p_revision,p_configuration);end if;
 return private.tux_ops_protocol_enqueue_v1(p_auth,p_device,p_day,p_presence,p_command,'MARK_DONE',jsonb_build_object('orderId',p_order),p_revision,p_configuration);
end $$;

-- Existing Ready-only consumer remains unchanged. This generalized typed
-- claim may be attached only after both Ready and Done handlers are available.
create function private.tux_ops_claim_settlement_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint)
returns jsonb language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype;
 c private.operations_multidevice_commands%rowtype; reply jsonb; authorized boolean; rejection text;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if w.state='JOURNAL_VERIFIED' then return null;end if;
 select * into c from private.operations_multidevice_commands
 where shop_id=s and business_day_id=p_day and epoch=p_epoch and state in ('CLAIMED','QUEUED')
 order by case when state='CLAIMED' then 0 else 1 end,admission_no limit 1 for update;
 if c.command_id is null then return null;end if;
 if c.command_kind not in ('READY_FOR_PICKUP','MARK_DONE') then raise exception 'TUX_MULTIDEVICE_TYPED_HANDLER_UNAVAILABLE';end if;
 if c.state='CLAIMED' then
  return private.tux_ops_protocol_claim_next_v1(p_auth,p_device,p_day,p_epoch);
 end if;
 select true into authorized from private.operations_multidevice_presence pr
 join public.workers worker on worker.id=pr.worker_id and worker.shop_id=pr.shop_id
 join public.worker_sessions ws on ws.id=pr.worker_session_id and ws.worker_id=pr.worker_id and ws.shop_id=pr.shop_id and ws.business_day_id=pr.business_day_id
 join public.devices d on d.id=pr.device_id and d.shop_id=pr.shop_id
 join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id and m.role='OPERATIONS_DEVICE'
 where pr.id=c.requester_presence_id and pr.shop_id=s and pr.business_day_id=p_day and pr.worker_id=c.requester_worker_id and pr.device_id=c.requester_device_id
 and pr.revoked_at is null and pr.expires_at>clock_timestamp() and pr.proof_digest is not null and pr.credential_digest is not null
 and worker.active and d.active and m.active and ws.ended_at is null
 and encode(sha256(convert_to(worker.pin_hash,'UTF8')),'hex')=pr.credential_digest
 for share of pr,worker,ws,d,m;
 if authorized is true and c.command_kind='MARK_DONE' then
  begin
   perform private.tux_ops_assert_collection_admissible_v1(s,p_day,(c.command_input->>'orderId')::uuid,c.expected_order_revision,c.expected_configuration_version);
  exception when raise_exception then
   rejection:=case sqlerrm when 'TUX_MULTIDEVICE_STALE_CONFIGURATION' then 'STALE_CONFIGURATION' when 'TUX_MULTIDEVICE_STALE_ORDER_REVISION' then 'STALE_ORDER_REVISION' when 'TUX_MULTIDEVICE_COLLECTION_INVALID' then 'VALIDATION_FAILED' else null end;
   if rejection is null then raise;end if;
  end;
 end if;
 reply:=private.tux_ops_protocol_claim_next_v1(p_auth,p_device,p_day,p_epoch);
 if reply->>'commandId' is distinct from c.command_id::text then raise exception 'TUX_MULTIDEVICE_COMMAND_STATE_INVALID';end if;
 if authorized is distinct from true then
  perform private.tux_ops_protocol_reject_command_v1(p_auth,p_device,p_day,p_epoch,c.command_id,'WORKER_NOT_AUTHORIZED');
  return null;
 end if;
 if rejection is not null then
  perform private.tux_ops_protocol_reject_command_v1(p_auth,p_device,p_day,p_epoch,c.command_id,rejection);
  return null;
 end if;
 return reply;
end $$;

create function private.tux_ops_assert_requested_tender_v1(
 p_shop uuid,p_config integer,p_old jsonb,p_new jsonb
) returns void language plpgsql set search_path=pg_catalog,public,private as $$
declare intent jsonb:=p_old->'onlinePaymentIntent'; allocations jsonb:=intent->'paymentAllocations';
 parts jsonb:=p_new->'payments'; methods jsonb; allocation jsonb; part jsonb; logic text; expected_method text; matches integer; amount bigint;
begin
 if p_new->'onlinePaymentIntent' is distinct from intent or jsonb_typeof(allocations) is distinct from 'array' or jsonb_typeof(parts) is distinct from 'array'
 then raise exception 'TUX_MULTIDEVICE_TENDER_MISMATCH';end if;
 if jsonb_array_length(allocations) not between 1 and 2 or jsonb_array_length(parts)<>jsonb_array_length(allocations)
 then raise exception 'TUX_MULTIDEVICE_TENDER_MISMATCH';end if;
 select bundle_json#>'{snapshot,paymentMethods}' into methods from public.operations_configuration_snapshots where shop_id=p_shop and version=p_config;
 if jsonb_typeof(methods) is distinct from 'array' then raise exception 'TUX_MULTIDEVICE_TENDER_MISMATCH';end if;
 for allocation in select value from jsonb_array_elements(allocations) loop
  logic:=case allocation->>'method' when 'CASH' then 'CASH' when 'INSTAPAY' then 'DIGITAL' else null end;
  begin amount:=(allocation->>'amountMinor')::bigint;exception when others then raise exception 'TUX_MULTIDEVICE_TENDER_MISMATCH';end;
  if logic is null or amount is null or amount<=0 then raise exception 'TUX_MULTIDEVICE_TENDER_MISMATCH';end if;
  select count(*),min(m->>'id') into matches,expected_method from jsonb_array_elements(methods) m
  where m->>'logicType'=logic and m->>'active'='true' and coalesce(m->>'channel','BOTH') in ('BOTH','ONLINE')
  and (logic='CASH' or coalesce(upper(btrim(m->>'integrationReference')),upper(regexp_replace(m->>'displayName','\s+','','g')))='INSTAPAY');
  if matches<>1 or expected_method is null then raise exception 'TUX_MULTIDEVICE_TENDER_MISMATCH';end if;
  select count(*) into matches from jsonb_array_elements(parts) p where p#>>'{method,logicType}'=logic;
  if matches<>1 then raise exception 'TUX_MULTIDEVICE_TENDER_MISMATCH';end if;
  select p into part from jsonb_array_elements(parts) p where p#>>'{method,logicType}'=logic;
  if part#>>'{method,id}' is distinct from expected_method or part->>'allocatedMinor' is distinct from amount::text
  or (logic='CASH' and (part->>'receivedMinor' is distinct from amount::text or part->>'changeMinor' is distinct from '0'))
  or (logic='DIGITAL' and (part->>'receivedMinor' is not null or part->>'changeMinor' is not null))
  then raise exception 'TUX_MULTIDEVICE_TENDER_MISMATCH';end if;
 end loop;
end $$;

create function private.tux_ops_materialize_done_v1(
 p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_envelope jsonb,p_digest text,p_plan jsonb
) returns text language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype; c private.operations_multidevice_commands%rowtype;
 o public.orders%rowtype; v_command_id uuid; v_event_id uuid; seq bigint; result text; final_order jsonb:=p_envelope#>'{payload,order}';
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if jsonb_typeof(p_envelope) is distinct from 'object' or jsonb_typeof(p_plan) is distinct from 'object'
 or p_digest is null or p_digest!~'^[0-9a-f]{64}$'
 or p_envelope->>'writerProtocolVersion' is distinct from '1' or p_envelope->>'writerEpoch' is distinct from p_epoch::text
 or p_envelope->>'writerDeviceId' is distinct from p_device::text or p_envelope->>'shopId' is distinct from s::text
 or p_envelope->>'businessDayId' is distinct from p_day::text or p_envelope->>'eventType' is distinct from 'ORDER_MARKED_DONE'
 or p_envelope->>'aggregateType' is distinct from 'ORDER' or p_envelope#>>'{payload,eventType}' is distinct from 'ORDER_MARKED_DONE'
 then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 begin
  v_command_id:=(p_envelope->>'secondaryCommandId')::uuid;v_event_id:=(p_envelope->>'eventId')::uuid;seq:=(p_envelope->>'writerSequence')::bigint;
 exception when invalid_text_representation or numeric_value_out_of_range then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end;
 if v_command_id is null or v_event_id is null or seq is null or seq not between 1 and 1000000 then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 select * into c from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=v_command_id for update;
 if c.command_id is null or c.state not in ('CLAIMED','ACKNOWLEDGED') or c.command_kind<>'MARK_DONE' or c.expected_configuration_version is null
 or c.command_input is distinct from jsonb_build_object('orderId',p_envelope->>'aggregateId')
 or final_order->>'id' is distinct from c.command_input->>'orderId'
 or final_order#>>'{onlinePaymentSettlement,workerId}' is distinct from c.requester_worker_id::text
 or final_order#>>'{onlinePaymentSettlement,settledAt}' is distinct from p_envelope#>>'{payload,transition,at}'
 or p_envelope#>>'{payload,transition,workerId}' is distinct from c.requester_worker_id::text
 or p_envelope#>>'{payload,transition,revision}' is distinct from (c.expected_order_revision+1)::text
 or not exists(select 1 from private.operations_multidevice_presence pr where pr.id=c.requester_presence_id and pr.shop_id=s and pr.business_day_id=p_day and pr.device_id=c.requester_device_id and pr.worker_id=c.requester_worker_id and pr.proof_digest is not null and pr.credential_digest is not null)
 then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;
 if c.state='ACKNOWLEDGED' then
  if c.receipt_ids is distinct from array[v_event_id] then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;
  -- exact immutable replay remains possible after configuration changes.
 else
  if w.state='JOURNAL_VERIFIED' then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
  o:=private.tux_ops_assert_collection_admissible_v1(s,p_day,(c.command_input->>'orderId')::uuid,c.expected_order_revision,c.expected_configuration_version);
  perform private.tux_ops_assert_requested_tender_v1(s,c.expected_configuration_version,o.snapshot_json,final_order);
 end if;
 result:=private.ingest_tux_operations_materialization_with_day_fence_v1(p_auth,p_device,p_envelope,p_digest,p_plan,false);
 if result not in ('APPLIED','REPLAY') then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 perform private.tux_ops_protocol_register_receipt_v1(p_auth,p_device,p_day,p_epoch,seq,v_event_id);
 return private.tux_ops_protocol_ack_command_v1(p_auth,p_device,p_day,p_epoch,v_command_id,array[v_event_id]);
end $$;
revoke all on function private.tux_ops_assert_collection_admissible_v1(uuid,uuid,uuid,bigint,integer),
 private.tux_ops_presence_enqueue_done_v1(uuid,uuid,uuid,uuid,text,uuid,uuid,bigint,integer),
 private.tux_ops_claim_settlement_v1(uuid,uuid,uuid,bigint),
 private.tux_ops_assert_requested_tender_v1(uuid,integer,jsonb,jsonb),
 private.tux_ops_materialize_done_v1(uuid,uuid,uuid,bigint,jsonb,text,jsonb)
 from public,anon,authenticated,service_role;
commit;
