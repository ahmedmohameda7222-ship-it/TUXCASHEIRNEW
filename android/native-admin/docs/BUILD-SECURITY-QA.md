# Native Android build security verification (staged, 2026-12-28)

No release credentials, live service, production signing, or publishing were used.
The app sources, package ID, updater trust model, API contracts and business functionality remain unchanged.

## Verified toolchain

- Previous exact native source: f37bf3b891ba9f0d17204d87a951bf478d260b23 (Gradle 8.9, Kotlin/Compose 2.0.21, AGP 8.7.3).
- Patched toolchain source: 6e5b60ef34c683167964339eee097264b3992c11 (Gradle 8.14.9, stable Kotlin/Compose 2.4.21, unchanged AGP 8.7.3). Publisher wrapper JAR SHA-256 `ad16bca46cb71bb5887c546860d93992aeee35c1fdaf4a242b0a612375d937e0`; distribution SHA-256 `a74b0d619ee5e00f660528209c00d653b176ff2bdd98f449573c5817c74cb8ff`. Both independently verified.
- Official [Gradle release notes](https://docs.gradle.org/8.14.9/release-notes.html) list patched repository fallback, daemon and code-generation advisories. [Kotlin compatibility](https://kotlinlang.org/docs/gradle-configure-project.html) covers AGP8.7.3/Gradle8.14.9 for KGP2.4.21. Stable KGP fixes GHSA-r937-wjx7-w2jp.
- Actual Android35 native UI runner [52385891740](https://github.com/ahmedmohameda7222-ship-it/TUXCASHEIRNEW/actions/runs/52385891740) passed 28 JVM tests and 10 emulator instrumentation runs, real rendered screens and APK build. Debug APK SHA-256 `d5aaedaf8b9460b2d66be61f8b2e898750340d7fe3c3a20fc5b56a93e08f5c31`.

## Actual prior-build signed update acceptance

Supplemental QA-only source e261f8aefa12a314f9f055e906a93ef10330d8b2, [signed Update QA run 52387478205](https://github.com/ahmedmohameda7222-ship-it/TUXCASHEIRNEW/actions/runs/52387478205), passed a real 112→113 upgrade. The old APK was built from exact f37 source using old tooling; the new APK from patched tooling. Both used one disposable signing identity and local isolated HTTPS fixture. A real user-facing Android per-app permission settings screen and real OS PackageInstaller confirmation were exercised. Same package UID and signer, preserved encrypted Keystore token, command and private file; PIN screen after current-version check. Artifact 18087374025 SHA-256 `176d5b6035d4a158b4a5d9d51c9e67158c71c863fea86fa5ffaebc53343225c5`.

The earlier QA runner 52385891742 correctly failed closed at Android's app-install permission prompt despite a flaky adb appops pregrant. The regular QA harness now exercises the actual permission flow instead of pregranting it. Product updater authorization, signature/hash validation and OS confirmation were not weakened. Future normal updater runs retain the existing same-source old/new fixture; the supplemental exact prior-source proof is separately preserved.

## Dependency inventory and residual scope

Two independent clean Android dependency inventory jobs in [run 52388164051](https://github.com/ahmedmohameda7222-ship-it/TUXCASHEIRNEW/actions/runs/52388164051) independently generated identical candidate verification metadata and application lock; strict graph reread passed in both. Verification metadata SHA-256 `e55322d49df5c082e0e86e75c29bb5fb0ec6f6be48dbf0012524b5c822a74383`, lock SHA-256 `db262bd370e71e908f91e949db0fec9e6277bbcaf42e2cbfa783f38b655a17a6`. 385 resolved components, 654 artifacts/checksums; one SHA256 per artifact, no exceptions, metadata verification true. Release runtime and update QA runtime each have 88 coordinates; graphs match across runs.

Official GitHub reviewed Maven advisory API queried all 385 exact coordinates in 20 batches without failure. 61 IDs returned including one vendor-withdrawn; 60 active: three critical, 24 high, 31 moderate and two low. **Zero matches in releaseRuntimeClasspath or updateqaRuntimeClasspath.** Old AGP 8.7.3 build/plugin/Unified Test Platform dependencies still include Netty 4.1.93, Bouncy Castle 1.77, protobuf 3.22.3, Guava 32.0.1 and others. Critical IDs GHSA-c4c3-7fpv-j4q5, GHSA-9pwp-9qqc-pr26, GHSA-574f-3g2m-x479. These are build/test dependencies, not shipped APK runtime; keep the advisories open. Official AGP 8.13.2 still uses old Bouncy Castle 1.79 and grpc-netty, so a minor AGP change is not a complete remediation. No risky dependency overrides or major upgrade were applied.

Keep single-tenant ephemeral CI, no untrusted certificates/archives/network services, protected credentials, no shared caches and no production keys in QA. Candidate Gradle lock/checksum enforcement is separately tested; metadata generation alone is not proof of artifact authenticity, and strict full APK validation is required before enforcement. This is not a zero-vulnerability declaration. Recheck upstream fixes and record the approved build-only residual risk at release.
