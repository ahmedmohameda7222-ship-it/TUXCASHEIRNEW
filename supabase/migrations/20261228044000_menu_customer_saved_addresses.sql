-- Customer-owned saved addresses; order snapshots must remain independent.
create table public.menu_customer_saved_addresses (
 id uuid primary key,
 auth_user_id uuid not null references auth.users(id) on delete cascade,
 address text not null check(length(btrim(address)) between 1 and 300),
 building_number text not null check(length(btrim(building_number)) between 1 and 50),
 apartment_number text check(length(btrim(apartment_number)) between 1 and 50),
 landmark text check(length(btrim(landmark)) between 1 and 300),
 latitude double precision not null check(latitude between -90 and 90),
 longitude double precision not null check(longitude between -180 and 180),
 revision bigint not null default 1 check(revision between 1 and 9007199254740991),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index menu_customer_saved_addresses_owner_idx on public.menu_customer_saved_addresses(auth_user_id,created_at desc,id);
alter table public.menu_customer_saved_addresses enable row level security;
revoke all on public.menu_customer_saved_addresses from public,anon,authenticated,service_role;
grant select(id,auth_user_id,address,building_number,apartment_number,landmark,latitude,longitude,revision,created_at) on public.menu_customer_saved_addresses to authenticated;
grant select(id,auth_user_id,address,building_number,apartment_number,landmark,latitude,longitude,revision) on public.menu_customer_saved_addresses to service_role;
create policy menu_customer_saved_addresses_self on public.menu_customer_saved_addresses for select to authenticated using(auth_user_id=(select auth.uid()) and (select private.menu_customer_has_verified_email_v1()));
create table private.menu_customer_address_tombstones(id uuid primary key,auth_user_id uuid not null references auth.users(id) on delete cascade,revision bigint not null);
revoke all on private.menu_customer_address_tombstones from public,anon,authenticated,service_role;
alter table private.menu_customer_address_tombstones enable row level security;
create function public.save_tux_menu_customer_address_v1(p_id uuid,p_expected_revision bigint,p_address text,p_building_number text,p_apartment_number text,p_landmark text,p_latitude double precision,p_longitude double precision)
returns public.menu_customer_saved_addresses language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare owner uuid:=auth.uid(); existing public.menu_customer_saved_addresses; saved public.menu_customer_saved_addresses;
begin
 if owner is null or not private.menu_customer_has_verified_email_v1() or not exists(select 1 from public.menu_customer_profiles where user_id=owner) then raise exception 'Verified account required' using errcode='42501';end if;
 if p_id is null or p_expected_revision is null or p_expected_revision<0 then raise exception 'Invalid address revision' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(owner::text,0));
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,1));
 if exists(select 1 from private.menu_customer_address_tombstones where id=p_id) then raise exception 'Address unavailable or changed' using errcode='40001'; end if;
 select * into existing from public.menu_customer_saved_addresses where id=p_id;
 if found then
  if existing.auth_user_id<>owner then raise exception 'Address unavailable or changed' using errcode='40001'; end if;
  if existing.revision in (p_expected_revision,p_expected_revision+1) and existing.address=btrim(p_address) and existing.building_number=btrim(p_building_number) and existing.apartment_number is not distinct from nullif(btrim(p_apartment_number),'') and existing.landmark is not distinct from nullif(btrim(p_landmark),'') and existing.latitude=p_latitude and existing.longitude=p_longitude then return existing;end if;
  if existing.revision<>p_expected_revision then raise exception 'Address unavailable or changed' using errcode='40001'; end if;
  update public.menu_customer_saved_addresses set address=btrim(p_address),building_number=btrim(p_building_number),apartment_number=nullif(btrim(p_apartment_number),''),landmark=nullif(btrim(p_landmark),''),latitude=p_latitude,longitude=p_longitude,revision=revision+1,updated_at=now() where id=p_id returning * into saved;
 else
  if p_expected_revision<>0 then raise exception 'Address unavailable or changed' using errcode='40001'; end if;
  if (select count(*) from public.menu_customer_saved_addresses where auth_user_id=owner)>=20 then raise exception 'Saved address limit reached' using errcode='22023';end if;
  insert into public.menu_customer_saved_addresses(id,auth_user_id,address,building_number,apartment_number,landmark,latitude,longitude) values(p_id,owner,btrim(p_address),btrim(p_building_number),nullif(btrim(p_apartment_number),''),nullif(btrim(p_landmark),''),p_latitude,p_longitude) returning * into saved;
 end if;
 return saved;
end $$;
revoke all on function public.save_tux_menu_customer_address_v1(uuid,bigint,text,text,text,text,double precision,double precision) from public,anon,authenticated,service_role;
grant execute on function public.save_tux_menu_customer_address_v1(uuid,bigint,text,text,text,text,double precision,double precision) to authenticated;
create function public.remove_tux_menu_customer_address_v1(p_id uuid,p_expected_revision bigint) returns void language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare owner uuid:=auth.uid(); existing public.menu_customer_saved_addresses;
begin
 if owner is null or not private.menu_customer_has_verified_email_v1() or not exists(select 1 from public.menu_customer_profiles where user_id=owner) then raise exception 'Verified account required' using errcode='42501';end if;
 if p_id is null or p_expected_revision is null or p_expected_revision<1 then raise exception 'Invalid address revision' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(owner::text,0));
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,1));
 select * into existing from public.menu_customer_saved_addresses where id=p_id;
 if not found then
  if exists(select 1 from private.menu_customer_address_tombstones where id=p_id and auth_user_id=owner and revision=p_expected_revision) then return;end if;
  raise exception 'Address unavailable or changed' using errcode='40001';
 end if;
 if existing.auth_user_id<>owner or existing.revision<>p_expected_revision then raise exception 'Address unavailable or changed' using errcode='40001';end if;
 insert into private.menu_customer_address_tombstones values(p_id,owner,p_expected_revision);
 delete from public.menu_customer_saved_addresses where id=p_id;
end $$;
revoke all on function public.remove_tux_menu_customer_address_v1(uuid,bigint) from public,anon,authenticated,service_role;
grant execute on function public.remove_tux_menu_customer_address_v1(uuid,bigint) to authenticated;
