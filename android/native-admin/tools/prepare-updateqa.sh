#!/usr/bin/env bash
# Disposable test material only; absolutely no production credential input.
set -euo pipefail
umask 077
: "${RUNNER_TEMP:?}"
tmp="$RUNNER_TEMP/tux-android-updateqa"
mkdir -p "$tmp/www" "$tmp/keys" app/src/updateqa/res/raw
prior="${TUX_UPDATE_QA_PRIOR_DIR:-.}"
if [[ -n "${TUX_UPDATE_QA_PRIOR_DIR:-}" ]]; then
  [[ "$(git -C "$prior" rev-parse HEAD)" == f37bf3b891ba9f0d17204d87a951bf478d260b23 ]] || exit 1
fi
trap 'rm -rf "$tmp/keys" app/src/updateqa/res/raw/tux_updateqa_ca.pem "$prior/app/src/updateqa/res/raw/tux_updateqa_ca.pem"' EXIT
export TUX_ANDROID_QA_KEYSTORE="$tmp/keys/qa-signer.p12"
export TUX_ANDROID_QA_PASSWORD="$(openssl rand -hex 24)"
keytool -genkeypair -storetype PKCS12 -keystore "$TUX_ANDROID_QA_KEYSTORE" -alias updateqa -keyalg RSA -keysize 2048 -validity 30 -dname 'CN=TUX disposable upgrade QA' -storepass:env TUX_ANDROID_QA_PASSWORD -keypass:env TUX_ANDROID_QA_PASSWORD >/dev/null 2>&1
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$tmp/keys/manifest.pem" 2>/dev/null
pub="$(openssl pkey -in "$tmp/keys/manifest.pem" -pubout -outform DER | base64 -w0)"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=TUX disposable QA root' -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout "$tmp/keys/ca.key" -out "$tmp/keys/ca.pem" 2>/dev/null
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=10.0.2.2' -keyout "$tmp/keys/server.key" -out "$tmp/keys/server.csr" 2>/dev/null
printf 'subjectAltName=IP:10.0.2.2\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\n' > "$tmp/keys/server.ext"
openssl x509 -req -in "$tmp/keys/server.csr" -CA "$tmp/keys/ca.pem" -CAkey "$tmp/keys/ca.key" -set_serial 1 -days 2 -extfile "$tmp/keys/server.ext" -out "$tmp/keys/server.pem" 2>/dev/null
cp "$tmp/keys/ca.pem" app/src/updateqa/res/raw/tux_updateqa_ca.pem
common=(-PTUX_UPDATE_QA=true -PTUX_ADMIN_ORIGIN=https://10.0.2.2 -PTUX_UPDATE_MANIFEST_URL=https://10.0.2.2/stable.manifest "-PTUX_UPDATE_PUBLIC_KEY=$pub" -PTUX_UPDATE_HOSTS=10.0.2.2)
mkdir -p "$prior/app/src/updateqa/res/raw"
if [[ "$prior" != "." ]]; then
  cp "$tmp/keys/ca.pem" "$prior/app/src/updateqa/res/raw/tux_updateqa_ca.pem"
fi
(cd "$prior" && ./gradlew --no-daemon --no-build-cache :app:assembleUpdateqa "${common[@]}" -PTUX_VERSION_CODE=112 -PTUX_VERSION_NAME=0.1.12-updateqa)
cp "$prior/app/build/outputs/apk/updateqa/app-updateqa.apk" "$tmp/old.apk"
./gradlew --no-daemon --no-build-cache :app:testUpdateqaUnitTest :app:assembleUpdateqa :app:assembleUpdateqaAndroidTest "${common[@]}" -PTUX_VERSION_CODE=113 -PTUX_VERSION_NAME=0.1.13-updateqa
cp app/build/outputs/apk/updateqa/app-updateqa.apk "$tmp/www/new.apk"
cp app/build/outputs/apk/androidTest/updateqa/app-updateqa-androidTest.apk "$tmp/test.apk"
# Assert fixture APKs are both isolated, share the exact signer and actually increase versionCode.
aapt="$ANDROID_HOME/build-tools/35.0.0/aapt2"; signer="$ANDROID_HOME/build-tools/35.0.0/apksigner"
for pair in "old.apk:112" "www/new.apk:113"; do
  apk="${pair%:*}";code="${pair##*:}"
  "$aapt" dump badging "$tmp/$apk" | grep -Eq "^package: name='com.tux.admin.updateqa' versionCode='$code'"
  "$signer" verify --min-sdk-version 26 --print-certs "$tmp/$apk" | grep '^Signer #1 certificate SHA-256 digest:' > "$tmp/signer-$code.txt"
done
cmp "$tmp/signer-112.txt" "$tmp/signer-113.txt"
python3 - "$tmp" <<'PY'
import base64,hashlib,subprocess,sys,time
from pathlib import Path
p=Path(sys.argv[1]);apk=p/"www/new.apk";b=apk.read_bytes()
payload=f"TUX-UPDATE-1\ncom.tux.admin.updateqa\n113\nhttps://10.0.2.2/new.apk\n{len(b)}\n{hashlib.sha256(b).hexdigest()}\n{int(time.time())+3600}\n".encode()
sig=subprocess.check_output(["openssl","dgst","-sha256","-sign",str(p/"keys/manifest.pem")],input=payload)
(p/"www/stable.manifest").write_bytes(base64.b64encode(payload)+b"\n"+base64.b64encode(sig)+b"\n")
PY
# Start TLS fixture with only disposable certificate; serve only the two exact update files.
# Copy just the server key to a protected temp dir; no key is an artifact.
mkdir -p "$tmp/server"
cp "$tmp/keys/server.key" "$tmp/keys/server.pem" "$tmp/server/"
sudo python3 tools/updateqa-https-server.py "$tmp/www" "$tmp/server/server.pem" "$tmp/server/server.key" > "$tmp/server.log" 2>&1 &
echo "$!" > "$tmp/server.pid"
unset TUX_ANDROID_QA_KEYSTORE TUX_ANDROID_QA_PASSWORD
for i in {1..15}; do
  if curl --silent --fail --cacert "$tmp/keys/ca.pem" --resolve 10.0.2.2:443:127.0.0.1 --noproxy '*' https://10.0.2.2/stable.manifest > /dev/null; then exit 0; fi
  sleep 1
done
exit 1
