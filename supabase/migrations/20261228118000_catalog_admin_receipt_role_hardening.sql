begin;

-- Keep canonical catalog commands behind the service-role Edge boundary.
-- Explicit role grants may exist independently of PUBLIC grants on older projects.
alter table public.catalog_admin_command_receipts enable row level security;
revoke all privileges on table public.catalog_admin_command_receipts from public, anon, authenticated;
revoke all privileges (shop_id, command_id, auth_user_id, command_json, result_json, created_at)
  on table public.catalog_admin_command_receipts from public, anon, authenticated;
revoke all privileges on function public.apply_catalog_admin_command_v1(uuid, uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.apply_catalog_admin_command_v1(uuid, uuid, uuid, jsonb)
  to service_role;

commit;
