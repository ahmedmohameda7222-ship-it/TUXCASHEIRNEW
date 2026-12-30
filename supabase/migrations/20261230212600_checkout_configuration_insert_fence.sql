-- Additive rollout: legacy Edge inserts may omit this field until redeployed.
-- Modern Edge supplies the immutable configuration version used to validate
-- catalog, fulfillment and payment; no historical rows are rewritten.
alter table public.online_order_requests add column checkout_configuration_version integer
  check (checkout_configuration_version is null or checkout_configuration_version > 0);

create function private.guard_online_checkout_configuration_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_current integer;
begin
  if new.checkout_configuration_version is not null then
    -- Serialize only the short insert transaction with existing Admin
    -- publication transactions, not the earlier HTTP/catalog reads.
    perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||new.shop_id::text,0));
    select max(s.version) into v_current
      from public.operations_configuration_snapshots s where s.shop_id=new.shop_id;
    if new.checkout_configuration_version is distinct from v_current then
      raise exception 'TUX_CHECKOUT_CONFIG_CHANGED';
    end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_online_checkout_configuration_v1() from public,anon,authenticated,service_role;
create trigger checkout_configuration_insert_fence
before insert on public.online_order_requests
for each row execute function private.guard_online_checkout_configuration_v1();
