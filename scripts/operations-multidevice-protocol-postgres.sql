-- Disposable native PostgreSQL acceptance fixture for the private, inert protocol.
-- No existing application route can call these staged functions. Never run on hosted data.
begin;
do $test$
declare
 s uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); other_shop uuid:=gen_random_uuid(); other_business uuid:=gen_random_uuid();
 a uuid:=gen_random_uuid(); a2 uuid:=gen_random_uuid(); a3 uuid:=gen_random_uuid(); unauthorized uuid:=gen_random_uuid();
 d uuid:=gen_random_uuid(); d2 uuid:=gen_random_uuid(); d3 uuid:=gen_random_uuid(); other_device uuid:=gen_random_uuid();
 w uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid(); ws uuid:=gen_random_uuid();
 p2 uuid:=gen_random_uuid(); p3 uuid:=gen_random_uuid(); activation uuid:=gen_random_uuid();
 c1 uuid:=gen_random_uuid(); c2 uuid:=gen_random_uuid(); c3 uuid:=gen_random_uuid(); e1 uuid:=gen_random_uuid(); e2 uuid:=gen_random_uuid();
 e3 uuid:=gen_random_uuid(); legacy uuid:=gen_random_uuid(); seal uuid:=gen_random_uuid(); fence uuid:=gen_random_uuid();
 ot uuid:=gen_random_uuid(); cat uuid:=gen_random_uuid(); product uuid:=gen_random_uuid(); method uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); line uuid:=gen_random_uuid(); pay uuid:=gen_random_uuid(); order_json jsonb; item_json jsonb;
 epoch bigint; reply jsonb; digest text; stamp timestamptz:=now()-interval '10 minutes'; error_text text;
