-- Disposable native PostgreSQL fixture only; no hosted data or activation.
begin;
do $test$
declare s uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); owner_id uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); a2 uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); d2 uuid:=gen_random_uuid(); worker uuid:=gen_random_uuid(); day_id uuid:=gen_random_uuid(); act uuid:=gen_random_uuid(); grant_id uuid:=gen_random_uuid(); grant2 uuid:=gen_random_uuid(); token text:=repeat('a',43); digest text:=encode(sha256(convert_to(token,'UTF8')),'hex'); expiry timestamptz:=clock_timestamp()+interval '10 minutes'; prepared jsonb; claimed jsonb; result jsonb; epoch bigint; binding uuid; start_at timestamptz:=clock_timestamp()-interval '2 days'; hydration uuid:=gen_random_uuid(); genesis text; method uuid:=gen_random_uuid(); cfg jsonb; session_id uuid:=gen_random_uuid(); stock_proof uuid:=gen_random_uuid(); command_id uuid:=gen_random_uuid(); seal uuid:=gen_random_uuid(); local_fence uuid:=gen_random_uuid(); rec_counts jsonb; final_result jsonb; preview_digest text;
begin
 insert into public.businesses(id,name) values(b,'Enrollment recovery QA');insert into public.shops(id,name) values(s,'Enrollment recovery QA');insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into auth.users(id) values(owner_id),(a),(a2);insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,owner_id,'OWNER',true),(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true),(gen_random_uuid(),s,a2,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'Primary',a,true),(d2,s,'TUX Operations Desktop',a2,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(worker,s,'QA Worker','fixture-hash',true);
 begin perform private.tux_ops_prepare_primary_enrollment_v1(a2,s,d,a,grant_id,digest,expiry);raise exception 'Worker self-approved enrollment';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_ENROLLMENT_OWNER_REQUIRED' then raise;end if;end;
 prepared:=private.tux_ops_prepare_primary_enrollment_v1(owner_id,s,d,a,grant_id,digest,expiry);
 if prepared->>'state'<>'PREAPPROVED' or private.tux_ops_prepare_primary_enrollment_v1(owner_id,s,d,a,grant_id,digest,expiry)<>prepared or exists(select 1 from private.operations_multidevice_primary_bindings where shop_id=s) then raise exception 'Grant preparation must not bind or activate';end if;
 -- A second candidate may be separately preapproved before first claim; it may never take over.
 perform private.tux_ops_prepare_primary_enrollment_v1(owner_id,s,d2,a2,grant2,digest,expiry);
 begin perform private.tux_ops_claim_primary_enrollment_v1(a2,d2,grant_id,token);raise exception 'Wrong device claimed grant';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_ENROLLMENT_INVALID' then raise;end if;end;
 begin perform private.tux_ops_claim_primary_enrollment_v1(a,d,grant_id,repeat('b',43));raise exception 'Wrong token claimed grant';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_ENROLLMENT_INVALID' then raise;end if;end;
 claimed:=private.tux_ops_claim_primary_enrollment_v1(a,d,grant_id,token);binding:=(claimed->>'bindingId')::uuid;
 if claimed->>'state'<>'BOUND' or private.tux_ops_claim_primary_enrollment_v1(a,d,grant_id,token)<>claimed or (select count(*) from private.operations_multidevice_primary_bindings where shop_id=s)<>1 then raise exception 'Enrollment retry duplicated binding';end if;
 begin perform private.tux_ops_claim_primary_enrollment_v1(a2,d2,grant2,token);raise exception 'Second device took over';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_ENROLLMENT_EXISTING_AUTHORITY' then raise;end if;end;
 if exists(select 1 from private.operations_multidevice_gateway_capabilities where shop_id=s) or exists(select 1 from public.business_days where shop_id=s) then raise exception 'Enrollment enabled day';end if;
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(method,s,'Cash','CASH',true,true,0);
 cfg:=jsonb_build_object('snapshot',jsonb_build_object('paymentMethods',jsonb_build_array(jsonb_build_object('id',method,'logicType','CASH','active',true,'requiresReconciliation',true))));
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json) values(s,1,cfg);
 -- Fixture simulates a prepared day from two days ago without modifying clock or closing it.
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values(day_id,s,'OPEN',start_at,worker,0);
 epoch:=(private.tux_ops_protocol_claim_writer_v1(a,d,day_id,act)->>'epoch')::bigint;
 insert into private.operations_multidevice_open_intents(shop_id,business_day_id,epoch,activation_id,binding_id,device_id,worker_id,credential_digest,configuration_version,started_at) values(s,day_id,epoch,act,binding,d,worker,encode(sha256(convert_to('fixture-hash','UTF8')),'hex'),1,start_at);
 result:=private.tux_ops_read_prepared_recovery_v1(a,d,act,day_id);if result->>'state'<>'HYDRATION_REQUIRED' then raise exception 'Missing hydration not detected: %',result;end if;
 genesis:=private.tux_ops_protocol_journal_digest_v1(s,day_id,epoch,0);
 perform private.tux_ops_ack_primary_hydration_v1(a,d,act,hydration,genesis);
 result:=private.tux_ops_read_prepared_recovery_v1(a,d,act,day_id);
 if result->>'state'<>'PREPARED_EMPTY_RECONCILIATION_REQUIRED' or result->>'genesisDigest'<>genesis or result->>'requiredHighwater'<>'0' or result->'methods'->0->>'expectedMinor'<>'0' or result->>'fingerprint'!~'^[0-9a-f]{64}$' or private.tux_ops_read_prepared_recovery_v1(a,d,act,day_id)<>result then raise exception 'Empty recovery preview invalid: %',result;end if;
 if (select status from public.business_days where id=day_id)<>'OPEN' or exists(select 1 from public.reconciliations where business_day_id=day_id) then raise exception 'Preview silently closed/settled day';end if;
 begin perform private.tux_ops_read_prepared_recovery_v1(a2,d2,act,day_id);raise exception 'Unbound phone previewed';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_PRIMARY_BINDING_REQUIRED' then raise;end if;end;
 begin perform private.tux_ops_read_prepared_recovery_v1(a,d,gen_random_uuid(),day_id);raise exception 'Foreign activation previewed';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_OPEN_CONFLICT' then raise;end if;end;
 preview_digest:=result->>'fingerprint';rec_counts:=jsonb_build_array(jsonb_build_object('paymentMethodId',method,'actualMinor',0));
 begin perform private.tux_ops_finalize_prepared_empty_recovery_v1(a,d,day_id,act,worker,encode(sha256(convert_to('fixture-hash','UTF8')),'hex'),command_id,preview_digest,seal,local_fence,1,genesis,true,rec_counts);raise exception 'Nonzero local journal accepted';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_PREPARED_RECOVERY_INVALID' then raise;end if;end;
 begin perform private.tux_ops_finalize_prepared_empty_recovery_v1(a,d,day_id,act,worker,encode(sha256(convert_to('fixture-hash','UTF8')),'hex'),command_id,preview_digest,seal,local_fence,0,genesis,true,'[]');raise exception 'Missing count accepted';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_CLOSE_COUNTS_INVALID' then raise;end if;end;
 if exists(select 1 from public.reconciliations where business_day_id=day_id) or exists(select 1 from private.operations_multidevice_prepared_recovery_context) then raise exception 'Failed close leaked financial/context records';end if;
 -- A subtransaction proves the complete sessionless close and exact lost reply,
 -- then rolls back fixture-only so the earlier attendance-review branch is exercised.
 begin
  final_result:=private.tux_ops_finalize_prepared_empty_recovery_v1(a,d,day_id,act,worker,encode(sha256(convert_to('fixture-hash','UTF8')),'hex'),command_id,preview_digest,seal,local_fence,0,genesis,true,rec_counts);
  if final_result->>'state'<>'CLOSED' or final_result->'sessions'<>'[]'::jsonb or final_result->'reconciliation'->'lines'->0->>'actualMinor'<>'0' or private.tux_ops_prepared_final_close_outcome_v1(a,d,day_id,epoch)<>final_result or private.tux_ops_finalize_prepared_empty_recovery_v1(a,d,day_id,act,worker,encode(sha256(convert_to('fixture-hash','UTF8')),'hex'),command_id,preview_digest,seal,local_fence,0,genesis,true,rec_counts)<>final_result or exists(select 1 from public.worker_sessions where business_day_id=day_id) or (select status from public.business_days where id=day_id)<>'CLOSED' or (select count(*) from public.reconciliations where business_day_id=day_id)<>1 or exists(select 1 from private.operations_multidevice_prepared_recovery_context) then raise exception 'Sessionless exact final close invalid: %',final_result;end if;
  begin perform private.tux_ops_finalize_prepared_empty_recovery_v1(a,d,day_id,act,worker,encode(sha256(convert_to('fixture-hash','UTF8')),'hex'),gen_random_uuid(),preview_digest,seal,local_fence,0,genesis,true,rec_counts);raise exception 'Changed close replay accepted';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_PREPARED_RECOVERY_REPLAY_CONFLICT' then raise;end if;end;
  raise exception 'FIXTURE_ROLLBACK_SUCCESS';
 exception when raise_exception then if sqlerrm<>'FIXTURE_ROLLBACK_SUCCESS' then raise;end if;end;
 -- A prior canonical attendance is not zero-work proof. Simulate exact pre-cutoff attendance.
 insert into private.operations_multidevice_stock_baselines(shop_id,business_day_id,epoch,activation_id,proof_id,watermark,movement_count,item_count,digest) values(s,day_id,epoch,act,stock_proof,0,0,0,repeat('b',64));
 perform set_config('tux.prepared_initial_attendance_context',jsonb_build_object('shopId',s,'dayId',day_id,'workerId',worker,'sessionId',session_id,'deviceId',d,'startedAt',start_at)::text,true);
 insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,device_id,started_at) values(session_id,s,day_id,worker,d,start_at);
 perform set_config('tux.prepared_initial_attendance_context','',true);
 insert into private.operations_multidevice_attendance(shop_id,business_day_id,worker_id,worker_session_id) values(s,day_id,worker,session_id);
 insert into private.operations_multidevice_initial_attendance(shop_id,business_day_id,epoch,activation_id,worker_id,worker_session_id,stock_proof_id,configuration_version,started_at) values(s,day_id,epoch,act,worker,session_id,stock_proof,1,start_at);
 result:=private.tux_ops_read_prepared_recovery_v1(a,d,act,day_id);if result->>'state'<>'ATTENDANCE_REVIEW_REQUIRED' or result->>'workerSessionId'<>session_id::text or exists(select 1 from public.worker_sessions where id=session_id and ended_at is not null) then raise exception 'Prepared attendance silently ended: %',result;end if;
 insert into private.operations_multidevice_gateway_capabilities(shop_id,business_day_id,epoch,revoked_at) values(s,day_id,epoch,clock_timestamp());
 if private.tux_ops_read_prepared_recovery_v1(a,d,act,day_id)->>'state'<>'ACTIVE_WORKFLOW_REQUIRED' then raise exception 'Revoked activation mistaken for never-active day';end if;
 if has_function_privilege('service_role','private.tux_ops_claim_primary_enrollment_v1(uuid,uuid,uuid,text)','execute') or has_function_privilege('authenticated','private.tux_ops_read_prepared_recovery_v1(uuid,uuid,uuid,uuid)','execute') then raise exception 'Private staged endpoint exposed';end if;
end $test$;
select 'PASS owner preapproval, scoped exact installer enrollment, explicit sessionless recovery reconciliation/close/replay; no invented wage or automatic close';
rollback;
