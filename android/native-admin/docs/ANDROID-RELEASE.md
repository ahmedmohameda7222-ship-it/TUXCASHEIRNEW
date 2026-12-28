# TUX Android Admin production release

Production package `com.tux.admin`; verified origin `https://tuxcasheirnew-admin.vercel.app`. Debug QA `com.tux.admin.nativeqa` and signed-upgrade fixture `com.tux.admin.updateqa` must never be published. The latter uses disposable independent APK/manifest keys and a generated test-only CA for emulator host `10.0.2.2`.

## Owner-controlled initial setup
Create GitHub environment **android-release**, restrict deployment branches to main only, and require an authorized owner reviewer (only prevent self-review if another reviewer exists). Keep keys permanently backed up encrypted offline: changing/losing APK signing identity prevents installed customers from updating. Never put private keys/passphrases in source, chat, shared files, Library, artifacts or logs.

Generate two independent permanent keys on a trusted owner machine, using Bash, a private folder and authenticated GitHub CLI. Do not share commands' secret values or session outputs. Disable shell tracing.

```bash
umask 077
mkdir -p ~/tux-android-private
cd ~/tux-android-private
read -r -s -p 'Permanent Android PKCS12 password: ' TUX_ANDROID_PASSWORD; echo
export TUX_ANDROID_PASSWORD
keytool -genkeypair -storetype PKCS12 -keystore tux-admin.p12 -alias tux-admin \
  -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=TUX Admin Release' \
  -storepass:env TUX_ANDROID_PASSWORD -keypass:env TUX_ANDROID_PASSWORD
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out tux-manifest.pem
repo=ahmedmohameda7222-ship-it/TUXCASHEIRNEW
base64 -w0 tux-admin.p12 | gh secret set TUX_ANDROID_APK_KEYSTORE_B64 --repo "$repo" --env android-release
printf '%s' "$TUX_ANDROID_PASSWORD" | gh secret set TUX_ANDROID_STORE_PASSWORD --repo "$repo" --env android-release
printf '%s' "$TUX_ANDROID_PASSWORD" | gh secret set TUX_ANDROID_KEY_PASSWORD --repo "$repo" --env android-release
printf '%s' tux-admin | gh secret set TUX_ANDROID_KEY_ALIAS --repo "$repo" --env android-release
base64 -w0 tux-manifest.pem | gh secret set TUX_ANDROID_MANIFEST_PRIVATE_KEY_B64 --repo "$repo" --env android-release
openssl pkey -in tux-manifest.pem -pubout -outform DER | base64 -w0 | gh variable set TUX_ANDROID_UPDATE_PUBLIC_KEY --repo "$repo" --env android-release
keytool -exportcert -keystore tux-admin.p12 -alias tux-admin -storepass:env TUX_ANDROID_PASSWORD | sha256sum | cut -d' ' -f1 | tr -d '\n' | gh variable set TUX_ANDROID_CERT_SHA256 --repo "$repo" --env android-release
unset TUX_ANDROID_PASSWORD
```

The two configuration variables are public material only: RSA SPKI public key and APK signing certificate SHA-256. Secret names can be verified without reading values (`gh secret list --env android-release`). Retain encrypted backup of PKCS12, both private signing keys, password and fingerprints. If CLI authentication is unavailable, the owner can set these through GitHub environment settings with their private local values; no secret values through chat or agent tools.

## Controlled release
1. Run **TUX Android signed update QA (disposable)** on the exact intended main commit. It verifies real old 112 → new 113 HTTPS update through Android's PackageInstaller, visible OS confirmation, same UID, encrypted Keystore token, retained idempotency key and private file; no production keys or network mutation.
2. Run **Prepare or publish signed Android Admin**, main branch only, with `publish=false` first. Enter unique monotonically increasing versionCode (e.g. 115) and human versionName. Approve protected build; the APK is signed and verified as exact production identity and non-debuggable, then uploaded as signed build artifact. Test real Admin sign-in on an authorized device without production mutations.
3. Only after explicit release approval rerun with `publish=true`; set `first_release=true` only for first Android stable feed. Publication requires exact source SHA's successful signed-upgrade QA, independently verifies build hash, rejects stale/downgrade metadata, publishes a version-code-tagged GitHub release asset without clobbering and confirms anonymous HTTPS bytes against approved hash, then signs and non-force advances `android-updates/stable.manifest`. APK signer secret only builds and manifest signing key only publishes. Android release doesn't replace Windows latest.
4. Configure immutable releases in GitHub settings if available. Stable URL: `https://raw.githubusercontent.com/ahmedmohameda7222-ship-it/TUXCASHEIRNEW/android-updates/stable.manifest`. Immutable asset pattern: `https://github.com/ahmedmohameda7222-ship-it/TUXCASHEIRNEW/releases/download/android-<versionCode>/TUX-Admin-android-<versionCode>.apk`.
5. If asset publishes before feed advance, never overwrite it. Explicit `resume_existing=true` accepts only same tag at exact source and public exact bytes, not a reconstruction; if rebuilt APK hash differs, prepare higher version or safely resolve manually. No force pushes.
6. Manifest validity is one year; expired metadata fails closed and lets worker continue. Renew through an approved strictly higher version before expiry. Never roll back by replacing a tag; ship a higher fixed version.

The app checks at startup, permits continue on network failure, validates signed manifest, every HTTPS redirect, exact size/hash, monotonic version, exact package, installed certificate, and Android normal per-app unknown-source permission and visible user confirmation. **No silent installer bypass**. Startup update gate never interrupts an active business action. Production updater is not verified until an actual production-signed install and next update are tested on an owner-controlled device; fixture QA is deliberately separate.

References: [GitHub protected environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments), [GitHub CLI secret setup](https://cli.github.com/manual/gh_secret_set), [GitHub CLI variable setup](https://cli.github.com/manual/gh_variable_set), [Android app signing](https://developer.android.com/studio/publish/app-signing), [Android PackageInstaller](https://developer.android.com/reference/android/content/pm/PackageInstaller).
