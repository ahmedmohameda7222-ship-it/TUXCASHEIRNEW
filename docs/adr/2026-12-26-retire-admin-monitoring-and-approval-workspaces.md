# Retire dedicated Admin monitoring and second-owner approvals

**Decision:** remove Audit Log, Alerts, Devices / Operations (including its child routes), Approval Rules, and Approvals from Admin. All owners already share the same owner permissions and may act directly. Cashier and worker access remains separate. Settings stays.

- Removed page modules, navigation, retired read/aggregation endpoints, and runtime approval creation/decision/runner code. Replaced command routing with the existing authorized direct mutators. Retired routes return Not available; retired API requests return 404 rather than falling through to order data.
- Real low/out-of-stock and failed-order warnings remain in the relevant business views. Audit writes, historical references, financial/inventory ledgers, canonical catalog publishing, worker/device enrollment, printing, offline sync, idempotency, scoped auth and sensitive actor reauthentication remain.
- The forward migration `20261226100000_retire_admin_approval_workflow.sql` retires active rules and prevents new approval requests; it preserves historical rows. It explicitly fails if any requests are PENDING, APPROVED, or EXECUTING. Before rollout, check and resolve any such requests through their existing workflow with explicit business authorization. Do not silently execute, reject or delete them. Apply the migration before the new application version, including earlier unapplied migrations in order.
- The UI still refuses to present a legacy non-applied receipt as success during an incompatible rollout. No second-owner PIN or approval action is exposed.

## Local verification

- All three app builds and full monorepo typecheck/lint passed. Unit suite: 2,367/2,367.
- Admin Chromium: 375/376 on initial full run; remaining test assumed Audit Log should be visible. Corrected that obsolete expectation; desktop and mobile recheck both passed (376 unique scenarios verified). Previous interim failures in Finance and Settings also passed on the full run.
- Menu Chromium: 22/22. Operations Chromium: 106 passed, 69 existing viewport-conditional skips; separate branch PIN/device enrollment matrix 6/6. Browser suites use isolated fixtures, not production.
- Actual isolated PostgreSQL 19: all 234 existing migrations + retirement migration applied. Verified preflight failure/atomicity with open requests, historical request retention, blocked new requests/rules, independently executed withdrawals by two owners with idempotent retry, stock adjustment and altered-payload rejection, catalog price change publishing into canonical product and Operations config version.
- Existing `test:migrations` CLI suite is separate and requires TEST_DATABASE_URL and psql; this environment used direct PostgreSQL driver execution instead for the above database evidence. Current state is local-only: no production changes, push, merge, or deployment.
