# Simple Home Implementation Plan
> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:executing-plans; track steps.
**Goal:** Deliver the approved three-block operational dashboard.
**Architecture:** One shop-scoped Home read RPC shares Daily Close per-day financial projection instead of recomputing history. React consumes one polling query; canonical deep links preserve the exact business day and filters. No new dependencies.
**Tech Stack:** PostgreSQL, TypeScript, React Query, CSS, Playwright.
**Spec:** docs/superpowers/specs/2026-12-26-tux-simple-home-design.md
## Global constraints
- No production migration/merge; preserve permissions and existing receipt/restaurant workflows.
- Cairo business day, split tender, refund and active-order semantics must agree with Finance.
## Review focus
- Overnight active day, no day today, split tender, stale/unavailable source, wrong-shop authorization; test all.
### 1. Server and contract
- [x] Add failing isolated SQL assertions for overnight, payment totals, permission, pending and on-shift counts.
- [x] Extract the shared private Daily Close day projection; use it for the scoped Home RPC and existing Daily Close; expose GET reports?view=home, safe contract.
- [x] Run native-compatible SQL replay and existing daily close regression.
### 2. UI and navigation
- [x] Write Playwright expectations for only three groups, exact linked business day, permissions, refresh/error and adaptive layout; verify red.
- [x] Replace Home component and Home-owned stylesheet. Remove retired Home-only Targets and Owner Summary components/obsolete hooks subject to usage checks; preserve routes and Restaurant panel.
- [x] Exercise deep links for Daily Close payment and active orders (all-date active filter matching global active count), alerts and Staff.
### 3. Verification
- [ ] Build/typecheck/lint and targeted plus broad regressions; inspect actual 320/390/768/1440 light and dark screenshots, fix at source.
- [ ] Review diff, commit, push existing draft PR, verify remote HEAD; no merge or deployment.

SQL red: undefined read_admin_home_v1; green: isolated PGlite SQL and full migration chain (including exact shared projection, split/refund/cross-midnight and role isolation). Native CI pending after push.

Final targeted verification: 21/21 Chromium (including exact date and Active Orders drill-ins, restaurant account controls, stale refresh, narrow and dark layouts); 12/12 focused unit checks, 3/3 re-run for final server contract; Admin/API/E2E typechecks, Admin build, lint, security and deployment gates green. Whole-app unit run and exact remote CI pending.
