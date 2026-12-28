begin;
create unique index tux_orders_pos_visible_identity on public.orders(shop_id,business_day_id,coalesce((snapshot_json->>'posOrderNumber')::bigint,display_order_no)) where source='POS';
create function private.guard_tux_pos_visible_receipt_identity_v1() returns trigger language plpgsql set search_path='' as $$
declare n text:=new.snapshot_json->>'posOrderNumber'; v_max bigint;
begin
 if tg_op='UPDATE' then if n is distinct from old.snapshot_json->>'posOrderNumber' then raise exception 'TUX_POS_RECEIPT_IDENTITY_IMMUTABLE';end if;return new;end if;
 if n is null then return new;end if;
 if new.source is distinct from 'POS' or n !~ '^[1-9][0-9]{0,15}$' or n::numeric>9007199254740991 or new.snapshot_json->>'displayOrderLabel' is distinct from 'POS-'||n then raise exception 'TUX_POS_RECEIPT_IDENTITY_INVALID';end if;
 perform 1 from public.business_days d where d.id=new.business_day_id and d.shop_id=new.shop_id for update;
 select coalesce(max(coalesce((o.snapshot_json->>'posOrderNumber')::bigint,o.display_order_no)),0) into v_max from public.orders o where o.shop_id=new.shop_id and o.business_day_id=new.business_day_id and o.source='POS';
 if n::bigint<>v_max+1 then raise exception 'TUX_POS_RECEIPT_SEQUENCE_MISMATCH';end if;
 return new;
end $$;
revoke all on function private.guard_tux_pos_visible_receipt_identity_v1() from public,anon,authenticated,service_role;
create trigger tux_guard_pos_visible_receipt_identity before insert or update of snapshot_json on public.orders for each row execute function private.guard_tux_pos_visible_receipt_identity_v1();
commit;
