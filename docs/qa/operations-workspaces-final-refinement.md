# Final Operations workspaces refinement (spec §11–12)

Base `4239efbd1ab10d831d4f64f4b491de491ab9911e`. Local browser-only fixture: synthetic shop and worker, IndexedDB, local preview, external requests denied. Nothing was deployed, merged, published, sent to customers, or written to production. No database/domain/sync/printer/security/payment changes. Design register: product utility, compact transaction station; visual density 6/10, design variance 2/10, motion 1/10. Kept TUX token colors and typography; used content-aware reflow, clear hierarchy, limited surfaces.

| Scope | Original issue | Implemented | Verified |
|---|---|---|---|
| Incoming web orders | duplicate empty copy, technical sync badge/warning; processing was double-counted as waiting | Compact waiting count separates PENDING from PROCESSING; saved inbox warning, real retry via existing client.load. Empty has no duplicate empty panel. Pending-only details default collapsed, processing default open; toggle keeps card/form mounted. Unknown initial local read is not shown as a verified empty inbox. | Red SSR 2 failures → green; local cached pending fixture, collapse/expand, retry preserves request details & review action; no actual review mutation or provider call |
| Board statuses | labels/CSS rail at narrow width | Content-aware segmented layout; 2×2 at 320px, width and accessible selection remain intact | 320 fixture, status tab hit widths ≥44px at nine viewport widths, no horizontal document scroll under normal sizing |
| Expense | duplicate form title, oversized blank state/total, compressed long rows | Concise business-day total, explicit unavailable/loading ledger state (no invented zero), description/amount/payment source, collapsible existing note without draft loss, ledger directly below, long rows reflow | Exact unit and actual fixture expense 25 EGP saved with note after collapse/reopen, 12,345.67 EGP bilingual long description remains readable; ledger scroll, all 9 widths |
| Bulk Stock | oversized separate Current Stock line, three-line Add Stock dialog, conversion before unit | Compact name/current physical balance, unit-specific existing Finished 1 actions, Add Stock title and separate item subtitle, quantity & unit before live conversion, mobile bottom sheet with scroll, Cancel and Escape plus focus restoration | 2 bags added, one bag finished, Undo restores 2, actual whole-unit conversion displayed before commit; 320/390 sheet, both rows across all widths. Existing zero/negative physical recording semantics unchanged |
| End Day | repeated large summary blocks, narrow amounts, uncertainty wording | Compact completed/cancelled/returned and expense rows, grouped Expected/Counted/Difference for each method, direct variance reason requirement. Count-first blind reconciliation preserved, no invented summary counts before preview. | Actual Cash count 15 vs expected 0; difference +15, close disabled until reason, reason enables close, local day closed; 390 and short 320 confirmation. Existing reason codes and signed variance unit tests unchanged |

## Exact test evidence
- Baseline 3 new scenarios: 2 passed (existing workflow), 1 expected failure (compact retry missing). 2 SSR intended failures (summary count and saved warning). Baseline 9 screenshots preserved.
- Final scoped sequential Chromium run 5/5 plus separately rerun exact 320px dark large-text Board 1/1; includes all original workflows, saved populated offline inbox and nine-width matrix. Actual browser-backed viewport sizes 320/360/375/390/430/768/1024/1280/1440, light/dark, 390/640 200% root text proxy, desktop/mobile/landscape, 390/420 focused-input height proxy. Existing 125 Operations test files / 683 tests pass.
- Normal screenshots demonstrate 320 incoming summary around 89px vs historical ~228px. Item status controls intentionally two rows, not overflowing. Actual before/after 390 expense total/form/ledger and stock dialog; End Day on 390 and 320. No live receiving or real closure.
- Root shell ownership: at 200% root text on exact baseline clone, header worker label and global bottom nav overlap; conveyed to shell lane. The scoped workspace main panels fit. Exact 320px dark root font32 Board verified mainWidth=296, mainScroll=296, documentWidth=320, all four tabs ≥44 px and text inside; final combined shell must still be verified by root. Root text and reduced viewport are browser proxies, **not physical keyboard, installed device, native zoom or accessibility completion**.
- A true provider/network inbox retry not verified; local browser mocked unavailable route and retained saved inbox are verified. No paid services. Actual multi-method reconciliation covered by existing Operations regressions/unit tests but focused single-method fixture only. No production customer names.

Commands:
```sh
npm run typecheck -w @tux/operations
npm run typecheck:e2e
./node_modules/.bin/vitest run apps/operations
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/tmp/chromium TUX_WORKSPACES_PORT=4324 TUX_WORKSPACES_EVIDENCE=/tmp/workspaces-after ./node_modules/.bin/playwright test --config playwright.workspaces-refinement.config.ts
```
The dedicated config is single-worker and isolated on port 4324.
