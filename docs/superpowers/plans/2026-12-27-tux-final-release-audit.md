# TUX Final Release Audit Implementation Plan

> **For agentic workers:** Use independent isolated audit lanes and run focused regression before integrating. Use systematic debugging and TDD for any reproduced defect.

**Goal:** Validate the v0.1.5 candidate beyond the overnight baseline, especially offline-to-remote consistency, and close reproducible release-blocking defects before approval.

**Architecture:** Admin, Operations browser and Electron+SQLite, Menu and shared domain/transport in one repository; canonical Supabase PostgreSQL with authenticated command/RPC boundaries and outbox replay. Integrate changes only after lane-specific checks. Each lane uses independent synthetic fixtures; no production mutation or final data reset.

**Tech Stack:** React, TypeScript, Node, SQLite, Electron, PostgreSQL, Deno, Vitest, Playwright.

**Baseline:** PR #188, `daecf27df05d9c933936418846c969f736bf5b19`; 9 workflows passed, 2,451 Unit/Integration tests and 407 browser tests. `docs/qa/strict-seven-day-ledger.md` records specific passed and incomplete cases. The new audit is not a relabel of existing evidence.

## Global constraints
- Do not use paid services or mutate production records; do not merge/deploy before explicit approval. Preserve real catalog and all owner accounts. Do not remove historical accounting evidence or weaken authorization.
- Audit the actual app entry points and persistence paths; separate measured, synthetic, source-reviewed, proven native, and physical-device/provider-pending results.
- A stale snapshot must never overwrite canonical financial/stock history; operation identity/idempotency and authoritative revisions must be checked, not blind newest-timestamp-wins.
- Preserve approved UI standard: shared desktop panel and mobile-native layout, accessible semantic color/icon use, visible loading/error/recovery, no unnecessary features.

## Parallel lanes and acceptance tests
- [ ] **Lane 1: Offline/sync and business day.** Actual durable outbox and canonical server ingest: prolonged offline, restart, lost acknowledgment after commit, retries, stale/out-of-order aggregate revisions, clock skew and concurrent Admin changes. Verify no duplicate orders, payments, stock or expenses, no silent lost data, explicit recovery for blocked work; reproduce forgotten close and settle prior orders safely.
- [ ] **Lane 2: Finance, purchasing, inventory/catalog.** Assert exactly conserved money and units across Cash/InstaPay/split, delivery settle, supported cancellations, cost/recipe changes, paid/credit purchases and reversals, payroll/distributions and Cairo day boundaries; check cross-layer consistency and no double entry.
- [ ] **Lane 3: Database and security.** Native migration and constraints, authorization by role, session/credential lifecycle and rate limits, atomicity/concurrency, orphan references, indexes and safe backup/restore. No live brute force.
- [ ] **Lane 4: Performance/longevity.** Synthetic representative four-year workload; measure query plans/payload size/timing and memory or CPU where runner permits; prioritize unbounded or repeated reads, distinguish projections from measured results.
- [ ] **Lane 5: Windows release/recovery.** Clean install, plug-and-play sign-in, local data persists across crash/restart; real startup check/update progress/rollback and offline safe fallback where possible. Do not activate external update feed or bypass signing; if native Windows cross-version test blocked state it explicitly.
- [ ] **Lane 6: UI and end-to-end integration.** Actual rendered desktop, mobile and keyboard/error paths, Admin/Operations/Menu cross-app event lifecycle, receipts/PDF and WhatsApp manual UI. Menu pickup only. Physical printer, user hardware and Meta account remain distinct from simulated fixtures.

## Review focus
- Same outbox ID committed remotely but acknowledgment lost, then restarted offline: no duplicate and locally pending work preserved until reconciled.
- Different edits to same record while offline: explicit conflict or valid monotonic revision; no silent stale overwrite.
- Payment/stock ledger entries and day close consistent across UTC and Cairo date boundaries.
- Failed update must not remove durable local data or prevent offline launch with cached authorization.
- Multi-year history must not cause full-size transport every poll or indefinite request fan-out.

## Integration / Release gate
- Each lane returns evidence, reproducible findings (severity), patch/commit if implemented, and limitations; integrate only reviewed, disjoint changes and verify overlap.
- Run full unit/integration, lint/typecheck, build, migration contract checks, native PostgreSQL, browser and Windows candidate build where supported; record exact final commit and artifact checksums.
- No open reproducible P0/P1 findings or unexplained monetary/data duplication/loss. A physical shop device, actual receipt printer, real WhatsApp link and secure update delivery remain separate release acceptance where not observed.
- Deliver consolidated report and ask approval only before production rollout; do not claim universal correctness.
