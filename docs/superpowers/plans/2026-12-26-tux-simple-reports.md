# TUX Simple Reports Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax.

**Goal:** Replace 22 UI destinations with four authoritative, printable owner reports using the approved design.
**Architecture:** Add one narrowly scoped read model and report drill-down API alongside retained historical server dependencies, use one shared discriminated response on the frontend and in PDF rendering. Keep read-only report semantics, domain grants and Cairo boundaries intact.
**Tech stack:** PostgreSQL/Supabase, TypeScript, React, Vite, existing BFF, Vitest/Playwright.
**Spec:** docs/superpowers/specs/2026-12-26-tux-simple-reports-design.md

## Global constraints
One Maadi shop; no fake facts; no receipt/Settings changes in this plan; no duplicate cards/UI; no legacy data deletion; no production writes. Approved A4 mock is normative for exported report; same data source for screen and PDF. No hidden or unsupported fields.

## Review focus
- Split tender and refunded orders must not double-count net sales or order count.
- Historical missing cost/recipe coverage must make profit unknown, not zero.
- Direct purchase values and normalized unit quantities, not retired purchase orders; no double deduction.
- Dates and UTC boundaries must obey Cairo, and Sunday week start; no silent truncated data or report export.
- Permission/scope checks, denied cross-shop drill-down, Arabic names and long tables, error/loading states, and mobile layouts.

### Task 1: Canonical data + BFF
- [ ] Write RED SQL/API tests covering split tender, recognized sales, refunds, product/fact grouping, incomplete cost, paid salaries, direct purchase/units, restricted shop.
- [ ] Implement simple typed read model under new migration using `packages/admin-contracts/src/simpleReports.ts` contract and `apps/admin/server/reports/simpleReportApi.ts`, dispatch GET view simple / simple-orders and POST simple-pdf from reportApi.ts. Use canonical DB objects and preserve legacy consumers; postpone use of unsupported metrics with explicit null rather than fabrication.
- [ ] Verify fresh migration chain, focused tests and typecheck. Document any precise blockers.

### Task 2: Four responsive Reports screens
- [ ] Write focused RED tests for four choices, dates, actual aggregates, drill-in, loading/empty/error, single PDF, and mobile/desktop.
- [ ] Replace old Reports frontend owner components and dead CSS/hooks; use shared contract, `GET ...?view=simple&shopId&area&from&to`, `view=simple-orders` for sales group. PDF POST view simple-pdf. Restore links to actual sources and no false KPI interaction. Keep only genuinely shared consumer functions.
- [ ] Run real Chromium approved widths and visually inspect output.

### Task 3: PDF export
- [ ] Write RED renderer tests for four area types, A4, actual original TUX logo, multiple-page tables, non-ASCII names, negative/missing values.
- [ ] Implement renderSimpleReportPdf(response, options) using the approved mock visual design. The selected area PDF uses the same canonical data, truthful pagination, no demo text. Keep existing renderer only where actual other consumers require it.
- [ ] Render and inspect actual report PDF from fixture; verify page contents and export handling.

### Task 4: integration
- [ ] Review changed sources and no stale UI entry points; run fresh full unit, build, typecheck, lint, migration checks, real PostgreSQL and Chromium tests.
- [ ] Commit and synchronize same draft PR branch after verification, no squash/deploy.
