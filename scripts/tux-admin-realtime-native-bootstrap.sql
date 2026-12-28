-- Test-only provider boundary. Never used against hosted Supabase.
create schema if not exists realtime;
create table realtime.messages(id bigint generated always as identity primary key,topic text not null,extension text not null default 'broadcast',event text not null,payload jsonb not null,private boolean not null default true);
alter table realtime.messages enable row level security;
grant usage on schema realtime to anon,authenticated,service_role;
grant select,insert,update,delete on realtime.messages to anon,authenticated;
grant usage on sequence realtime.messages_id_seq to anon,authenticated;
create function realtime.topic() returns text language sql stable as $$ select current_setting('realtime.topic',true) $$;
create function realtime.send(p jsonb,e text,t text,private boolean) returns void language plpgsql security definer set search_path=pg_catalog,realtime as $$begin
 if current_setting('tux.fixture.broadcast_failure',true)='yes' then raise exception 'provider unavailable';end if;
 insert into realtime.messages(topic,event,payload,private) values(t,e,p,private);
end$$;
-- Simulate unrelated broad policies: our namespace must still deny mutation
-- and cross-topic reads even if another application uses them.
create policy fixture_broad_realtime on realtime.messages for all to anon,authenticated using(true) with check(true);
