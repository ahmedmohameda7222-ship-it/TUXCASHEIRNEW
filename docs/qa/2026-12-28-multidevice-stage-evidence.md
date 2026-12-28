# Staged multi-device protocol QA — 2026-12-28

The implementation remains disabled. No public RPC, app grant, client activation, deployed migration, or Business Day closure was performed.

## Test-first original local work

- Diagnostic patch: 4 expected failures RED, then 22/22 targeted tests GREEN; 2,736/2,736 exact source unit suite (559 suites) and application typecheck GREEN. That independent patch was delivered separately.
- New protocol SQL acceptance RED on actual PGlite 17.5 after all 300 baseline migrations replayed: `relation "private.operations_multidevice_presence" does not exist`.
- First implementation fixture exposed real existing immutable placement subtotal trigger; fixed fixture to materialize actual order/item/payment and required expected command event kind + authenticated worker actor, not an arbitrary matching command ID.
- PGlite 17.5: 301/301 migrations replayed, protocol acceptance passed.
- Native PostgreSQL 17.12 x86_64: 301/301 migrations replayed, actual receipt acceptance passed, independently connected races observed the database advisory lock wait, and SHA256 genesis matched independent Node calculation.

Observed native command output before cloud reset (excerpt):
```
PostgreSQL 17.12 on x86_64-pc-linux-gnu, compiled by gcc (Ubuntu 7.5.0-3ubuntu1~18.04) 7.5.0, 64-bit
Applied 301 migration files in isolated PostgreSQL
PASS private writer uniqueness, scoped presence, exact queue/receipt idempotency, admission fence and exact journal proof; no actual close
PASS native complete protocol acceptance
ERROR: TUX_MULTIDEVICE_WRITER_ALREADY_CLAIMED [expected competing writer]
PASS concurrent writer activation: second transaction waited on real advisory lock and failed after first commit
PASS coincident duplicate command id: one durable admission, exact retry result
ERROR: TUX_MULTIDEVICE_ADMISSION_FENCED [expected late admission]
PASS concurrent seal/admission: late command blocked; earlier command still claimable for draining
PASS cross-language SHA-256 genesis
```

The test DB was isolated at loopback, disposable, with provider test stubs. Real business data was not queried or modified.

## Persistence interruption and exact-source gate

Execution environment reset before the original stage files and full native log could be hashed/uploaded. The SQL migration and acceptance test here were recovered from recorded source and dependent edits; the architecture specification was reconstructed. Therefore, these exact persisted blobs still require fresh unit, native PostgreSQL migration/concurrency and integration verification. Do not equate the prior original local test pass with proof of bit-for-bit identity of restored blobs.

- Recovered migration Git blob: 081b66726bbaf8d5c72cc91dc3ba4ad5f7347c7c
- Recovered fixture Git blob: 176b940250a5ffd992c8440b0853de21eafa5219
- Reconstructed specification Git blob: f0f9128715f093711d6cbae5638fe889c600c2e3
- Updated native migration harness: 3db4a3f8dbb212c7240163f444242b711bf33257
- Baseline: 89ab69f47d1674c7d97bdcacab1af6b0f4cbdd44

The migration includes private owner-only staged writer/queue/journal functions. The recorded JOURNAL_VERIFIED state is not financial close or handoff authority. Client-side durable protocol, actual worker auth/attendance, mobile projections/online command gateway, seal readiness/draft proof, direct purchase/online-order/financial fences, server-confirmed reconciliation, legacy client isolation, and two-device end-to-end testing remain release gates. Do not merge this stage into a production release.
