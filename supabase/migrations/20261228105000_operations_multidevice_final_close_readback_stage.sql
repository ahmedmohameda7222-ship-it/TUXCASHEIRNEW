-- Canonical final-close readback for the designated writer. This is read-only
-- and available for a retired epoch after lost ACK. Never adopt another device.
begin;
create function private.tux_ops_primary_final_close_outcome_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;w private.operations_multidevice_writer_epochs%rowtype;o private.operations_multidevice_close_outcomes%rowtype;day public.business_days%rowtype;r public.reconciliations%rowtype;lines jsonb;sessions jsonb;
begin
 select shop_id into s from public.devices where id=p_device and auth_user_id=p_auth;
 if s is null then raise exception 'TUX_MULTIDEVICE_DEVICE_NOT_AUTHORIZED';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||s::text,0));
 perform 1 from public.devices d join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id join public.shops sh on sh.id=d.shop_id where d.id=p_device and d.shop_id=s and d.auth_user_id=p_auth and d.active and m.role='OPERATIONS_DEVICE' and m.active and sh.active and sh.lifecycle_state='ACTIVE' for share of d,m,sh;
 if not found then raise exception 'TUX_MULTIDEVICE_DEVICE_NOT_AUTHORIZED';end if;
 select * into w from private.operations_multidevice_writer_epochs where shop_id=s and business_day_id=p_day and epoch=p_epoch and writer_device_id=p_device for share;
 if w.epoch is null then raise exception 'TUX_MULTIDEVICE_WRITER_STALE';end if;
 select * into o from private.operations_multidevice_close_outcomes where shop_id=s and business_day_id=p_day and epoch=p_epoch;
 if o.command_id is null then return null;end if;
 select * into day from public.business_days where shop_id=s and id=p_day;
 select * into r from public.reconciliations where shop_id=s and business_day_id=p_day and id=o.reconciliation_id;
 if w.state<>'JOURNAL_VERIFIED' or w.retired_at is null or w.seal_id<>o.seal_id or w.local_fence_id is null or day.status<>'CLOSED' or day.ended_by_worker_id<>o.worker_id or r.id is null or r.created_by_worker_id<>o.worker_id or r.created_at<>day.ended_at or exists(select 1 from public.worker_sessions where shop_id=s and business_day_id=p_day and ended_at is null) or private.tux_ops_protocol_journal_digest_v1(s,p_day,p_epoch,w.sealed_highwater) is distinct from w.sealed_digest then raise exception 'TUX_MULTIDEVICE_CLOSE_OUTCOME_INCOMPLETE';end if;
 select coalesce(jsonb_agg(jsonb_build_object('paymentMethod',jsonb_build_object('id',payment_method_id,'label',payment_method_label_snapshot,'logicType',logic_type_snapshot),'expectedMinor',expected_minor,'actualMinor',actual_minor,'differenceMinor',difference_minor,'varianceReason',variance_reason) order by payment_method_id),'[]') into lines from public.reconciliation_lines where shop_id=s and reconciliation_id=r.id;
 if jsonb_array_length(lines)=0 then raise exception 'TUX_MULTIDEVICE_CLOSE_OUTCOME_INCOMPLETE';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'shopId',shop_id,'businessDayId',business_day_id,'workerId',worker_id,'startedAt',started_at,'endedAt',ended_at) order by id),'[]') into sessions from public.worker_sessions where shop_id=s and business_day_id=p_day;
 return jsonb_build_object('state','CLOSED','shopId',s,'businessDayId',p_day,'writerDeviceId',p_device,'writerEpoch',p_epoch,'activationId',w.activation_id,'sealId',w.seal_id,'localFenceId',w.local_fence_id,'highwater',w.sealed_highwater,'journalDigest',w.sealed_digest,'endedAt',day.ended_at,'endedByWorkerId',day.ended_by_worker_id,'lastAllocatedDisplayOrderNo',day.last_allocated_display_order_no,'reconciliation',jsonb_build_object('id',r.id,'shopId',s,'businessDayId',p_day,'createdByWorkerId',r.created_by_worker_id,'createdAt',r.created_at,'lines',lines),'sessions',sessions);
end $$;
revoke all on function private.tux_ops_primary_final_close_outcome_v1(uuid,uuid,uuid,bigint) from public,anon,authenticated,service_role;
create function public.tux_ops_managed_primary_close_readback_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint) returns jsonb
language sql security definer set search_path=pg_catalog,public,private as $$ select private.tux_ops_primary_final_close_outcome_v1(p_auth,p_device,p_day,p_epoch) $$;
revoke all on function public.tux_ops_managed_primary_close_readback_v1(uuid,uuid,uuid,bigint) from public,anon,authenticated;
grant execute on function public.tux_ops_managed_primary_close_readback_v1(uuid,uuid,uuid,bigint) to service_role;
commit;
