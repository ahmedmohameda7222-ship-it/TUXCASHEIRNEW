#!/usr/bin/env bash
# Runs only in the protected, manually approved production publish job.
set -euo pipefail
umask 077
test "${GITHUB_REPOSITORY:-}" = ahmedmohameda7222-ship-it/TUXCASHEIRNEW
test "${GITHUB_REF:-}" = refs/heads/main
test "${GITHUB_EVENT_NAME:-}" = workflow_dispatch
: "${GH_TOKEN:?missing scoped workflow token}" "${TUX_ANDROID_MANIFEST_PRIVATE_KEY_B64:?missing protected manifest key}" "${TUX_ANDROID_UPDATE_PUBLIC_KEY:?missing public key}" "${APPROVED_SHA256:?missing exact build hash}" "${VERSION_CODE:?missing version}" "${VERSION_NAME:?missing version}"
tools_dir="$(cd "$(dirname "$0")" && pwd)"
python3 "$tools_dir/release_contract.py" config --version-code "$VERSION_CODE" --version-name "$VERSION_NAME"
apk="$(realpath "release-approved/TUX-Admin-android-$VERSION_CODE.apk")"
test -s "$apk"
printf '%s  %s\n' "$APPROVED_SHA256" "$apk" | sha256sum -c -
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
printf '%s' "$TUX_ANDROID_MANIFEST_PRIVATE_KEY_B64" | base64 --decode > "$tmp/manifest-private.pem"
unset TUX_ANDROID_MANIFEST_PRIVATE_KEY_B64
python3 "$tools_dir/release_contract.py" sign --apk "$apk" --version-code "$VERSION_CODE" --key "$tmp/manifest-private.pem" --out "$tmp/new.manifest"
rm -f "$tmp/manifest-private.pem"
# Set up git credential helper without embedding the token in URLs or commands.
gh auth setup-git
git init -q "$tmp/feed"
git -C "$tmp/feed" remote add origin "https://github.com/$GITHUB_REPOSITORY.git"
branch="$(git -C "$tmp/feed" ls-remote --heads origin refs/heads/android-updates)"
if [[ -n "$branch" ]]; then
  test "${FIRST_RELEASE:-false}" = false
  git -C "$tmp/feed" fetch --no-tags origin refs/heads/android-updates
  git -C "$tmp/feed" checkout -q -b android-updates FETCH_HEAD
  test -s "$tmp/feed/stable.manifest"
  python3 "$tools_dir/release_contract.py" baseline --manifest "$tmp/feed/stable.manifest" --version-code "$VERSION_CODE"
else
  test "${FIRST_RELEASE:-false}" = true
  git -C "$tmp/feed" checkout -q --orphan android-updates
  # First release is permitted only with no previous Android tags.
  prior_tags="$(git -C "$tmp/feed" ls-remote --tags origin 'refs/tags/android-*')"
  if [[ "${RESUME_EXISTING:-false}" = true ]]; then
    test "$(wc -l <<<"$prior_tags")" = 1
    test "$(cut -f2 <<<"$prior_tags")" = "refs/tags/android-$VERSION_CODE"
  else
    test -z "$prior_tags"
  fi
fi
tag="android-$VERSION_CODE"
existing="$(git -C "$tmp/feed" ls-remote --tags origin "refs/tags/$tag")"
if [[ -n "$existing" ]]; then
  test "${RESUME_EXISTING:-false}" = true
  actual_commit="$(cut -f1 <<<"$existing")"
  test "$actual_commit" = "$GITHUB_SHA"
  gh release view "$tag" --repo "$GITHUB_REPOSITORY" --json isDraft,isPrerelease --jq '(.isDraft == false and .isPrerelease == false)' | grep -Fxq true
else
  test "${RESUME_EXISTING:-false}" = false
  # Never overwrite/clobber any prior package or mutable tag.
  gh release create "$tag" "$apk" --repo "$GITHUB_REPOSITORY" --target "$GITHUB_SHA" --title "TUX Admin Android $VERSION_NAME" --notes "Signed native Android Admin $VERSION_NAME (versionCode $VERSION_CODE)." --latest=false
fi
# Refuse to advance the signed stable feed unless anonymous public asset bytes are exact.
python3 "$tools_dir/download-public-apk.py" --version-code "$VERSION_CODE" --sha256 "$APPROVED_SHA256" --out "$tmp/public.apk"
cmp -s "$tmp/public.apk" "$apk"
cp "$tmp/new.manifest" "$tmp/feed/stable.manifest"
git -C "$tmp/feed" config user.name "TUX protected Android release"
git -C "$tmp/feed" config user.email "github-actions[bot]@users.noreply.github.com"
git -C "$tmp/feed" add stable.manifest
git -C "$tmp/feed" commit -m "Android stable versionCode $VERSION_CODE"
# No force: concurrent or unexpected branch changes fail closed.
git -C "$tmp/feed" push origin HEAD:refs/heads/android-updates
# Confirm the exact stable bytes are anonymously visible, not just the git branch.
visible=false
for attempt in {1..12}; do
  if curl --silent --fail --proto '=https' --max-time 10 -H 'Cache-Control: no-cache' "https://raw.githubusercontent.com/$GITHUB_REPOSITORY/android-updates/stable.manifest" -o "$tmp/public.manifest" && cmp -s "$tmp/public.manifest" "$tmp/new.manifest"; then
    visible=true; break
  fi
  sleep 5
done
test "$visible" = true
printf 'Published verified APK and signed stable feed for versionCode %s\n' "$VERSION_CODE"
