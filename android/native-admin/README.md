# TUX Native Android Admin
This is Kotlin/Jetpack Compose, not a WebView. It consumes the existing authenticated Admin BFF and does not create a second database. The test APK is `com.tux.admin.nativeqa`. It has no production credentials or release feed, cannot replace a production package, and is not customer-ready.
 
## Build and verification
- JDK 17+ (local verified JDK 21), Android SDK 35, Gradle wrapper 8.9.
- `./gradlew :app:testDebugUnitTest :app:assembleDebug :app:assembleDebugAndroidTest`
- `./gradlew :app:connectedDebugAndroidTest` requires a connected Android emulator/device. Instrumentation contains synthetic fixtures only in the androidTest source set. Runtime screenshots are captured from actual Compose, not HTML or image generation.
- Android CI QA is isolated, no release publish, no mutation of production data.

## Direct-distribution release
The main-only manual protected release workflow and isolated disposable-key signed upgrade QA are documented in [ANDROID-RELEASE.md](docs/ANDROID-RELEASE.md). The release workflow requires the exact source SHA's successful signed-upgrade QA before publication, explicit protected owner approval, stable APK certificate and independent RSA manifest signing key. Production release identity and live Admin sign-in must be verified separately; no production publication is performed by QA.
