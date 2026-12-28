-- Disposable fixture for private authenticated presence, no hosted data.
begin;
do $test$
declare
 s uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); a2 uuid:=gen_random_uuid();
 d uuid:=gen_random_uuid(); d2 uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid();
 p uuid:=gen_random_uuid(); p2 uuid:=gen_random_uuid(); p3 uuid:=gen_random_uuid(); cmd uuid:=gen_random_uuid(); ord uuid:=gen_random_uuid();
 h text:=encode(sha256(convert_to('fixture-hash','UTF8')),'hex');
 proof text:=repeat('a',64); proof2 text:=repeat('b',64); reply jsonb; second jsonb; err text; epoch bigint; next_cmd uuid:=gen_random_uuid();
begin
 insert into public.businesses(id,name) values(b,'Presence QA');
 insert into public.shops(id,name) values(s,'Presence QA');
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into auth.users(id) values(a),(a2);
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values
 (gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true),(gen_random_uuid(),s,a2,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'Primary',a,true),(d2,s,'Phone',a2,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'Test worker','fixture-hash',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values(bd,s,'OPEN',now()-interval '10 minutes',w);
 epoch:=(private.tux_ops_protocol_claim_writer_v1(a,d,bd,gen_random_uuid())->>'epoch')::bigint;
 reply:=private.tux_ops_presence_login_v1(a,d,bd,w,h,p,proof);
 second:=private.tux_ops_presence_login_v1(a2,d2,bd,w,h,p2,proof2);
 if reply->>'workerSessionId' is distinct from second->>'workerSessionId'
 or (select count(*) from public.worker_sessions where business_day_id=bd and worker_id=w)<>1 then raise exception 'Duplicated attendance';end if;
 if private.tux_ops_presence_login_v1(a,d,bd,w,h,p,proof) is distinct from reply then raise exception 'Lost login reply not replayable';end if;
 begin perform private.tux_ops_presence_login_v1(a,d,bd,w,h,p,proof2);raise exception 'Expected changed proof denial';
 exception when others then get stacked diagnostics err=MESSAGE_TEXT;if err<>'TUX_MULTIDEVICE_PRESENCE_CONFLICT' then raise;end if;end;
 begin perform private.tux_ops_presence_heartbeat_v1(a,d,bd,p,proof2);raise exception 'Expected stolen id denial';
 exception when others then get stacked diagnostics err=MESSAGE_TEXT;if err<>'TUX_MULTIDEVICE_PRESENCE_INVALID' then raise;end if;end;
 begin perform private.tux_ops_presence_heartbeat_v1(a,d,bd,p2,proof2);raise exception 'Expected foreign device denial';
 exception when others then get stacked diagnostics err=MESSAGE_TEXT;if err<>'TUX_MULTIDEVICE_PRESENCE_INVALID' then raise;end if;end;
 if private.tux_ops_presence_enqueue_ready_v1(a2,d2,bd,p2,proof2,cmd,ord,2)->>'state'<>'QUEUED' then raise exception 'Typed READY command not queued';end if;
 if private.tux_ops_presence_command_status_v1(a2,d2,bd,p2,proof2,cmd)->>'state'<>'QUEUED' then raise exception 'Own command unavailable';end if;
 begin perform private.tux_ops_presence_command_status_v1(a,d,bd,p,proof,cmd);raise exception 'Expected cross-device status denial';
 exception when others then get stacked diagnostics err=MESSAGE_TEXT;if err<>'TUX_MULTIDEVICE_COMMAND_NOT_FOUND' then raise;end if;end;
 perform private.tux_ops_presence_disconnect_v1(a2,d2,bd,p2,proof2);
 if exists(select 1 from public.worker_sessions where business_day_id=bd and ended_at is not null) then raise exception 'Disconnect closed payroll';end if;
 perform private.tux_ops_presence_heartbeat_v1(a,d,bd,p,proof);
 begin perform private.tux_ops_presence_enqueue_ready_v1(a2,d2,bd,p2,proof2,gen_random_uuid(),ord,2);raise exception 'Expected revoked device denial';
 exception when others then get stacked diagnostics err=MESSAGE_TEXT;if err<>'TUX_MULTIDEVICE_PRESENCE_INVALID' then raise;end if;end;

 -- Device disconnected *before* first claim: reject without domain materialization.
 if private.tux_ops_claim_ready_only_v1(a,d,bd,epoch) is not null then raise exception 'Revoked first claim returned work';end if;
 if (select state from private.operations_multidevice_commands where command_id=cmd)<>'REJECTED' then raise exception 'Revoked first admission not rejected';end if;
 perform private.tux_ops_presence_login_v1(a2,d2,bd,w,h,p3,proof2);
 perform private.tux_ops_presence_enqueue_ready_v1(a2,d2,bd,p3,proof2,next_cmd,ord,2);
 reply:=private.tux_ops_claim_ready_only_v1(a,d,bd,epoch);
 if reply->>'commandId' is distinct from next_cmd::text then raise exception 'Verified Ready command not claimed';end if;
 -- Already-claimed immutable work must remain recoverable after credential rotation.
 update public.workers set pin_hash='new-fixture-hash' where id=w;
 if private.tux_ops_claim_ready_only_v1(a,d,bd,epoch) is distinct from reply then raise exception 'Claimed recovery lost after credential rotation';end if;
 if has_function_privilege('service_role','private.tux_ops_claim_ready_only_v1(uuid,uuid,uuid,bigint)','execute') then raise exception 'Stage exposed';end if;
end $test$;
select 'PASS authenticated typed claim, revoked before claim rejected, already claimed immutable work retained';
rollback;
