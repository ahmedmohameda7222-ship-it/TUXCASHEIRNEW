# TUX Admin adaptive workspace Implementation Plan
> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:executing-plans, TDD and verification-before-completion.
**Goal:** Replace obsolete owner workspace presentation with coherent adaptive shell and Orders reference.
**Architecture:** Keep existing route and data owners. Shared sidebar and optional full-height master-detail panel; Orders uses scoped CSS and native controls; server unchanged.
**Tech stack:** React/TypeScript, existing Lucide, Wouter, CSS, Vitest/Playwright.
**Spec:** docs/superpowers/specs/2026-12-26-tux-admin-adaptive-ui-design.md
- [x] RED shell browser: toggle collapse, visible icon links with names, persistence on reload, no loss of destination scope. Implement in AdminShell/DesktopSidebar and owner CSS.
- [x] RED Orders browser: active and all metric controls send correct filters, revenue detail requires finance permission, Online orders label; implement authorized existing KPI view in OrdersPage and replace old metrics/toolbar CSS.
- [x] RED Orders browser: anchored full-height right inspector with expand/close, compact detail without list chrome, restore selected row; opt-in shared ResponsiveMasterDetail and replace old Orders inspector rules.
- [x] Replace item/total card nesting with aligned rows, normalize status labels, improve Online orders layout; verify long values, dark and narrow. Remove superseded selectors, preserve immutable print and operation flows.
- [x] Run typecheck, lint, focused/full browser regressions, deployment contract/runtime smoke, build size and compare. Capture actual visuals and self-review before any release.

## Verification record (local)
- RED: four new shell/Orders behavior tests failed against baseline after browser executable was ready; source implementation then passed. One mobile visibility collision with the compact header was caught and corrected at the source.
- 2,527/2,527 unit tests, 559 files; fresh focused 42/42 tests; typecheck and lint; Admin Vercel isolation and compiled Node dispatcher runtime smoke passed. Menu, Operations, Operations desktop and sync build checks passed independently.
- Full Admin browser suite: 611/611 on release candidate with final shared shell, panel, tokens and status contrast; 71/71 Orders/Shell on follow-on candidate covering focused return, label order, and visual acceptance; final compact Online orders layout covered by 5/5 targeted tests, including actual pending/accepted routing and both theme badge contrast. No unrelated changes after full run.
- Rendered real Chromium fixtures on desktop, tablet, phone, wide desktop, collapsed/expanded rail, detail and Online orders; 320/390/768/1440, light/dark, keyboard and 200% zoom checks. No real data involved.
- Build size (whole Admin static dist): 1,180,053 bytes baseline vs 1,193,808 bytes final. This is the build artifact, not full repository or installer size. Existing obsolete duplicated order-row, inspector and global order-only style rules were replaced; new icon and interactive features account for the small added bytes. Existing large Menu PNG and desktop source maps are separate from Admin; do not delete functioning assets to target an arbitrary total.
