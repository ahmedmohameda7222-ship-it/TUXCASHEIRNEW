-- Disposable DB only: direct purchase transactional invariants and worker scope.
begin;
do $$
declare
 b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid(); item uuid;
 supplier uuid; po uuid; ops_po uuid; a uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); d uuid:=gen_random_uuid();
 bd uuid:=gen_random_uuid(); ws uuid:=gen_random_uuid(); cash uuid:=gen_random_uuid(); r jsonb; cmd jsonb; lines jsonb;
 balance bigint; c numeric; n bigint; line_id uuid; returned_po uuid; unsafe_po uuid;
 cash_method uuid:=gen_random_uuid(); reconciliation uuid:=gen_random_uuid();
begin
 insert into public.businesses(id,name) values(b,'Direct QA');
 insert into public.shops(id,name,active) values(s,'Direct QA',true);
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'QA owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 insert into auth.users(id) values(a);
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'QA device',a,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA worker','testhash',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values(bd,s,'OPEN',now()-interval '10 minutes',w);
 insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,device_id,started_at) values(ws,s,bd,w,d,now()-interval '10 minutes');
 insert into public.finance_accounts(id,business_id,shop_id,account_type,name) values(cash,b,s,'CASH','QA Till');
 r:=public.manage_inventory_definition_v1(e,s,'item.create',null,null,'{"name":"Beef","unitLabel":"KG","trackingMode":"RECIPE_TRACKED","lowStockThresholdMicros":1000000}'::jsonb,'unit-beef');
 if r->>'ok' is distinct from 'true' then raise exception 'item %',r;end if;item:=(r->>'entityId')::uuid;
 r:=public.create_supplier_v1(e,b,s,'Direct QA contact',null,null,null,'direct-supplier');supplier:=(r->>'supplierId')::uuid;
 lines:=jsonb_build_array(jsonb_build_object('inventoryItemId',item,'purchaseUnitLabel','g','quantityMicros',150000000,'unitCostMinor',50));
 cmd:=jsonb_build_object('type','purchase.create','commandId','direct-create','supplierId',supplier,'note','actual purchase','lines',lines,'paidAmountMinor',2500,'paidFrom','OTHER');
 r:=public.admin_direct_purchase_command_v1(e,s,cmd);
 if r->>'ok' is distinct from 'true' then raise exception 'create %',r;end if;po:=(r->>'purchaseId')::uuid;
 select on_hand_micros into balance from private.inventory_balance_v1(s,item);
 select weighted_unit_cost_minor into c from public.inventory_cost_state where shop_id=s and inventory_item_id=item;
 if balance<>150000 or c<>50000 then raise exception 'unit conversion & weighted cost wrong % %',balance,c;end if;
 r:=public.admin_direct_purchase_command_v1(e,s,cmd);
 if r->>'idempotentReplay' is distinct from 'true' or r->>'purchaseId'<>po::text then raise exception 'replay %',r;end if;
 r:=public.admin_direct_purchase_command_v1(e,s,cmd||'{"note":"changed"}');
 if r->>'code' is distinct from 'idempotency_conflict' then raise exception 'changed replay %',r;end if;
 r:=public.admin_direct_purchase_command_v1(e,s,cmd||jsonb_build_object('commandId','invalid','lines',lines||lines));
 if r->>'code' is distinct from 'duplicate_item' or (select count(*) from private.direct_purchases where shop_id=s)<>1 then raise exception 'atomic duplicate %',r;end if;
 r:=public.admin_direct_purchase_workspace_v1(e,s,item,0,po);
 if r->'purchases'->0->>'actorName' is distinct from 'QA owner' or r->'purchases'->0->>'outstandingMinor' is distinct from '5000'
   or r->'supplierBalances'->0->>'outstandingMinor' is distinct from '5000' then raise exception 'workspace %',r;end if;
 begin
  update public.suppliers set active=false where id=supplier;
  raise exception 'debt archive accepted';
 exception when raise_exception then if sqlerrm<>'TUX_SUPPLIER_HAS_OUTSTANDING_PURCHASES' then raise;end if;end;
 r:=public.admin_direct_purchase_command_v1(e,s,jsonb_build_object('type','purchase.pay','commandId','debt-pay','purchaseId',po,'amountMinor',5000,'paidFrom','CASH'));
 if r->>'ok' is distinct from 'true' then raise exception 'pay %',r;end if;
 if (select coalesce(sum(amount_minor),0) from public.finance_movements where shop_id=s and source_kind='DIRECT_PURCHASE_PAYMENT')<>-5000 then raise exception 'cash effect';end if;
 cmd:=jsonb_build_object('type','purchase.create','commandId','worker-purchase','supplierId',null,'note',null,'lines',lines,'paidFrom','CASH','sessionId',ws);
 r:=public.operations_direct_purchase_command_v1(a,d,s,ws,w,cmd);
 if r->>'ok' is distinct from 'true' then raise exception 'worker create %',r;end if;ops_po:=(r->>'purchaseId')::uuid;
 -- A forgotten day cannot gain new purchases, but an already-committed
 -- receipt remains recoverable and the reconciliation read stays available.
 update public.business_days set started_at=now()-interval '25 hours' where id=bd;
 r:=public.operations_direct_purchase_command_v1(a,d,s,ws,w,cmd);
 if r->>'idempotentReplay' is distinct from 'true' or r->>'purchaseId'<>ops_po::text then raise exception 'stale purchase replay %',r;end if;
 r:=public.operations_direct_purchase_command_v1(a,d,s,ws,w,cmd||'{"commandId":"forgotten-day-worker-purchase"}');
 if r->>'code' is distinct from 'business_day_recovery_required' or exists(select 1 from private.direct_purchase_commands where shop_id=s and command_id='forgotten-day-worker-purchase') then raise exception 'stale purchase guard %',r;end if;
 r:=public.operations_direct_purchase_workspace_v1(a,d,s,ws,w);
 if r->>'purchaseCashPaymentsMinor' is distinct from '12500' then raise exception 'stale reconciliation projection changed %',r;end if;
 update public.business_days set started_at=now()-interval '10 minutes' where id=bd;

 r:=public.operations_direct_purchase_command_v1(a,d,s,ws,w,cmd||'{"paidAmountMinor":0,"commandId":"worker-credit"}');
 if r->>'code' is distinct from 'owner_required' then raise exception 'worker credit %',r;end if;
 r:=public.operations_direct_purchase_workspace_v1(a,d,s,ws,w);
 if jsonb_array_length(r->'purchases')<>1 or r->'purchases'->0->>'actorName' is distinct from 'QA worker' or r->>'purchaseCashPaymentsMinor' is distinct from '12500' or r->>'businessDayId' is distinct from bd::text then raise exception 'worker workspace %',r;end if;
 begin
  perform public.operations_direct_purchase_command_v1(a,d,s,gen_random_uuid(),w,cmd);
  raise exception 'unauthorized session accepted';
 exception when raise_exception then if sqlerrm<>'TUX_DIRECT_PURCHASE_WORKER_NOT_AUTHORIZED' then raise;end if;end;
 r:=public.admin_direct_purchase_command_v1(e,s,jsonb_build_object('type','purchase.cancel','commandId','cancel-worker','purchaseId',ops_po,'reason','recorded by mistake'));
 if r->>'ok' is distinct from 'true' then raise exception 'cancel worker %',r;end if;
 r:=public.admin_direct_purchase_command_v1(e,s,jsonb_build_object('type','purchase.cancel','commandId','cancel-owner','purchaseId',po,'reason','recorded by mistake'));
 if r->>'ok' is distinct from 'true' then raise exception 'cancel owner %',r;end if;
 select on_hand_micros into balance from private.inventory_balance_v1(s,item);
 if balance<>0 or (select sum(amount_minor) from public.finance_movements where shop_id=s and source_kind='DIRECT_PURCHASE_PAYMENT')<>0 then raise exception 'cancel stock or cash mismatch %',balance;end if;
 r:=public.admin_direct_purchase_workspace_v1(e,s,item,0,po);
 if r->'purchases'->0->>'status' is distinct from 'CANCELLED' or r->'purchases'->0->>'cancelledByName' is distinct from 'QA owner'
 or jsonb_array_length(r->'purchases'->0->'payments')<>4 then raise exception 'cancel history %',r;end if;
 -- Actual supplier return is distinct from erroneous cancellation and settles debt first.
 cmd:=jsonb_build_object('type','purchase.create','commandId','return-seed','supplierId',supplier,'note',null,'lines',lines,'paidAmountMinor',2500,'paidFrom','OTHER');
 r:=public.admin_direct_purchase_command_v1(e,s,cmd);
 if r->>'ok' is distinct from 'true' then raise exception 'return seed %',r;end if;returned_po:=(r->>'purchaseId')::uuid;
 select id into line_id from private.direct_purchase_lines where purchase_id=returned_po;
 cmd:=jsonb_build_object('type','purchase.return','commandId','return-first','purchaseId',returned_po,'reason','supplier return','refundFrom',null,
   'lines',jsonb_build_array(jsonb_build_object('lineId',line_id,'quantityMicros',50000000)));
 r:=public.admin_direct_purchase_command_v1(e,s,cmd);
 if r->>'ok' is distinct from 'true' then raise exception 'first return %',r;end if;
 r:=public.admin_direct_purchase_command_v1(e,s,cmd);
 if r->>'idempotentReplay' is distinct from 'true' then raise exception 'return replay %',r;end if;
 r:=public.admin_direct_purchase_workspace_v1(e,s,item,0,returned_po);
 if r->'purchases'->0->>'outstandingMinor' is distinct from '2500' or r->'purchases'->0->>'returnedMinor' is distinct from '2500'
  or r->'purchases'->0->'lines'->0->>'returnedQuantityMicros' is distinct from '50000000' then raise exception 'first return history %',r;end if;
 r:=public.admin_direct_purchase_command_v1(e,s,jsonb_build_object('type','purchase.cancel','commandId','wrong-cancel','purchaseId',returned_po,'reason','wrong'));
 if r->>'code' is distinct from 'purchase_has_returns' then raise exception 'cancel after actual return %',r;end if;
 cmd:=cmd||jsonb_build_object('commandId','return-second','lines',jsonb_build_array(jsonb_build_object('lineId',line_id,'quantityMicros',100000000)));
 r:=public.admin_direct_purchase_command_v1(e,s,cmd);
 if r->>'code' is distinct from 'refund_source_required' then raise exception 'refund source %',r;end if;
 r:=public.admin_direct_purchase_command_v1(e,s,cmd||'{"refundFrom":"CASH"}');
 if r->>'ok' is distinct from 'true' then raise exception 'second return %',r;end if;
 r:=public.admin_direct_purchase_workspace_v1(e,s,item,0,returned_po);
 if r->'purchases'->0->>'outstandingMinor' is distinct from '0' or r->'purchases'->0->>'paidMinor' is distinct from '0'
  or r->'purchases'->0->>'returnedMinor' is distinct from '7500' or r->'purchases'->0->>'totalMinor' is distinct from '7500'
  or not exists(select 1 from jsonb_array_elements(r->'purchases'->0->'returns') rr where rr->>'refundMinor'='2500' and rr->>'refundFrom'='CASH')
  then raise exception 'full return history %',r;end if;
 r:=public.admin_direct_purchase_command_v1(e,s,cmd||'{"commandId":"too-much","refundFrom":"CASH"}');
 if r->>'code' is distinct from 'return_exceeds_quantity' then raise exception 'excess return %',r;end if;
 select on_hand_micros into balance from private.inventory_balance_v1(s,item);
 if balance<>0 or (select sum(amount_minor) from public.finance_movements where shop_id=s and source_kind='DIRECT_PURCHASE_PAYMENT')<>2500 then raise exception 'actual return stock/cash mismatch %',balance;end if;
 r:=private.plan7_classified_movement_totals_v1(b,s,bd);
 if r->>'cashPayOutsMinor' is distinct from '12500' or r->>'cashPayInsMinor' is distinct from '15000' or r->>'cashExpensesMinor' is distinct from '0' then raise exception 'classified purchase cash must appear once by day, without duplicate expense %',r;end if;
 -- Old or stale projection must refuse even if the net total is zero.
 begin
 insert into public.operations_sync_event_receipts(event_id,shop_id,idempotency_key,event_type,payload_version,payload_sha256,envelope_json)
 values(gen_random_uuid(),s,'old-close','BUSINESS_DAY_CLOSED',1,'qa',jsonb_build_object('businessDayId',bd,'payload','{}'::jsonb));
 raise exception 'missing close projection accepted';
 exception when raise_exception then if sqlerrm<>'TUX_BUSINESS_DAY_PURCHASE_PROJECTION_STALE' then raise;end if;end;
 begin
 insert into public.operations_sync_event_receipts(event_id,shop_id,idempotency_key,event_type,payload_version,payload_sha256,envelope_json)
 values(gen_random_uuid(),s,'stale-close','BUSINESS_DAY_CLOSED',1,'qa',jsonb_build_object('businessDayId',bd,'payload',jsonb_build_object('purchaseProjection',jsonb_build_object('totalMinor',0,'cashMinor',0))));
 raise exception 'stale close projection accepted';
 exception when raise_exception then if sqlerrm<>'TUX_BUSINESS_DAY_PURCHASE_PROJECTION_STALE' then raise;end if;end;
 -- A correct purchase projection is necessary, but an actual count is now
 -- also required for a financially nonempty day. Preserve both guards.
 begin
 insert into public.operations_sync_event_receipts(event_id,shop_id,idempotency_key,event_type,payload_version,payload_sha256,envelope_json)
 values(gen_random_uuid(),s,'missing-count-close','BUSINESS_DAY_CLOSED',1,'qa',jsonb_build_object('businessDayId',bd,'payload',jsonb_build_object('purchaseProjection',jsonb_build_object('totalMinor',0,'cashMinor',-2500))));
 raise exception 'missing reconciliation accepted';
 exception when raise_exception then if sqlerrm<>'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:missing_reconciliation' then raise;end if;end;
 -- Cash inflows EGP150 minus outflows EGP125, no sales or manual expenses:
 -- exactly EGP25 (2500 minor units) remains for the real drawer count.
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order)
 values(cash_method,s,'Cash','CASH',true,true,0);
 insert into public.reconciliations(id,shop_id,business_day_id,created_by_worker_id,created_at)
 values(reconciliation,s,bd,w,now());
 insert into public.reconciliation_lines(id,shop_id,reconciliation_id,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,expected_minor,actual_minor,difference_minor)
 values(gen_random_uuid(),s,reconciliation,cash_method,'Cash','CASH',2500,2500,0);
 insert into public.operations_sync_event_receipts(event_id,shop_id,idempotency_key,event_type,payload_version,payload_sha256,envelope_json)
 values(gen_random_uuid(),s,'exact-close','BUSINESS_DAY_CLOSED',1,'qa',jsonb_build_object('businessDayId',bd,'payload',jsonb_build_object('purchaseProjection',jsonb_build_object('totalMinor',0,'cashMinor',-2500))));
 -- A consumed purchase cannot be cancelled if compensation would overdraw stock.
 cmd:=jsonb_build_object('type','purchase.create','commandId','unsafe-seed','supplierId',null,'note',null,'lines',lines,'paidAmountMinor',7500,'paidFrom','OTHER');
 r:=public.admin_direct_purchase_command_v1(e,s,cmd);
 if r->>'ok' is distinct from 'true' then raise exception 'unsafe seed %',r;end if;unsafe_po:=(r->>'purchaseId')::uuid;
 r:=public.post_inventory_waste_v2(e,s,item,100000,'used',null,'consume-before-cancel',false);
 if r->>'ok' is distinct from 'true' then raise exception 'consume stock %',r;end if;
 r:=public.admin_direct_purchase_command_v1(e,s,jsonb_build_object('type','purchase.cancel','commandId','unsafe-cancel','purchaseId',unsafe_po,'reason','invalid'));
 if r->>'code' is distinct from 'insufficient_stock' or (select cancelled_at from private.direct_purchases where id=unsafe_po) is not null then raise exception 'unsafe cancel %',r;end if;
 select on_hand_micros into balance from private.inventory_balance_v1(s,item);
 if balance<>50000 then raise exception 'unsafe cancel stock mutated';end if;
 begin
  perform public.admin_direct_purchase_workspace_v1(gen_random_uuid(),s,item,0,null);
  raise exception 'unscoped admin read';
 exception when raise_exception then if sqlerrm<>'TUX_ADMIN_PURCHASING_PERMISSION_REQUIRED' then raise;end if;end;
 update public.suppliers set active=false where id=supplier;
 raise notice 'Direct purchase real DB PASS: actual units, weighted price, debt, archive guard, actor, idempotency, multi-line atomic invalid, exact history, worker full pay, session scope, cash net, cancellation, partial returns and refund, exact close projection fence, consumed-stock cancellation refusal, unscoped admin denial';
end $$;
rollback;
