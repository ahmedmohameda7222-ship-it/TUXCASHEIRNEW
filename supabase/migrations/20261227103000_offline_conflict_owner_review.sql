-- Immutable rejected Operations facts and Owner review. No receipt is invented.
create table private.operations_offline_conflicts (
 id uuid primary key, shop_id uuid not null references public.shops(id), device_id uuid not null references public.devices(id), auth_user_id uuid not null,
 order_id uuid not null, business_day_id uuid not null,
 kind text not null check(kind in ('STOCK_SHORTAGE','LIFECYCLE_CONFLICT')),
 original_envelope jsonb not null, original_plan jsonb not null, original_hash text not null check(original_hash ~ '^[0-9a-f]{64}$'),
 canonical_status text, canonical_revision bigint, detected_at timestamptz not null default now(),
 status text not null default 'AWAITING_EVIDENCE' check(status in ('AWAITING_EVIDENCE','UNRESOLVED','RESOLVED')),
 local_status text, local_revision bigint, display_order_no bigint,total_minor bigint,
 owner_employee_id uuid references public.business_employees(id), decision text,resolution_note text,command_id uuid,command_fingerprint text,resolved_at timestamptz,canonical_resolution jsonb,
 unique(shop_id,command_id)
);
create index operations_offline_conflicts_shop_open_idx on private.operations_offline_conflicts(shop_id,detected_at,id) where status<>'RESOLVED';
create table private.operations_offline_conflict_events (
 conflict_id uuid not null references private.operations_offline_conflicts(id),event_id uuid not null,revision bigint not null check(revision>=0),
 envelope jsonb not null,plan jsonb not null,payload_hash text not null check(payload_hash ~ '^[0-9a-f]{64}$'),primary key(conflict_id,event_id),unique(conflict_id,revision)
);
create table private.operations_offline_count_allocations (
 conflict_id uuid not null references private.operations_offline_conflicts(id),original_movement_id uuid not null references public.inventory_movements(id),
 compensation_movement_id uuid not null unique references public.inventory_movements(id),quantity_micros bigint not null check(quantity_micros>0),
 primary key(conflict_id,original_movement_id)
);
create index operations_offline_count_allocations_original_idx on private.operations_offline_count_allocations(original_movement_id);
create table private.operations_offline_day_adjustments (
 conflict_id uuid primary key references private.operations_offline_conflicts(id),shop_id uuid not null references public.shops(id),original_business_day_id uuid not null,
 original_order_id uuid not null references public.orders(id),owner_employee_id uuid not null references public.business_employees(id),
 total_minor bigint not null,payment_movement_ids uuid[] not null,original_reconciliation_id uuid references public.reconciliations(id),
 original_reconciliation_snapshot jsonb,original_financial_snapshot jsonb,recorded_at timestamptz not null default now(),
 foreign key(shop_id,original_business_day_id) references public.business_days(shop_id,id)
);
create index operations_offline_day_adjustments_day_idx on private.operations_offline_day_adjustments(shop_id,original_business_day_id);
revoke all on private.operations_offline_conflicts,private.operations_offline_conflict_events,private.operations_offline_count_allocations,private.operations_offline_day_adjustments from public,anon,authenticated,service_role;

create function private.offline_conflict_device_v1(p_auth uuid,p_device uuid,p_shop uuid) returns boolean language sql stable security definer set search_path=pg_catalog,public,private as $$
 select exists(select 1 from public.devices d join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id
 where d.id=p_device and d.shop_id=p_shop and d.auth_user_id=p_auth and d.active and m.active and m.role='OPERATIONS_DEVICE')
$$;
create function private.offline_conflict_owner_v1(p_employee uuid,p_shop uuid) returns uuid language sql stable security definer set search_path=pg_catalog,public,private as $$
 select a.business_id from public.resolve_admin_authorization_v1(p_employee,p_shop,'finance.view') a
 join public.business_employees e on e.id=p_employee and e.business_id=a.business_id and e.active and e.role='OWNER' where a.authorized
$$;
revoke all on function private.offline_conflict_device_v1(uuid,uuid,uuid),private.offline_conflict_owner_v1(uuid,uuid) from public,anon,authenticated,service_role;

