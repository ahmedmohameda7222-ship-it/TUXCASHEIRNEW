-- Disposable staged attendance authorization; capability here is fixture-only.
begin;
do $test$
declare s uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); a2 uuid:=gen_random_uuid(); a3 uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); d2 uuid:=gen_random_uuid(); d3 uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); w2 uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); p2 uuid:=gen_random_uuid(); p3 uuid:=gen_random_uuid(); h text:=encode(sha256(convert_to('fixture-hash','UTF8')),'hex'); h2 text:=encode(sha256(convert_to('other-fixture-hash','UTF8')),'hex'); proof text:=repeat('a',64);proof2 text:=repeat('b',64);proof3 text:=repeat('c',64); reply jsonb; second jsonb; result jsonb; epoch bigint;
begin
 insert into public.businesses(id,name) values(b,'Typed attendance QA');insert into public.shops(id,name) values(s,'Typed attendance QA');insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into auth.users(id) values(a),(a2),(a3);insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true),(gen_random_uuid(),s,a2,'OPERATIONS_DEVICE',true),(gen_random_uuid(),s,a3,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'Primary',a,true),(d2,s,'Phone',a2,true),(d3,s,'Phone 2',a3,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'Test worker','fixture-hash',true),(w2,s,'Other worker','other-fixture-hash',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values(bd,s,'OPEN',clock_timestamp(),w);
 epoch:=(private.tux_ops_protocol_claim_writer_v1(a,d,bd,gen_random_uuid())->>'epoch')::bigint;
 -- Existing canonical worker session is seeded via legacy private fixture.
 reply:=private.tux_ops_presence_login_v1(a,d,bd,w,h,p,proof);
 begin perform private.tux_ops_managed_attendance_admit_existing_v1(a2,d2,bd,w,h,p2,proof2);raise exception 'Disabled gate admitted';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_GATEWAY_DISABLED' then raise;end if;end;
 insert into private.operations_multidevice_gateway_capabilities(shop_id,business_day_id,epoch) values(s,bd,epoch);
 second:=private.tux_ops_managed_attendance_admit_existing_v1(a2,d2,bd,w,h,p2,proof2);
 if second->>'state'<>'ATTACH_EXISTING' or second->>'workerSessionId'<>reply->>'workerSessionId' or private.tux_ops_managed_attendance_admit_existing_v1(a2,d2,bd,w,h,p2,proof2)<>second or (select count(*) from public.worker_sessions where business_day_id=bd)<>1 then raise exception 'Secondary attachment duplicated attendance';end if;
 if private.tux_ops_managed_attendance_admit_existing_v1(a2,d2,bd,w,h,gen_random_uuid(),proof2)->>'state'<>'PRESENCE_SWITCH_REQUIRED' then raise exception 'Duplicate live device presence accepted';end if;
 if private.tux_ops_managed_attendance_admit_existing_v1(a3,d3,bd,w2,h2,p3,proof3)->>'state'<>'PRIMARY_TRANSITION_REQUIRED' or (select count(*) from public.worker_sessions where business_day_id=bd)<>1 then raise exception 'New secondary worker created wage directly';end if;
 result:=private.tux_ops_managed_attendance_transition_plan_v1(a,d,bd,p,proof,'SWITCH_WORKER',w2,h2);
 if result->>'state'<>'PRIMARY_TRANSITION_REQUIRED' or result->>'previousDisposition'<>'PRESERVE' or result->>'workerId'<>w2::text then raise exception 'Switch would end other device wages: %',result;end if;
 if private.tux_ops_managed_attendance_transition_plan_v1(a,d,bd,p,proof,'END_SHIFT',null,null)->>'state'<>'DISCONNECT_ONLY' then raise exception 'Same worker other device permitted wage end';end if;
 -- Mere expiry cannot prove remote command/presence departure.
 update private.operations_multidevice_presence set created_at=clock_timestamp()-interval '16 minutes',expires_at=clock_timestamp()-interval '1 minute' where id=p2;
 if private.tux_ops_managed_attendance_transition_plan_v1(a,d,bd,p,proof,'END_SHIFT',null,null)->>'state'<>'WAIT_FOR_PRESENCE_CONFIRMATION' then raise exception 'Expiry treated as shift proof';end if;
 perform private.tux_ops_managed_attendance_disconnect_v1(a2,d2,bd,p2,proof2);
 if private.tux_ops_managed_attendance_transition_plan_v1(a,d,bd,p,proof,'END_SHIFT',null,null)->>'state'<>'END_DAY_REQUIRED' then raise exception 'Last active worker ended without End Day';end if;
 -- Separate canonical existing worker and live device, fixture only.
 perform private.tux_ops_presence_login_v1(a3,d3,bd,w2,h2,p3,proof3);
 if private.tux_ops_managed_attendance_transition_plan_v1(a,d,bd,p,proof,'END_SHIFT',null,null)->>'state'<>'PRIMARY_TRANSITION_REQUIRED' or exists(select 1 from public.worker_sessions where business_day_id=bd and ended_at is not null) then raise exception 'End Shift planner mutated wages';end if;
 if has_function_privilege('authenticated','private.tux_ops_managed_attendance_admit_existing_v1(uuid,uuid,uuid,uuid,text,uuid,text)','execute') or has_function_privilege('service_role','private.tux_ops_managed_attendance_transition_plan_v1(uuid,uuid,uuid,uuid,text,text,uuid,text)','execute') then raise exception 'Private attendance API exposed';end if;
end $test$;
select 'PASS typed primary/secondary attendance attach, no duplicate wages, explicit disconnect, expiry and transition planning';
rollback;
