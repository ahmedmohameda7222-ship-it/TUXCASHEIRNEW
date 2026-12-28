-- Unified immutable command identity across broker and local typed adapters.
-- No command admission or capability activation here. Future typed receipt
-- tables MUST attach the exact identity trigger before exposing a route.
begin;
create table private.operations_multidevice_command_identities (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,
 command_id uuid not null,source_relation text not null,command_kind text not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(shop_id,command_id),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict
);
alter table private.operations_multidevice_command_identities enable row level security;
revoke all on private.operations_multidevice_command_identities from public,anon,authenticated,service_role;
create function private.tux_ops_register_command_identity_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare existing private.operations_multidevice_command_identities%rowtype;kind text;
begin
 if tg_table_schema<>'private' or tg_op<>'INSERT' or tg_nargs<>1 then raise exception 'TUX_MULTIDEVICE_COMMAND_IDENTITY_INVALID';end if;
 kind:=case when tg_argv[0]='DYNAMIC' then to_jsonb(new)->>'command_kind' else tg_argv[0] end;
 if kind is null or new.command_id is null or new.shop_id is null or new.business_day_id is null or new.epoch is null then raise exception 'TUX_MULTIDEVICE_COMMAND_IDENTITY_INVALID';end if;
 insert into private.operations_multidevice_command_identities(shop_id,business_day_id,epoch,command_id,source_relation,command_kind)
 values(new.shop_id,new.business_day_id,new.epoch,new.command_id,tg_table_name,kind) on conflict(shop_id,command_id) do nothing;
 select * into existing from private.operations_multidevice_command_identities where shop_id=new.shop_id and command_id=new.command_id;
 if existing.business_day_id is distinct from new.business_day_id or existing.epoch is distinct from new.epoch or existing.source_relation is distinct from tg_table_name or existing.command_kind is distinct from kind then raise exception 'TUX_MULTIDEVICE_COMMAND_IDENTITY_CONFLICT';end if;
 return new;
end $$;
revoke all on function private.tux_ops_register_command_identity_v1() from public,anon,authenticated,service_role;
-- Backfill exact existing staged facts; any conflict is a migration blocker,
-- not an invitation to erase or reassign a previously committed identity.
insert into private.operations_multidevice_command_identities(shop_id,business_day_id,epoch,command_id,source_relation,command_kind)
 select shop_id,business_day_id,epoch,command_id,'operations_multidevice_commands',command_kind from private.operations_multidevice_commands
 union all select shop_id,business_day_id,epoch,command_id,'operations_multidevice_local_pos_receipts','PLACE_ORDER' from private.operations_multidevice_local_pos_receipts
 union all select shop_id,business_day_id,epoch,command_id,'operations_multidevice_local_done_receipts','MARK_DONE' from private.operations_multidevice_local_done_receipts
 union all select shop_id,business_day_id,epoch,command_id,'operations_multidevice_close_outcomes','CLOSE_FINALIZE' from private.operations_multidevice_close_outcomes;
create trigger tux_command_identity_secondary before insert on private.operations_multidevice_commands for each row execute function private.tux_ops_register_command_identity_v1('DYNAMIC');
create trigger tux_command_identity_local_pos before insert on private.operations_multidevice_local_pos_receipts for each row execute function private.tux_ops_register_command_identity_v1('PLACE_ORDER');
create trigger tux_command_identity_local_done before insert on private.operations_multidevice_local_done_receipts for each row execute function private.tux_ops_register_command_identity_v1('MARK_DONE');
create trigger tux_command_identity_close before insert on private.operations_multidevice_close_outcomes for each row execute function private.tux_ops_register_command_identity_v1('CLOSE_FINALIZE');
commit;
