# TUX Native Android Admin
This is Kotlin/Jetpack Compose, not a WebView. It consumes the existing authenticated Admin BFF and does not create a second database. The test APK is `com.tux.admin.nativeqa`. It has no production credentials or release feed, cannot replace a production package, and is not customer-ready.
 
## Build and verification
- JDK 17+ (local verified JDK 21), Android SDK 35, Gradle wrapper 8.9.
- `./gradlew :app:testDebugUnitTest :app:assembleDebug :app:assembleDebugAndroidTest`
- `./gradlew :app:connectedDebugAndroidTest` requires a connected Android emulator/device. Instrumentation contains synthetic fixtures only in the androidTest source set. Runtime screenshots are captured from actual Compose, not HTML or image generation.
- Android CI QA is isolated, no release publish, no mutation of production data.

## Direct-distribution release prerequisites
Set protected environment variables `TUX_ANDROID_KEYSTORE`, `TUX_ANDROID_STORE_PASSWORD`, `TUX_ANDROID_KEY_ALIAS`, `TUX_ANDROID_KEY_PASSWORD`. Supply Gradle properties `TUX_ADMIN_ORIGIN`, `TUX_UPDATE_MANIFEST_URL`, `TUX_UPDATE_PUBLIC_KEY` (RSA SPKI DER base64), `TUX_UPDATE_HOSTS` (comma-separated HTTPS allowlist), `TUX_VERSION_NAME`, `TUX_VERSION_CODE`. The app uses OS PackageInstaller; it cannot silently bypass Android's install confirmation. Keep the APK certificate and package identity stable. Do not publish without approval and actual native update installation verification. Never store private keys or PINs in source. Key generation, signing, production origin/feed configuration and release publication remain separate release gates.

QA branch is explicitly separated from main. Debug APK uses the .nativeqa application ID; release signing secrets are never available in the QA job.

Proposed production distribution (not enabled): separate `android-updates` branch with signed `stable.manifest` and immutable GitHub Android release assets. Allowlist only `raw.githubusercontent.com,github.com,release-assets.githubusercontent.com,objects.githubusercontent.com` after confirming actual URLs. The client verifies every HTTPS redirect, exact byte length, digest, manifest signature, expiry, package name and APK certificate. The offline `tools/sign-update-manifest.py` helper creates the signed metadata without publishing it. Use a protected release-signing host, confirm the APK certificate and version before generating a manifest; keep the APK key and manifest key independent.
