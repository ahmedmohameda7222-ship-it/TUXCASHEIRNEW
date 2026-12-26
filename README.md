# TUX

One TypeScript npm-workspaces repository for TUX's restaurant software. It contains three apps that share one canonical shop/catalog/order model:

- **Admin** (`apps/admin`): owner management of Orders, Catalog, Inventory, Purchasing, Customers, Staff, Delivery, Finance, Reports, WhatsApp and Settings.
- **Operations** (`apps/operations`): cashier POS, local-first orders, inventory and shift workflows. Desktop wraps the same renderer in `apps/operations-desktop` (Electron + SQLite); browser uses IndexedDB.
- **Menu** (`apps/menu`): customer-facing menu and checkout, reading the published catalog and submitting orders through trusted endpoints.

Admin is separate from the cashier app. Owners act directly; dedicated Audit Log, Alerts, Devices / Operations monitoring, Approval Rules and Approvals workspaces are retired. Important stock/order warnings and immutable accounting/audit history remain. See [retirement decision](docs/adr/2026-12-26-retire-admin-monitoring-and-approval-workspaces.md).

## Start locally

Use Node.js 20.19+ (see `package.json` for the supported range) and npm:

```bash
npm ci
npm run dev:admin
npm run dev:menu
npm run dev:operations
```

The development-only provisioning tool is `npm run dev:provision`. It must never be used with production data.

## Verification

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:e2e:admin
npm run test:e2e:menu
npm run test:e2e
npm run test:migrations # local loopback PostgreSQL, TEST_DATABASE_URL and psql required
```

The Windows packaging command `npm run package:win` creates an unsigned x64 development installer. It does not imply production code signing.

## Source of truth

- [Architecture](docs/ARCHITECTURE.md), [data model](docs/DATA_MODEL.md), [offline/sync](docs/OFFLINE_AND_SYNC.md).
- [Operations product contract](docs/TUX_V2_Operations_Master_Approved_Plan.md); [catalog authority](docs/superpowers/specs/2026-09-07-tux-canonical-catalog-authority-design.md); [Admin UI decisions](docs/superpowers/specs/2026-12-26-tux-admin-adaptive-ui-design.md); [Admin UI engineering standard](docs/TUX_ADMIN_UI_ENGINEERING_STANDARD.md) (required before visual work).
- [Migration policy](docs/MIGRATIONS.md) and [remote migration ledger](docs/deployment/SUPABASE_REMOTE_MIGRATION_LEDGER.md). Migrations are append-only and production changes require explicit authorization.
- App-local deployment contracts: [Admin](apps/admin/DEPLOYMENT.md), [Menu](apps/menu/DEPLOYMENT.md), [Operations](apps/operations/DEPLOYMENT.md).
- [Test strategy](docs/TEST_STRATEGY.md), [CI](docs/FAST_CI.md), [repository governance](docs/REPOSITORY_GOVERNANCE.md).

Historical completed execution plans, obsolete Menu assets and local-only patch scripts are available in Git at pre-cleanup commit `89b1b6117645115cecb9bf6a4a5e06796b46183e`, not active implementation instructions. Do not copy old fallback prices or retired Admin workflows back into the application.