begin
 insert into public.businesses(id,name) values(b,'Protocol QA'),(other_business,'Other QA');
 insert into public.shops(id,name) values(s,'Protocol QA'),(other_shop,'Other QA');
 insert into public.business_shops(business_id,shop_id) values(b,s),(other_business,other_shop);
 insert into auth.users(id) values(a),(a2),(a3),(unauthorized);
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values
   (gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true),(gen_random_uuid(),s,a2,'OPERATIONS_DEVICE',true),
   (gen_random_uuid(),s,a3,'OPERATIONS_DEVICE',true),(gen_random_uuid(),other_shop,unauthorized,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values
   (d,s,'Primary',a,true),(d2,s,'Phone one',a2,true),(d3,s,'Phone two',a3,true),(other_device,other_shop,'Other shop',unauthorized,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'Test worker','NOT_A_REAL_PIN',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values(bd,s,'OPEN',stamp,w);
 insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,device_id,started_at) values(ws,s,bd,w,d,stamp);

 -- Owned internal fixture represents verified worker presence from the future PIN adapter.
 -- No public method can create these rows under this migration.
 insert into private.operations_multidevice_presence(id,shop_id,business_day_id,device_id,worker_id,worker_session_id,expires_at)
 values(p2,s,bd,d2,w,ws,now()+interval '1 hour'),(p3,s,bd,d3,w,ws,now()+interval '1 hour');
 reply:=private.tux_ops_protocol_claim_writer_v1(a,d,bd,activation);
 epoch:=(reply->>'epoch')::bigint;
 if epoch is null or reply->>'state'<>'OPEN' or private.tux_ops_protocol_claim_writer_v1(a,d,bd,activation) is distinct from reply then
   raise exception 'Writer activation did not replay exactly';end if;
 begin perform private.tux_ops_protocol_claim_writer_v1(a2,d2,bd,gen_random_uuid());raise exception 'Expected second writer denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_WRITER_ALREADY_CLAIMED' then raise;end if;end;
 begin perform private.tux_ops_protocol_claim_writer_v1(unauthorized,other_device,bd,gen_random_uuid());raise exception 'Expected cross-shop denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_DAY_NOT_OPEN' then raise;end if;end;

 reply:=private.tux_ops_protocol_enqueue_v1(a2,d2,bd,p2,c1,'PLACE_ORDER','{"fixture":1}'::jsonb,null,1);
 if reply->>'state'<>'QUEUED' or private.tux_ops_protocol_enqueue_v1(a2,d2,bd,p2,c1,'PLACE_ORDER','{"fixture":1}'::jsonb,null,1) is distinct from reply then raise exception 'Command enqueue did not replay';end if;
 begin perform private.tux_ops_protocol_enqueue_v1(a2,d2,bd,p2,c1,'PLACE_ORDER','{"fixture":2}'::jsonb,null,1);raise exception 'Expected changed retry denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_COMMAND_CONFLICT' then raise;end if;end;
 begin perform private.tux_ops_protocol_enqueue_v1(a3,d3,bd,p3,c1,'PLACE_ORDER','{"fixture":1}'::jsonb,null,1);raise exception 'Expected different device retry denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_COMMAND_CONFLICT' then raise;end if;end;
 begin perform private.tux_ops_protocol_enqueue_v1(a3,d3,bd,p2,c2,'PLACE_ORDER','{}'::jsonb,null,1);raise exception 'Expected foreign presence denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_PRESENCE_INVALID' then raise;end if;end;
 if private.tux_ops_protocol_enqueue_v1(a3,d3,bd,p3,c2,'PLACE_ORDER','{"fixture":2}'::jsonb,null,1)->>'state'<>'QUEUED' then raise exception 'Second mobile command not queued';end if;
 if (select count(*) from public.worker_sessions where shop_id=s and business_day_id=bd and worker_id=w)<>1 then raise exception 'Presence duplicated attendance';end if;

 begin perform private.tux_ops_protocol_claim_next_v1(a2,d2,bd,epoch);raise exception 'Expected secondary claim denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_WRITER_STALE' then raise;end if;end;
 reply:=private.tux_ops_protocol_claim_next_v1(a,d,bd,epoch);
 if reply->>'commandId' is distinct from c1::text or reply->>'state'<>'CLAIMED' or private.tux_ops_protocol_claim_next_v1(a,d,bd,epoch) is distinct from reply then raise exception 'Claim after interruption did not replay';end if;
 begin perform private.tux_ops_protocol_register_receipt_v1(a,d,bd,epoch,1,e1);raise exception 'Expected missing receipt denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_RECEIPT_INVALID' then raise;end if;end;
 -- Materialization fixture uses actual canonical order/item/payment rows, so
 -- existing immutable placement receipt triggers still execute normally.
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take Away','TAKE_AWAY',0);
 insert into public.menu_categories(id,shop_id,slug,name,sort_order,active) values(cat,s,'protocol','Protocol',0,true);
 insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller)
 values(product,s,cat,'protocol-burger','Protocol Burger',1000,'TUX',true,false,false,0,false);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(method,s,'Cash','CASH',true,true,0);
 item_json:=jsonb_build_object('id',line,'productId',product,'productName','Protocol Burger','unitPriceMinor',1000,'quantity',1,'modifiers','[]'::jsonb,'comboBeverages','[]'::jsonb,'itemNote',null);
 order_json:=jsonb_build_object('id',o,'shopId',s,'businessDayId',bd,'displayOrderNo',1,'idempotencyKey','protocol-'||o,'source','POS','status','ACTIVE','operatorWorkerId',w,'operatorName','Test worker','createdAt',stamp,'fulfillment',jsonb_build_object('orderTypeId',ot,'orderTypeLabel','Take Away','behavior','TAKE_AWAY','delivery',null),'items',jsonb_build_array(item_json),'orderNote',null,'itemsSubtotalMinor',1000,'discountMinor',0,'deliveryFeeMinor',0,'totalMinor',1000,'payments',jsonb_build_array(jsonb_build_object('id',pay,'method',jsonb_build_object('id',method,'label','Cash','logicType','CASH'),'allocatedMinor',1000,'receivedMinor',1000,'changeMinor',0)),'lifecycle',jsonb_build_object('revision',0,'doneAt',null,'cancellation',null,'returned',null));
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,snapshot_json)
 values(o,s,bd,1,'protocol-'||o,'POS','ACTIVE',w,'Test worker',ot,'Take Away','TAKE_AWAY',1000,0,1000,stamp,stamp,0,order_json);
 insert into public.order_items(id,shop_id,order_id,product_id,product_name_snapshot,unit_price_minor,quantity,line_position,snapshot_json) values(line,s,o,product,'Protocol Burger',1000,1,0,item_json);
 insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,received_minor,change_minor,created_at) values(pay,s,o,1,method,'Cash','CASH',1000,1000,0,stamp);
 insert into public.operations_sync_event_receipts(event_id,shop_id,idempotency_key,event_type,payload_version,payload_sha256,envelope_json) values
 (e1,s,'stage-'||e1,'ORDER_PLACED',1,repeat('b',64),jsonb_build_object('shopId',s,'eventId',e1,'businessDayId',bd,'writerProtocolVersion',1,'writerEpoch',epoch,'writerSequence',1,'writerDeviceId',d,'secondaryCommandId',c1,'payload',jsonb_build_object('order',order_json))),
 (e2,s,'stage-'||e2,'INVENTORY_MOVEMENT_RECORDED',1,repeat('c',64),jsonb_build_object('shopId',s,'eventId',e2,'businessDayId',bd,'writerProtocolVersion',1,'writerEpoch',epoch,'writerSequence',2,'writerDeviceId',d,'secondaryCommandId',c1)),
 (e3,s,'stage-'||e3,'WORKER_SIGNED_IN',1,repeat('d',64),jsonb_build_object('shopId',s,'eventId',e3,'businessDayId',bd,'writerProtocolVersion',1,'writerEpoch',epoch,'writerSequence',3,'writerDeviceId',d));
 begin
  insert into public.operations_sync_event_receipts(event_id,shop_id,idempotency_key,event_type,payload_version,payload_sha256,envelope_json) values (legacy,s,'legacy-'||legacy,'WORKER_SIGNED_IN',1,repeat('a',64),jsonb_build_object('shopId',s,'eventId',legacy,'businessDayId',bd));
  begin perform private.tux_ops_protocol_register_receipt_v1(a,d,bd,epoch,1,legacy);raise exception 'Expected legacy receipt denial';
  exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_RECEIPT_INVALID' then raise;end if;end;
  raise exception 'TUX_TEST_ROLLBACK_LEGACY';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_TEST_ROLLBACK_LEGACY' then raise;end if;end;
 if private.tux_ops_protocol_register_receipt_v1(a,d,bd,epoch,2,e2)<>'RECORDED' then raise exception 'Out of order dependency receipt not recorded';end if;
 begin perform private.tux_ops_protocol_journal_digest_v1(s,bd,epoch,2);raise exception 'Expected missing journal sequence';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_JOURNAL_INCOMPLETE' then raise;end if;end;
 if private.tux_ops_protocol_register_receipt_v1(a,d,bd,epoch,1,e1)<>'RECORDED' or private.tux_ops_protocol_register_receipt_v1(a,d,bd,epoch,1,e1)<>'REPLAY' then raise exception 'Receipt retry failed';end if;
 begin perform private.tux_ops_protocol_ack_command_v1(a,d,bd,epoch,c1,array[e1]);raise exception 'Expected incomplete acknowledgment denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH' then raise;end if;end;
 begin perform private.tux_ops_protocol_reject_command_v1(a,d,bd,epoch,c1,'VALIDATION_FAILED');raise exception 'Expected applied command rejection denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH' then raise;end if;end;
 if private.tux_ops_protocol_ack_command_v1(a,d,bd,epoch,c1,array[e1,e2])<>'ACKNOWLEDGED' or private.tux_ops_protocol_ack_command_v1(a,d,bd,epoch,c1,array[e2,e1])<>'ACKNOWLEDGED' then raise exception 'Exact command acknowledgment did not replay';end if;

 if private.tux_ops_protocol_request_seal_v1(a2,d2,bd,p2,seal)<>'SEAL_REQUESTED' then raise exception 'Phone cannot request seal';end if;
 if private.tux_ops_protocol_request_seal_v1(a2,d2,bd,p2,seal)<>'SEAL_REQUESTED' then raise exception 'Seal request did not replay';end if;
 begin perform private.tux_ops_protocol_request_seal_v1(a2,d2,bd,p2,gen_random_uuid());raise exception 'Expected competing seal denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_SEAL_CONFLICT' then raise;end if;end;
 begin perform private.tux_ops_protocol_enqueue_v1(a2,d2,bd,p2,c3,'PLACE_ORDER','{}'::jsonb,null,1);raise exception 'Expected post-fence admission denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_ADMISSION_FENCED' then raise;end if;end;
 digest:=private.tux_ops_protocol_journal_digest_v1(s,bd,epoch,2);
 begin perform private.tux_ops_protocol_verify_journal_v1(a2,d2,bd,epoch,seal,fence,2,digest);raise exception 'Expected secondary seal proof denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_WRITER_STALE' then raise;end if;end;
 begin perform private.tux_ops_protocol_verify_journal_v1(a,d,bd,epoch,seal,fence,2,digest);raise exception 'Expected pending queue denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_COMMANDS_PENDING' then raise;end if;end;
 reply:=private.tux_ops_protocol_claim_next_v1(a,d,bd,epoch);
 if reply->>'commandId' is distinct from c2::text then raise exception 'Seal cannot drain already-admitted work';end if;
 if private.tux_ops_protocol_reject_command_v1(a,d,bd,epoch,c2,'VALIDATION_FAILED')<>'REJECTED' then raise exception 'Command rejection not durable';end if;
 -- A materialized new-protocol receipt not registered in the journal must prevent verification.
 begin perform private.tux_ops_protocol_verify_journal_v1(a,d,bd,epoch,seal,fence,2,digest);raise exception 'Expected unregistered receipt denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_JOURNAL_INCOMPLETE' then raise;end if;end;
 if private.tux_ops_protocol_register_receipt_v1(a,d,bd,epoch,3,e3)<>'RECORDED' then raise exception 'Local previously-admitted event did not drain';end if;
 begin perform private.tux_ops_protocol_verify_journal_v1(a,d,bd,epoch,seal,fence,2,digest);raise exception 'Expected stale highwater denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_JOURNAL_INCOMPLETE' then raise;end if;end;
 digest:=private.tux_ops_protocol_journal_digest_v1(s,bd,epoch,3);
 -- If an old route managed to produce a legacy receipt after activation, the
 -- stage deliberately cannot certify the journal even with a matching digest.
 begin
  insert into public.operations_sync_event_receipts(event_id,shop_id,idempotency_key,event_type,payload_version,payload_sha256,envelope_json) values (legacy,s,'legacy-'||legacy,'WORKER_SIGNED_IN',1,repeat('a',64),jsonb_build_object('shopId',s,'eventId',legacy,'businessDayId',bd));
  begin perform private.tux_ops_protocol_verify_journal_v1(a,d,bd,epoch,seal,fence,3,digest);raise exception 'Expected mixed old/new receipt denial';
  exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_JOURNAL_INCOMPLETE' then raise;end if;end;
  raise exception 'TUX_TEST_ROLLBACK_LEGACY';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_TEST_ROLLBACK_LEGACY' then raise;end if;end;
 begin perform private.tux_ops_protocol_verify_journal_v1(a,d,bd,epoch,seal,fence,3,repeat('0',64));raise exception 'Expected journal digest mismatch';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_JOURNAL_DIGEST_MISMATCH' then raise;end if;end;
 if private.tux_ops_protocol_verify_journal_v1(a,d,bd,epoch,seal,fence,3,digest)<>'JOURNAL_VERIFIED' or private.tux_ops_protocol_verify_journal_v1(a,d,bd,epoch,seal,fence,3,digest)<>'JOURNAL_VERIFIED' then raise exception 'Journal verification not idempotent';end if;
 begin perform private.tux_ops_protocol_verify_journal_v1(a,d,bd,epoch,seal,gen_random_uuid(),3,digest);raise exception 'Expected altered fence denial';
 exception when others then get stacked diagnostics error_text=MESSAGE_TEXT;if error_text<>'TUX_MULTIDEVICE_SEAL_CONFLICT' then raise;end if;end;
 if private.tux_ops_protocol_register_receipt_v1(a,d,bd,epoch,3,e3)<>'REPLAY' then raise exception 'After-fence duplicate receipt not replayed';end if;
 if (select status from public.business_days where id=bd)<>'OPEN' or exists(select 1 from public.reconciliations where business_day_id=bd) then raise exception 'Journal verification closed or reconciled day';end if;
 if exists(select 1 from pg_proc f join pg_namespace n on n.oid=f.pronamespace where n.nspname='private' and f.proname like 'tux_ops_protocol_%' and (has_function_privilege('anon',f.oid,'EXECUTE') or has_function_privilege('authenticated',f.oid,'EXECUTE') or has_function_privilege('service_role',f.oid,'EXECUTE'))) then raise exception 'Staged protocol callable from app roles';end if;
 if exists(select 1 from pg_class t join pg_namespace n on n.oid=t.relnamespace where n.nspname='private' and t.relname like 'operations_multidevice_%' and t.relkind='r' and (not t.relrowsecurity or has_table_privilege('anon',t.oid,'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('authenticated',t.oid,'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('service_role',t.oid,'SELECT,INSERT,UPDATE,DELETE'))) then raise exception 'Staged protocol tables exposed';end if;
 raise notice 'PASS private writer uniqueness, scoped presence, exact queue/receipt idempotency, admission fence and exact journal proof; no actual close';
end $test$;
rollback;
