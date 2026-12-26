# TUX strict audit evidence ledger

Baseline: production main `597a00eaf1680b11ec70813f1daae174545549b4` (PR #186), exact application tree `f04898ccaf8d0b0157f6acee4cb32ee3d6be45b2`. All three Vercel deployments READY. Nine production migrations confirmed. Strict regression work is on an isolated local branch; no production merges or data reset permitted without approval.

## Preflight: owner and worker access (2026-12-26)
- Baseline full unit run: 527 files / 2,421 tests green (including new local SQLite first-PIN integration test). This is baseline coverage, not seven-day acceptance.
- Actual production administration: one active owner observed instead of five. Existing requested primary PIN returned HTTP 401; rate-limit window then blocked user after eight attempts. Remediated by explicit owner-approved provisioning with current server-side HMAC and PBKDF2 verifiers; no application security bypass or secret rotation. Five individual real Admin login calls returned HTTP 200 / OWNER / exactly one restaurant. Temporary branch-scoped input disabled; maintenance branch restored to baseline tree and not merged. No employee credentials changed for the initial collision. User's browser rate window expires approximately 23:24:19 CET.
- Tarek: explicitly requested test employee, created via authenticated real Admin command, PIN configured, initial detail returned success but no Operations worker existed. Provisioning command separately executed successfully, then verified linked/active worker and matching canonical verifier in production. No synthetic compensation or shift created. Source defect: StaffPage did not call `employee.provision-worker`; EmployeeDetailPage falsely displayed Ready for a PIN with missing worker. New code and focused tests correct this; not yet published.
- Login feedback conflated 401, 429 and server errors. New UI classification staged; no weakening of limiter.

## Acceptance matrix (not yet verified)
| Section | Current status | Evidence required |
|---|---|---|
| D1 normal mixed payments / stock / finance close | pending | Actual SQLite and PostgreSQL same-week fixtures |
| D2 concurrent checkout / retries | pending | Duplicate-free canonical commands, loss/replay |
| D3 missed End Day and actual overnight work | pending | explicit stale-day recovery, no accidental rollover |
| D4 offline/restart/multi-device/reconnect | pending | persisted SQLite and outbox, canonical remote merge |
| D5 delivery settlement + online orders | pending | canonical transition and payment/stock totals |
| D6 purchases, units, credit, cancellation | pending | actual accounting/stock equivalence |
| D7 attendance/payroll/reports/PDF | pending | saved wages, reconciliation, real reports |
| Cross-app integration, performance, security, UI | pending | repeatable full tests and browser evidence |
| Windows active updater, physical testing, Meta live | deferred | user-authorized follow-up after strict audit |

## Blocking Operations desktop login (23:24, preflight)
- Actual live logs show device bootstrap HTTP 200 and version-21 complete configuration HTTP 200 after worker sign-in. Exact current published bundle has 50 products, 13 imported PostgreSQL modifier IDs (legacy UUID bit pattern), 468 product-modifier links and a legacy inventory recipe ID. Current installed parser rejected the first modifier ID. Reproduced directly using actual authorized bundle; no production catalog mutations.
- Narrow compatibility fix accepts canonical 128-bit hexadecimal stored catalog identities only for existing modifiers and inventory references, rejects malformed/nil values, leaves strong shop/device/worker/command UUID constraints untouched. Actual version-21 bundle then parsed and persisted into blank SQLite, all modifier and recipe reference IDs preserved. Regression tests include synthetic stored IDs and checkout draft parsing. 16 focused tests green. The installed v0.1.1 contains the old parser and needs the rebuilt binary; not yet released.
