import fs from 'node:fs';
import assert from 'node:assert/strict';
const sql = fs.readFileSync(
  'supabase/migrations/20261226100000_retire_admin_approval_workflow.sql',
  'utf8',
);
assert.match(sql, /lock table public\.admin_approval_rules in access exclusive mode/i);
assert.match(sql, /lock table public\.admin_approval_requests in access exclusive mode/i);
assert.match(sql, /where status in \('PENDING','APPROVED','EXECUTING'\)/);
assert.match(sql, /raise exception 'admin_approval_retirement_open_requests/);
assert.match(sql, /update public\.admin_approval_rules set active = false/);
assert.match(sql, /constraint admin_approval_rules_retired_ck check \(not active\)/);
assert.match(sql, /before insert on public\.admin_approval_requests/);
assert.doesNotMatch(
  sql,
  /\b(?:delete from|truncate|drop table|update)\s+public\.admin_approval_requests/i,
);
assert.doesNotMatch(sql, /\b(?:delete from|truncate|drop table)\s+public\.admin_audit_events/i);
for (const file of ['approvals.ts', 'audit.ts'])
  assert.equal(fs.existsSync('apps/admin/api/admin/' + file), false);
const routes = JSON.parse(fs.readFileSync('apps/admin/vercel.json', 'utf8')).routes;
for (const path of [
  '/api/admin/approval-rules',
  '/api/admin/alerts',
  '/api/admin/operations-health',
]) {
  assert.equal(
    routes.some((r) => r.src === path),
    false,
  );
}
assert.ok(routes.some((r) => r.src === '/api/admin/(.*)' && r.status === 404));
console.log('Retired workflows: fail-closed migration and removed public routes verified.');
