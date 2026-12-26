-- TUX owner-authorized single-owner workflow. Preserve every historical request,
-- rule and audit entry. Never execute, approve, reject or delete an open
-- financial/operational command implicitly during a software deployment.
begin;
lock table public.admin_approval_rules in access exclusive mode;
lock table public.admin_approval_requests in access exclusive mode;

do $$
declare
  outstanding bigint;
begin
  select count(*) into outstanding
  from public.admin_approval_requests
  where status in ('PENDING','APPROVED','EXECUTING');
  if outstanding > 0 then
    raise exception 'admin_approval_retirement_open_requests: %', outstanding
      using errcode = '55000',
      hint = 'Resolve or explicitly reject each outstanding request using its existing policy before applying this migration. No commands were executed.';
  end if;
end $$;

update public.admin_approval_rules set active = false, updated_at = now() where active;
alter table public.admin_approval_rules
  alter column active set default false,
  add constraint admin_approval_rules_retired_ck check (not active);

-- Block old clients, service RPCs and accidental reintroductions from creating
-- another approval. Existing foreign keys and historical evidence are intact.
create or replace function private.block_new_admin_approval_request_v1()
returns trigger
language plpgsql
set search_path = pg_catalog, public, private
as $$
begin
  raise exception 'admin_approval_workflow_retired' using errcode = '55000';
end;
$$;
revoke all on function private.block_new_admin_approval_request_v1()
from public, anon, authenticated;
create trigger admin_approval_requests_retired
before insert on public.admin_approval_requests
for each row execute function private.block_new_admin_approval_request_v1();

commit;
