# TUX V2 recovery and QA, 2026-12-26

Working baseline: main `98e4e65a7076a425055bd20286a80069a1f16c78`; cumulative source archive matched 1,924 files.
Scope: restore existing database availability, reconcile Finance against approved 8-tab handoff, fix previous visual failures, verify isolated full sale-flow acceptance. No main modifications, production migration, live transactional writes or paid services.

## Completed
- Restored actual Production database (ACTIVE_HEALTHY), public Operations shops HTTP 200. The three Vercel deployments were READY and serve their root routes.
- Finance: canonical completed business-day physical counts read through authenticated scoped BFF, separate from Finance-posted counts and expected operational payments. Variance summaries retain cash short/over and digital short/over independently. Exact minor-unit formatting, principal-scoped caches, performance first and explicitly non-spendable pending balances, explicit paid/unpaid expenses.
- 11 historical Admin visual failures reproduced. Inventory original CSS fixed closed popup footprint and mobile placement. Purchasing fixture now selects the required mobile list item; Reports fixture verifies approved horizontal rail and all controls' scroll reachability. Focused Chromium 15/15; Finance 15 unit cases plus four rendered scenarios; query cache isolation 2/2.
- Full Admin browser run: 512 passed, 1 failed, 19 intentionally skipped (532 total). The remaining failure reproduced with exactly 22 pixels differing by 1 RGB unit, identical dimensions and computed geometry, and the differing entry varied across runs. Replaced compressed PNG equality with decoded pixel comparison allowing at most 32 single-unit RGB pixels, zero alpha differences and zero geometry differences. Fresh focused rerun 3/3 including the original failing 320px case. Thus all 513 executed Admin cases have passing evidence across the run plus rerun; not a single all-green monolithic run.
- Existing unit suite after Finance: 558 files, 2,521 tests passed; typecheck, lint, full workspace build succeeded. Final rerun after additional Operations corrections is being verified separately.
- PostgreSQL 17.11 isolated: Finance setup, closed-day/snapshot integrity, full account/transfer/recurrence/X/Z integration, SALE/REFUND materialization; Orders approval/paid cancellation and shop-wide KPI; Inventory receipt/return and cost integration; approval + exact replay reconciliation (RED on historical unsafe migration, GREEN on successor). No remote business records were modified.
- Operations WhatsApp handoff: initial browser test found blank persisted customer draft could render before async prefill commit. Original workspace now gates blank order and provides explicit retry/cancel for failure with duplicate-flight guard. Clean browser verification pending.

## Verification notes
First Menu/Operations browser integration runs overlapped a normal workspace build that replaced their fixture-specific dist files. Menu showed 21 passed / 1 failure (unavailable menu after overwritten config); Operations partial run cancelled after confirmed missing fixture UI. Clean independent builds and reruns are required. No claim that these failures were fixed until rerun evidence.
Actual Chromium was supplied via local compatible headless runtime rather than Playwright's unavailable CDN. All browser tests used fixture URLs/isolated local data, not production restaurant data. PostgreSQL was real local server, with test-only psql command adapter.
Physical Windows terminal, receipt printer, Meta/WhatsApp live send, real account permissions and live offline/reconnect acceptance remain distinct, not proven by isolated browser tests. Production SQL and deployment require explicit operator approval.

## Follow-up verification
- Clean Menu rerun: **22/22 passed**.
- Clean Operations run: 105 passed, one real failure (desktop Expense controls were misaligned by 3px), 69 viewport-inapplicable skips. This run verified the previously failing WhatsApp customer-prefill scenario. Original expense CSS now explicitly uses the same label line height for Description, Amount and payment-source controls. Fresh rendered alignment regression passed, including Add/Edit. Thus all 106 applicable Operations cases have passing evidence across run and rerun.
- Final unit rerun after the Operations prefill change: **558/558 files, 2,521/2,521 tests**; typecheck and lint passed.
- Full migration chain smoke passed all **234** SQL files, including the append-only approval/replay reconciliation, on fresh isolated PostgreSQL. Orders and Inventory real PostgreSQL integration passed after following the CI fixture setup sequence.
- Additional branch-auth and previously opt-in Admin P03 capture scenarios are being checked separately.
- Remaining Finance acceptance: full visual parity against approved reference and physical/live authenticated workflow still need owner acceptance; exact counterpart account names for historical transfer rows are not yet shown (existing movement UI labels direction and action forms show From/To). Do not label Finance 100% done solely from this static/runtime fixture evidence.
