# TUX Admin — Orders simplification
Approved product context: one small restaurant, five owners with Admin access; cashier and three workers operate the separate Operations app. Home is deliberately deferred until all ordinary Admin pages are reviewed. Baseline: draft PR #178, tree at `f5a991ba0bb76ab5a56244bb7c9cd4d11bf7ad9d`.

## Ordered decisions
- Keep the existing authenticated shop scope and its backend authority. Default to the Cairo calendar day, with Yesterday, Custom date/time and All dates available; status and source filters are directly reachable. No calendar or paid-state semantics silently altered.
- Three metrics, not four. The server-authoritative average order value and existing order CSV export are accessible from the authorized sales Reports section, not the Orders workspace.
- Unselected desktop has a full-width list. Selected order opens one right-side inspector; narrow layouts use the existing single-pane detail. Payment labels come from shop- and page-scoped immutable payment snapshots, including split methods; no inference from order source.
- One contextual Actions disclosure exposes only the pre-existing eligible operations and print. The existing reauthentication, approvals, payment policy, idempotency, stale revision, reason and business invariants remain intact. No deletion of historical records, no new order creation in Admin.
- Condense item totals, fulfillment and customer facts. Financial and inventory facts, identity and audit detail remain available on demand and preserved for print/support instead of duplicated in daily view. Financial correction states/reasons remain visible when present.
- Online requests are read-only by default for pending website orders. Hide technical IDs and raw JSON from normal presentation, show actual submitted item snapshots when available, and link accepted request to its single canonical order. Operations retains processing duties.
- Visual QA covers actual Chromium desktop/mobile, light/dark, cold/warm, keyboard actions and no horizontal overflow. Three metric cards use the whole row; detail is not allocated empty space when no order is selected.
- Previously paused Finance visual work is reconstructed on top of the verified branch: distinct available vs pending money, three performance metrics, read-only cash reconciliation summary/table and separate shortages/overages, responsive three-section navigation, exact scoped transfer endpoint labels. The Production database was restored previously; no new SQL was applied in this work.

## Deployment boundary
The app changes here use the existing Production schema. All locally executed DB scripts from the prior recovery remain isolated. The historical pending replay migration must never be applied alone, and no new Production migration is part of this visual deployment. The exact reconciliation migration requires its own approved transaction and remote verification.

## Verification
Local Admin full matrix first pass: 535/537 (all opt-in P03 cases enabled). The two failures were resolved as a UI redundancy and an obsolete expectation for the now intentionally hidden empty inspector. Final scoped run: 106/106 passed (Orders, integration, Finance, Reports), including both previous failures and the new read-only website request navigation case. Combined evidence accounts for all 538 Admin scenarios across runs; no unresolved failures. Final unit suite: 559/559 files and 2,527/2,527 tests passed; typecheck and lint passed. Actual desktop and mobile captures inspected; no horizontal clipping in verified viewports.