-- Called only after real ingestion returns a typed rejection; Edge validates every envelope and plan.
create function public.record_tux_operations_offline_conflict_v1(p_auth_user_id uuid,p_device_id uuid,p_envelope jsonb,p_payload_sha256 text,p_plan jsonb,p_kind text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare s uuid:=(p_envelope->>'shopId')::uuid; ev uuid:=(p_envelope->>'eventId')::uuid; o uuid:=(p_envelope#>>'{payload,order,id}')::uuid; bd uuid:=(p_envelope->>'businessDayId')::uuid;
 c private.operations_offline_conflicts%rowtype; canonical public.orders%rowtype;
begin
 if not private.offline_conflict_device_v1(p_auth_user_id,p_device_id,s) then raise exception 'TUX_DEVICE_NOT_AUTHORIZED';end if;
 if s is null or ev is null or o is null or bd is null or p_envelope->>'aggregateType' is distinct from 'ORDER' or p_envelope->>'aggregateId' is distinct from o::text
 or p_plan->>'eventId' is distinct from ev::text or p_plan->>'shopId' is distinct from s::text or coalesce(p_payload_sha256,'') !~ '^[0-9a-f]{64}$'
 or (p_kind='STOCK_SHORTAGE' and p_envelope->>'eventType' is distinct from 'ORDER_PLACED')
 or (p_kind='LIFECYCLE_CONFLICT' and p_envelope->>'eventType' not in ('ORDER_MARKED_DONE','ORDER_DONE_UNDONE','ORDER_CANCELLED','ORDER_DISPATCHED','DELIVERY_RETURNED'))
 or p_kind not in ('STOCK_SHORTAGE','LIFECYCLE_CONFLICT') then raise exception 'TUX_SYNC_PROTOCOL_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('offline-conflict:'||ev::text,0));
 select * into c from private.operations_offline_conflicts where id=ev;
 if found then
  if c.shop_id<>s or c.device_id<>p_device_id or c.auth_user_id<>p_auth_user_id or c.original_hash<>p_payload_sha256 or c.original_envelope<>p_envelope or c.original_plan<>p_plan or c.kind<>p_kind then raise exception 'TUX_PROTOCOL_CONFLICT';end if;
  return jsonb_build_object('ok',true,'conflictId',ev);
 end if;
 select * into canonical from public.orders where id=o and shop_id=s;
 insert into private.operations_offline_conflicts(id,shop_id,device_id,auth_user_id,order_id,business_day_id,kind,original_envelope,original_plan,original_hash,canonical_status,canonical_revision,display_order_no,total_minor)
 values(ev,s,p_device_id,p_auth_user_id,o,bd,p_kind,p_envelope,p_plan,p_payload_sha256,canonical.status,canonical.operational_revision,(p_envelope#>>'{payload,order,displayOrderNo}')::bigint,(p_envelope#>>'{payload,order,totalMinor}')::bigint);
 return jsonb_build_object('ok',true,'conflictId',ev);
end $$;
revoke all on function public.record_tux_operations_offline_conflict_v1(uuid,uuid,jsonb,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.record_tux_operations_offline_conflict_v1(uuid,uuid,jsonb,text,jsonb,text) to service_role;

create function private.offline_conflict_movement_matches_v1(p_m public.inventory_movements,p_origin jsonb,p_shop uuid,p_order uuid)
returns boolean language sql immutable set search_path=pg_catalog,public,private as $$
 select p_m.shop_id=p_shop and p_m.order_id=p_order
 and p_m.inventory_item_id::text is not distinct from p_origin->>'itemId'
 and p_m.business_day_id::text is not distinct from p_origin->>'businessDayId'
 and p_m.movement_type is not distinct from p_origin->>'movementType'
 and p_m.quantity_delta_micros=(p_origin->>'quantityDeltaMicros')::bigint
 and p_m.reserved_delta_micros=coalesce((p_origin->>'reservedDeltaMicros')::bigint,0)
 and p_m.compensates_movement_id::text is not distinct from p_origin->>'compensatesMovementId'
 and p_m.worker_id::text is not distinct from p_origin->>'workerId'
 and p_m.idempotency_key is not distinct from p_origin->>'idempotencyKey'
 and p_m.created_at=(p_origin->>'createdAt')::timestamptz
$$;
revoke all on function private.offline_conflict_movement_matches_v1(public.inventory_movements,jsonb,uuid,uuid) from public,anon,authenticated,service_role;

-- Terminal can submit only its own already rejected evidence, never resolve.
create function public.report_tux_operations_offline_conflict_v1(p_auth_user_id uuid,p_device_id uuid,p_conflict_id uuid,p_events jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare c private.operations_offline_conflicts%rowtype; x jsonb; env jsonb; pl jsonb; h text; ev uuid; rev bigint;
 prior private.operations_offline_conflict_events%rowtype; n bigint; minrev bigint; maxrev bigint; final jsonb; acks jsonb;
begin
 select * into c from private.operations_offline_conflicts where id=p_conflict_id for update;
 if not found or c.device_id<>p_device_id or c.auth_user_id<>p_auth_user_id or not private.offline_conflict_device_v1(p_auth_user_id,p_device_id,c.shop_id) then raise exception 'TUX_DEVICE_NOT_AUTHORIZED';end if;
 if jsonb_typeof(p_events) is distinct from 'array' or jsonb_array_length(p_events) not between 1 and 50 then raise exception 'TUX_SYNC_PROTOCOL_INVALID';end if;
 for x in select value from jsonb_array_elements(p_events) loop
  env:=x->'envelope';pl:=x->'plan';h:=x->>'payloadSha256';ev:=(env->>'eventId')::uuid;
  rev:=case when env->>'eventType'='ORDER_PLACED' then 0 else (env#>>'{payload,transition,revision}')::bigint end;
  if ev is null or rev is null or rev<0 or coalesce(h,'') !~ '^[0-9a-f]{64}$'
  or env->>'shopId' is distinct from c.shop_id::text or env->>'businessDayId' is distinct from c.business_day_id::text
  or env->>'aggregateType' is distinct from 'ORDER' or env->>'aggregateId' is distinct from c.order_id::text or env#>>'{payload,order,id}' is distinct from c.order_id::text
  or pl->>'eventId' is distinct from ev::text or pl->>'shopId' is distinct from c.shop_id::text
  or env->>'eventType' not in ('ORDER_PLACED','ORDER_MARKED_DONE','ORDER_DONE_UNDONE','ORDER_CANCELLED','ORDER_DISPATCHED','DELIVERY_RETURNED')
  then raise exception 'TUX_SYNC_PROTOCOL_INVALID';end if;
  if ev=c.id and (h<>c.original_hash or env<>c.original_envelope or pl<>c.original_plan) then raise exception 'TUX_PROTOCOL_CONFLICT';end if;
  select * into prior from private.operations_offline_conflict_events where conflict_id=c.id and (event_id=ev or revision=rev);
  if found then
   if prior.event_id<>ev or prior.revision<>rev or prior.payload_hash<>h or prior.envelope<>env or prior.plan<>pl then raise exception 'TUX_PROTOCOL_CONFLICT';end if;
  elsif c.status='RESOLVED' then raise exception 'TUX_PROTOCOL_CONFLICT';
  else insert into private.operations_offline_conflict_events values(c.id,ev,rev,env,pl,h);end if;
 end loop;
 select count(*),min(revision),max(revision) into n,minrev,maxrev from private.operations_offline_conflict_events where conflict_id=c.id;
 select envelope into final from private.operations_offline_conflict_events where conflict_id=c.id and revision=maxrev;
 if c.status<>'RESOLVED' and n=maxrev-minrev+1 and (c.kind='LIFECYCLE_CONFLICT' or minrev=0) and exists(select 1 from private.operations_offline_conflict_events where conflict_id=c.id and event_id=c.id) then
  update private.operations_offline_conflicts set status='UNRESOLVED',local_status=final#>>'{payload,order,status}',local_revision=maxrev where id=c.id returning * into c;
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('eventId',event_id,'payloadSha256',payload_hash,'accepted',exists(
  select 1 from public.operations_sync_event_receipts r where r.event_id=f.event_id and r.shop_id=c.shop_id and r.payload_sha256=f.payload_hash),
   'canonicalMovementIds',coalesce((select jsonb_agg(m.id order by m.id) from public.inventory_movements m
     join lateral jsonb_array_elements(coalesce(f.envelope#>'{payload,inventoryMovements}','[]'::jsonb)) original on original->>'id'=m.id::text
     where private.offline_conflict_movement_matches_v1(m,original,c.shop_id,c.order_id)),'[]'::jsonb),
   'movementConflict',exists(select 1 from public.inventory_movements m
     join lateral jsonb_array_elements(coalesce(f.envelope#>'{payload,inventoryMovements}','[]'::jsonb)) original on original->>'id'=m.id::text
     where not coalesce(private.offline_conflict_movement_matches_v1(m,original,c.shop_id,c.order_id),false))) order by revision),'[]'::jsonb) into acks
 from private.operations_offline_conflict_events f where conflict_id=c.id;
 return jsonb_build_object('ok',true,'conflictId',c.id,'status',c.status,'decision',c.decision,'resolvedAt',c.resolved_at,'events',acks,'canonicalResolution',c.canonical_resolution,'ownerEmployeeId',c.owner_employee_id);
end $$;
revoke all on function public.report_tux_operations_offline_conflict_v1(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.report_tux_operations_offline_conflict_v1(uuid,uuid,uuid,jsonb) to service_role;

create function private.offline_conflict_requirements_v1(p_conflict uuid)
returns table(item_id uuid,required_micros bigint) language sql stable security definer set search_path=pg_catalog,public,private as $$
 select (m->>'itemId')::uuid,sum(case when m->>'movementType'='ORDER_RESERVATION' then (m->>'reservedDeltaMicros')::bigint else -(m->>'quantityDeltaMicros')::bigint end)::bigint
 from private.operations_offline_conflict_events f cross join lateral jsonb_array_elements(f.envelope#>'{payload,inventoryMovements}') m
 where f.conflict_id=p_conflict and f.revision=0 and m->>'movementType' in ('ORDER_RESERVATION','ORDER_CONSUMPTION') group by (m->>'itemId')::uuid
$$;
create function private.offline_conflict_count_candidates_v1(p_conflict uuid)
returns table(movement_id uuid,item_id uuid,created_at timestamptz,remaining_micros bigint,note text)
language sql stable security definer set search_path=pg_catalog,public,private as $$
 select m.id,m.inventory_item_id,m.created_at,
 (-m.quantity_delta_micros-coalesce((select sum(a.quantity_micros) from private.operations_offline_count_allocations a where a.original_movement_id=m.id),0))::bigint,m.note
 from private.operations_offline_conflicts c join private.offline_conflict_requirements_v1(c.id) q on true
 join public.inventory_movements m on m.shop_id=c.shop_id and m.inventory_item_id=q.item_id
 where c.id=p_conflict and m.movement_type in ('ADMIN_ADJUSTMENT','STOCKTAKE_ADJUSTMENT') and m.source_kind='ADMIN'
 and m.quantity_delta_micros<0 and m.reserved_delta_micros=0 and m.compensates_movement_id is null and not m.emergency_negative_override
 and m.created_at>=(c.original_envelope#>>'{payload,order,createdAt}')::timestamptz
 and -m.quantity_delta_micros>coalesce((select sum(a.quantity_micros) from private.operations_offline_count_allocations a where a.original_movement_id=m.id),0)
$$;
revoke all on function private.offline_conflict_requirements_v1(uuid),private.offline_conflict_count_candidates_v1(uuid) from public,anon,authenticated,service_role;

create function public.read_admin_offline_conflicts_v1(p_actor_employee_id uuid,p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare b uuid:=private.offline_conflict_owner_v1(p_actor_employee_id,p_shop_id); result jsonb;
begin
 if b is null then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 select coalesce(jsonb_agg(jsonb_build_object(
 'id',c.id,'kind',c.kind,'status',c.status,'orderId',c.order_id,'businessDayId',c.business_day_id,'businessDayDate',(d.started_at at time zone 'Africa/Cairo')::date,
 'displayOrderNo',c.display_order_no,'localStatus',c.local_status,'localRevision',c.local_revision,'canonicalStatus',o.status,'totalMinor',c.total_minor,'detectedAt',c.detected_at,'dayClosed',coalesce(d.status='CLOSED',false),'resolvedAt',c.resolved_at,
 'reason',case when c.kind='STOCK_SHORTAGE' then 'Offline inventory movement was rejected by canonical available stock.' else 'Local and canonical lifecycle actions conflict.' end,
 'availableDecisions',case
 when c.status='UNRESOLVED' and c.kind='STOCK_SHORTAGE' and c.local_status='DONE' and o.id is null
 and not exists(select 1 from private.operations_offline_conflict_events e where e.conflict_id=c.id and e.envelope->>'eventType' not in ('ORDER_PLACED','ORDER_DISPATCHED','ORDER_MARKED_DONE'))
 then jsonb_build_array('CONFIRM_LOCAL_SALE','CONFIRM_LOCAL_SALE_FROM_COUNT')
 when c.status='UNRESOLVED' and c.kind='LIFECYCLE_CONFLICT'
 and not exists(select 1 from private.operations_offline_conflict_events evidence_row where evidence_row.conflict_id=c.id and evidence_row.envelope#>'{payload,deliveryFailedExpense}' is not null and evidence_row.envelope#>'{payload,deliveryFailedExpense}'<>'null'::jsonb)
 and o.id is not null and o.operational_revision is not distinct from c.canonical_revision and o.status is not distinct from c.canonical_status then jsonb_build_array('CONFIRM_CANONICAL')
 else '[]'::jsonb end,
 'inventoryRequirements',coalesce((select jsonb_agg(jsonb_build_object('inventoryItemId',q.item_id,'itemName',i.name,'unitLabel',i.unit_label,'requiredMicros',q.required_micros,
 'candidates',coalesce((select jsonb_agg(jsonb_build_object('movementId',k.movement_id,'createdAt',k.created_at,'remainingMicros',k.remaining_micros,'note',k.note) order by k.created_at desc,k.movement_id)
 from private.offline_conflict_count_candidates_v1(c.id) k where k.item_id=q.item_id),'[]'::jsonb))) from private.offline_conflict_requirements_v1(c.id) q join public.inventory_items i on i.id=q.item_id and i.shop_id=c.shop_id),'[]'::jsonb)
 ) order by c.detected_at,c.id),'[]'::jsonb) into result
 from private.operations_offline_conflicts c left join public.business_days d on d.id=c.business_day_id and d.shop_id=c.shop_id
 left join public.orders o on o.id=c.order_id and o.shop_id=c.shop_id where c.shop_id=p_shop_id and c.status='UNRESOLVED';
 return jsonb_build_object('ok',true,'conflicts',result);
end $$;
revoke all on function public.read_admin_offline_conflicts_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.read_admin_offline_conflicts_v1(uuid,uuid) to service_role;

create function public.resolve_admin_offline_conflict_v1(p_actor_employee_id uuid,p_shop_id uuid,p_conflict_id uuid,p_command_id uuid,p_decision text,p_note text,p_count_allocations jsonb default '[]'::jsonb,p_expected_local_revision bigint default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private,extensions as $$
declare b uuid:=private.offline_conflict_owner_v1(p_actor_employee_id,p_shop_id); c private.operations_offline_conflicts%rowtype;
 prior private.operations_offline_conflicts%rowtype; canonical public.orders%rowtype; d public.business_days%rowtype; f private.operations_offline_conflict_events%rowtype; req record; candidate record; x jsonb;
 review_note text:=btrim(coalesce(p_note,'')); fp text; canonical_projection jsonb; canonical_event public.order_status_events%rowtype; amount bigint; compensation uuid; result text; payments uuid[]; recognition_total bigint; snapshot jsonb; rec_id uuid; rec_snapshot jsonb;
begin
 if b is null then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 if length(review_note) not between 1 and 500 then return jsonb_build_object('ok',false,'code','invalid_resolution_note');end if;
 if p_command_id is null or p_decision is null or p_decision not in ('CONFIRM_LOCAL_SALE','CONFIRM_LOCAL_SALE_FROM_COUNT','CONFIRM_CANONICAL') then return jsonb_build_object('ok',false,'code','decision_not_available');end if;
 if jsonb_typeof(p_count_allocations) is distinct from 'array' then return jsonb_build_object('ok',false,'code','invalid_count_allocation');end if;
 fp:=encode(extensions.digest(convert_to(jsonb_build_array(p_conflict_id,p_decision,review_note,p_count_allocations,p_expected_local_revision)::text,'UTF8'),'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('offline-resolution-command:'||p_shop_id::text||':'||p_command_id::text,0));
 select * into prior from private.operations_offline_conflicts where shop_id=p_shop_id and command_id=p_command_id;
 if found then
  if prior.command_fingerprint=fp and prior.owner_employee_id=p_actor_employee_id then return jsonb_build_object('ok',true,'conflictId',prior.id,'idempotentReplay',true);end if;
  return jsonb_build_object('ok',false,'code','command_id_conflict');
 end if;
 select * into c from private.operations_offline_conflicts where id=p_conflict_id and shop_id=p_shop_id for update;
 if not found then return jsonb_build_object('ok',false,'code','conflict_not_found');end if;
 if c.status='RESOLVED' then return jsonb_build_object('ok',false,'code','conflict_already_resolved');end if;
 if c.status<>'UNRESOLVED' then return jsonb_build_object('ok',false,'code','evidence_not_ready');end if;
 if p_expected_local_revision is null or p_expected_local_revision is distinct from c.local_revision then return jsonb_build_object('ok',false,'code','evidence_changed');end if;
 -- Preserve lock order used by ordinary receiver: receipts then order then ingredient/day.
 for f in select * from private.operations_offline_conflict_events where conflict_id=c.id order by event_id loop
  perform pg_advisory_xact_lock(hashtextextended('receipt:'||p_shop_id::text||':'||f.event_id::text,0));
 end loop;
 perform pg_advisory_xact_lock(hashtextextended('aggregate:'||p_shop_id::text||':ORDER:'||c.order_id::text,0));
 select * into canonical from public.orders where id=c.order_id and shop_id=p_shop_id for update;
 if p_decision='CONFIRM_CANONICAL' then
  if c.kind<>'LIFECYCLE_CONFLICT' or canonical.id is null or jsonb_array_length(p_count_allocations)<>0
  or exists(select 1 from private.operations_offline_conflict_events evidence_row where evidence_row.conflict_id=c.id and evidence_row.envelope#>'{payload,deliveryFailedExpense}' is not null and evidence_row.envelope#>'{payload,deliveryFailedExpense}'<>'null'::jsonb) then return jsonb_build_object('ok',false,'code','decision_not_available');end if;
  if canonical.status is distinct from c.canonical_status or canonical.operational_revision is distinct from c.canonical_revision then return jsonb_build_object('ok',false,'code','canonical_state_changed');end if;
  if exists(select 1 from private.operations_offline_conflict_events evidence_row
      cross join lateral jsonb_array_elements(coalesce(evidence_row.envelope#>'{payload,inventoryMovements}','[]'::jsonb)) original
      join public.inventory_movements m on m.id=(original->>'id')::uuid
      where evidence_row.conflict_id=c.id and not coalesce(private.offline_conflict_movement_matches_v1(m,original,c.shop_id,c.order_id),false)) then
    return jsonb_build_object('ok',false,'code','canonical_state_changed');
  end if;
  select * into canonical_event from public.order_status_events
  where shop_id=p_shop_id and order_id=c.order_id and operational_revision=canonical.operational_revision order by created_at desc,id desc limit 1;
  if not found then return jsonb_build_object('ok',false,'code','reconciliation_required');end if;
  canonical_projection:=jsonb_build_object('status',canonical.status,'revision',canonical.operational_revision,'dispatchedAt',canonical.dispatched_at,'doneAt',canonical.done_at,
  'cancellation',case when canonical.status='CANCELLED' then jsonb_build_object('at',canonical.cancelled_at,'workerId',canonical.cancelled_by_worker_id,'workerName',coalesce(canonical.cancelled_by_worker_name_snapshot,'Admin'),
  'adminEmployeeId',canonical.cancelled_by_admin_employee_id,'foodPrepared',canonical.cancellation_food_prepared,'stockRestored',canonical.cancellation_stock_restored,'reason',canonical.cancellation_reason,'note',canonical_event.note) else null end,
  'returned',case when canonical.status='RETURNED' then jsonb_build_object('at',canonical.returned_at,'workerId',canonical.returned_by_worker_id,'workerName',canonical.returned_by_worker_name_snapshot,'reason',canonical.return_reason,'note',canonical_event.note) else null end);

 else
  if c.kind<>'STOCK_SHORTAGE' or c.local_status<>'DONE' or canonical.id is not null
  or exists(select 1 from private.operations_offline_conflict_events e where e.conflict_id=c.id and e.envelope->>'eventType' not in ('ORDER_PLACED','ORDER_DISPATCHED','ORDER_MARKED_DONE'))
  then return jsonb_build_object('ok',false,'code','decision_not_available');end if;
  if not private.offline_conflict_device_v1(c.auth_user_id,c.device_id,p_shop_id) then return jsonb_build_object('ok',false,'code','canonical_state_changed');end if;
  perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||p_shop_id::text,0));
  for req in select * from private.offline_conflict_requirements_v1(c.id) order by item_id loop
   perform pg_advisory_xact_lock(hashtextextended('tux-inventory:'||p_shop_id::text||':'||req.item_id::text,0));
  end loop;
  select * into d from public.business_days where id=c.business_day_id and shop_id=p_shop_id for update;
  if not found then return jsonb_build_object('ok',false,'code','reconciliation_required');end if;
  if d.status='CLOSED' then
   select r.id,jsonb_build_object('reconciliation',to_jsonb(r),'lines',(select coalesce(jsonb_agg(to_jsonb(l) order by l.payment_method_id),'[]'::jsonb) from public.reconciliation_lines l where l.reconciliation_id=r.id)) into rec_id,rec_snapshot
   from public.reconciliations r where r.business_day_id=d.id and r.shop_id=p_shop_id;
   select z.snapshot into snapshot from public.end_day_financial_snapshots z where z.business_day_id=d.id and z.shop_id=p_shop_id;
   if rec_id is null then return jsonb_build_object('ok',false,'code','reconciliation_required');end if;
  end if;
  begin
   if p_decision='CONFIRM_LOCAL_SALE_FROM_COUNT' then
    if jsonb_array_length(p_count_allocations)=0 or jsonb_array_length(p_count_allocations)>100 or exists(select 1 from jsonb_array_elements(p_count_allocations) a group by a->>'movementId' having count(*)>1)
    then raise exception 'invalid_count_allocation';end if;
    for x in select value from jsonb_array_elements(p_count_allocations) loop
     amount:=(x->>'quantityMicros')::bigint;
     if amount is null or amount<=0 then raise exception 'invalid_count_allocation';end if;
     select * into candidate from private.offline_conflict_count_candidates_v1(c.id) k where k.movement_id=(x->>'movementId')::uuid;
     if not found or amount>candidate.remaining_micros then raise exception 'count_allocation_conflict';end if;
     compensation:=gen_random_uuid();
     insert into public.inventory_movements(id,shop_id,inventory_item_id,movement_type,quantity_delta_micros,reserved_delta_micros,admin_employee_id,source_kind,command_id,idempotency_key,compensates_movement_id,note,created_at)
     values(compensation,p_shop_id,candidate.item_id,'ADMIN_ADJUSTMENT',amount,0,p_actor_employee_id,'ADMIN',p_command_id::text,'offline-count-reclassify:'||c.id::text||':'||candidate.movement_id::text,candidate.movement_id,review_note,now());
     insert into private.operations_offline_count_allocations values(c.id,candidate.movement_id,compensation,amount);
    end loop;
    if exists(select 1 from private.offline_conflict_requirements_v1(c.id) q where q.required_micros is distinct from
     (select sum(a.quantity_micros)::bigint from private.operations_offline_count_allocations a join public.inventory_movements i on i.id=a.original_movement_id where a.conflict_id=c.id and i.inventory_item_id=q.item_id))
    then raise exception 'invalid_count_allocation';end if;
   elsif jsonb_array_length(p_count_allocations)<>0 then raise exception 'invalid_count_allocation';end if;
   for f in select * from private.operations_offline_conflict_events where conflict_id=c.id order by revision loop
    result:=public.ingest_tux_operations_materialization_v1(c.auth_user_id,c.device_id,f.envelope,f.payload_hash,f.plan);
    if result not in ('APPLIED','REPLAY') then raise exception 'canonical_state_changed';end if;
   end loop;
   select * into canonical from public.orders where id=c.order_id and shop_id=p_shop_id;
   if canonical.status<>'DONE' or canonical.total_minor is distinct from c.total_minor then raise exception 'canonical_state_changed';end if;
   select coalesce(array_agg(fm.id order by fm.id),'{}'::uuid[]),coalesce(sum(fm.amount_minor),0) into payments,recognition_total
   from public.finance_movements fm join public.payments p on p.shop_id=fm.shop_id and p.id::text=fm.source_id and fm.source_kind='PAYMENT' and fm.source_effect='SALE'
   where p.shop_id=p_shop_id and p.order_id=c.order_id;
   if recognition_total is distinct from canonical.total_minor then raise exception 'payment_mapping_required';end if;
   if d.status='CLOSED' then
    insert into private.operations_offline_day_adjustments(conflict_id,shop_id,original_business_day_id,original_order_id,owner_employee_id,total_minor,payment_movement_ids,original_reconciliation_id,original_reconciliation_snapshot,original_financial_snapshot)
    values(c.id,p_shop_id,d.id,c.order_id,p_actor_employee_id,canonical.total_minor,payments,rec_id,rec_snapshot,snapshot);
   end if;
  exception when invalid_text_representation or numeric_value_out_of_range then return jsonb_build_object('ok',false,'code','invalid_count_allocation');
  when others then
   if sqlerrm='TUX_INVENTORY_INSUFFICIENT_STOCK' then return jsonb_build_object('ok',false,'code','stock_reconciliation_required');end if;
   if sqlerrm in ('invalid_count_allocation','count_allocation_conflict','canonical_state_changed','payment_mapping_required') then return jsonb_build_object('ok',false,'code',sqlerrm);end if;
   raise;
  end;
 end if;
 update private.operations_offline_conflicts set status='RESOLVED',owner_employee_id=p_actor_employee_id,decision=p_decision,resolution_note=review_note,command_id=p_command_id,command_fingerprint=fp,resolved_at=now(),canonical_resolution=canonical_projection where id=c.id;
 return jsonb_build_object('ok',true,'conflictId',c.id,'idempotentReplay',false);
end $$;
revoke all on function public.resolve_admin_offline_conflict_v1(uuid,uuid,uuid,uuid,text,text,jsonb,bigint) from public,anon,authenticated;
grant execute on function public.resolve_admin_offline_conflict_v1(uuid,uuid,uuid,uuid,text,text,jsonb,bigint) to service_role;

create function public.read_admin_offline_day_adjustments_v1(p_actor_employee_id uuid,p_shop_id uuid,p_business_day_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare b uuid:=private.offline_conflict_owner_v1(p_actor_employee_id,p_shop_id); result jsonb;
begin
 if b is null then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 select coalesce(jsonb_agg(jsonb_build_object('conflictId',a.conflict_id,'orderId',a.original_order_id,'totalMinor',a.total_minor,'recordedAt',a.recorded_at,'ownerEmployeeId',a.owner_employee_id) order by a.recorded_at,a.conflict_id),'[]'::jsonb)
 into result from private.operations_offline_day_adjustments a where a.shop_id=p_shop_id and a.original_business_day_id=p_business_day_id;
 return jsonb_build_object('ok',true,'adjustments',result);
end $$;
revoke all on function public.read_admin_offline_day_adjustments_v1(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.read_admin_offline_day_adjustments_v1(uuid,uuid,uuid) to service_role;

create function public.read_admin_offline_day_adjustments_for_days_v1(p_actor_employee_id uuid,p_shop_id uuid,p_business_day_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare b uuid:=private.offline_conflict_owner_v1(p_actor_employee_id,p_shop_id); result jsonb;
begin
 if b is null then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 if p_business_day_ids is null or cardinality(p_business_day_ids)>367 or
 exists(select 1 from unnest(p_business_day_ids) id where id is null or not exists(select 1 from public.business_days d where d.id=id and d.shop_id=p_shop_id))
 then return jsonb_build_object('ok',false,'code','invalid_business_day_ids');end if;
 select coalesce(jsonb_object_agg(day_id::text,adjustments),'{}'::jsonb) into result from (
  select day_id,coalesce((select jsonb_agg(jsonb_build_object('conflictId',a.conflict_id,'orderId',a.original_order_id,'orderNo',o.display_order_no,'totalMinor',a.total_minor,'recordedAt',a.recorded_at,'ownerEmployeeId',a.owner_employee_id,'ownerDisplayName',e.display_name) order by a.recorded_at,a.conflict_id)
  from private.operations_offline_day_adjustments a join public.orders o on o.id=a.original_order_id and o.shop_id=a.shop_id
  join public.business_employees e on e.id=a.owner_employee_id and e.business_id=b
  where a.shop_id=p_shop_id and a.original_business_day_id=day_id),'[]'::jsonb) adjustments
  from (select distinct unnest(p_business_day_ids) day_id) ids
 ) grouped;
 return jsonb_build_object('ok',true,'byDay',result);
end $$;
revoke all on function public.read_admin_offline_day_adjustments_for_days_v1(uuid,uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.read_admin_offline_day_adjustments_for_days_v1(uuid,uuid,uuid[]) to service_role;

-- A single stable RPC gives the Daily Close and related late-sale adjustments
-- one statement snapshot. Existing non-Owner finance read remains authorized.
create function public.read_admin_daily_close_with_offline_adjustments_v1(p_actor_employee_id uuid,p_shop_id uuid,p_start_date date,p_end_date date)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare close_data jsonb; late_data jsonb; day_ids uuid[];
begin
 close_data:=public.finance_daily_close_v1(p_actor_employee_id,p_shop_id,p_start_date,p_end_date);
 if close_data->>'ok' is distinct from 'true' then return jsonb_build_object('close',close_data,'late',jsonb_build_object('ok',false,'code','invalid_business_day_ids'));end if;
 select coalesce(array_agg((d->>'businessDayId')::uuid),'{}'::uuid[]) into day_ids
 from jsonb_array_elements(close_data->'days') d where d->>'businessDayStatus'='CLOSED';
 late_data:=public.read_admin_offline_day_adjustments_for_days_v1(p_actor_employee_id,p_shop_id,day_ids);
 return jsonb_build_object('close',close_data,'late',late_data);
end $$;
revoke all on function public.read_admin_daily_close_with_offline_adjustments_v1(uuid,uuid,date,date) from public,anon,authenticated;
grant execute on function public.read_admin_daily_close_with_offline_adjustments_v1(uuid,uuid,date,date) to service_role;
