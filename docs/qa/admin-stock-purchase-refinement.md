# Admin Inventory and Purchasing refinement

Baseline 4239efbd1ab10d831d4f64f4b491de491ab9911e. Exact user-approved final refinement sections 4–6.

## Design and non-goals
- Quiet, familiar restaurant ledger; product register, variation 3/10, motion 2/10, density 6/10; use existing neutral surfaces, subtle dividers, established semantic colors. At a real counter, the worker sees stock and next safe action at a glance. No new business math, backend/schema/auth changes or decorative features.
- Stock inspector: available hero, actual stock status, on-hand/reserved row, threshold and cost, full-width Adjust/Waste, existing lazy read-only movements and purchase history. Edit/Delete inside keyboard-operable overflow with existing authority/confirmation. One-time Opening stock retains its current eligibility. List filter chips, compact search/sort, chevron.
- Purchase row: name, monetary value/status, and dated actor metadata as separate semantic fields; reflow by available space and effective reading width, never squeeze names or split digits. Preserve existing money formatter and exact amounts. Replace dropdown+search icon with one button opening a searchable selection sheet, canonical IDs unchanged, current/new choice distinguishable, no-result/cancel preserve draft and focus.
- Adjustment/waste: separate concise heading/item description, current/change/result, exact conversion, required reason, inline quantity validation tied to input, no posted action changes. Shared dialog shell by root.

## Execution plan and gates
1. Browser RED tests on existing fixture for stock hierarchy/overflow, filters, explicitly lazy movement read, validation association, narrow purchase row, and single searchable selection.
2. Implement minimal scoped TSX/CSS needed to pass; update prior assertions only for explicitly changed navigation/presentation. Preserve exact payload, permission and mutation failure tests.
3. Run focused GREEN, full Inventory/Purchasing serial sweeps, typecheck/lint, and actual normal viewport before/after captures at specified widths/light/dark/large text/reduced-height. Inspect images and correct defects; distinguish browser simulation from physical device.

## Verification record
- 6 new behavioral contracts intentionally failed against the original baseline before implementation. The full-screen return requirement separately failed at 443.8px sheet height before the full-screen opt-in. The existing required reason test was updated to measure the actual associated label, not a stale literal string.
- Lane source at 00bbffc3 plus root shared sheet/viewport changes: Chromium 158, one worker; 122/122 browser tests passed (5.0m, exit 0). This includes 96 regression cases and 26 representative viewport profiles, 13 each for Inventory/Purchasing: 320/360/375/390/430/768/1024/1280/1440, light/dark, 390 effective 200% root text, and 844x390 landscape. Captures used synthetic data, not production.
- Unit suites: 13 files, 51/51 tests pass. Admin TypeScript typecheck passed. Original scope and mutations remain tested, including exact item/supplier ID, normalized quantities, duplicate command protection, lost response, owner-only credit, and legacy purchase amounts.
- Independent integrated visual review identified a Purchasing Contacts tab hit-box overflow at 390 effective 200% text. Geometry regression reproduced 1 failure, 1 pass; scoped wrapping and a 44px minimum yielded 4/4 targeted passes (including both 360/390 normal layout anchors, four complete rows).
- Purchase filters had zero spacing between field blocks. Actual browser RED measured 0px, corrected scoped gap gives >=12px, short 360x430 viewport still exposes fixed Apply action; filter application/reset and search regression passed 1/1. This is a reduced-height proxy, not a physical software keyboard. No production writes or release deployment; physical iOS/Android and printer/provider testing remain distinct.
