-- Metadata-only defensive authorization invariant. Does not read application rows or invoke privileged commands.
do $$
declare
  role_name text;
  receipt_table regclass := 'public.catalog_admin_command_receipts'::regclass;
  command_function regprocedure := 'public.apply_catalog_admin_command_v1(uuid,uuid,uuid,jsonb)'::regprocedure;
begin
  if not (select relrowsecurity from pg_class where oid = receipt_table) then
    raise exception 'Catalog receipts must have RLS enabled';
  end if;
  foreach role_name in array array['anon','authenticated'] loop
    if has_table_privilege(role_name, receipt_table, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       or has_any_column_privilege(role_name, receipt_table, 'SELECT,INSERT,UPDATE,REFERENCES')
       or has_function_privilege(role_name, command_function, 'EXECUTE') then
      raise exception 'API role must not have direct catalog command or receipt privileges: %', role_name;
    end if;
  end loop;
  if not has_function_privilege('service_role', command_function, 'EXECUTE') then
    raise exception 'Canonical server command route lost its required execution privilege';
  end if;
end $$;
select 'PASS catalog command and receipt least-privilege metadata';
