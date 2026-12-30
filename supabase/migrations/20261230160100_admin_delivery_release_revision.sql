-- A release toggle changes the authoritative configuration even though it does
-- not publish a new Operations bundle. Queue only the affected shop revision;
-- the existing deferred, tenant-scoped publisher emits a content-free hint.
create trigger tux_invalidate_insert
after insert on private.public_delivery_release
referencing new table as new_rows
for each statement execute function private.tux_queue_invalidation_v1('configuration','shop');

create trigger tux_invalidate_update
after update on private.public_delivery_release
referencing old table as old_rows new table as new_rows
for each statement execute function private.tux_queue_invalidation_v1('configuration','shop');

create trigger tux_invalidate_delete
after delete on private.public_delivery_release
referencing old table as old_rows
for each statement execute function private.tux_queue_invalidation_v1('configuration','shop');
