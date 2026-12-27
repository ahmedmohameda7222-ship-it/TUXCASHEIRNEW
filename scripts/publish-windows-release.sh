#!/usr/bin/env bash
set -euo pipefail
# Do not enable tracing: the private signing key is supplied as a protected environment secret.
repo='ahmedmohameda7222-ship-it/TUXCASHEIRNEW'
feed="https://raw.githubusercontent.com/$repo/windows-updates/stable.json"
[[ "$GITHUB_ACTIONS" == true && "$GITHUB_REPOSITORY" == "$repo" && "$GITHUB_REF" == refs/heads/main ]]
[[ "$(git rev-parse HEAD)" == "$GITHUB_SHA" ]]
version="$(node -p 'require("./package.json").version')"
[[ "$version" == "$APPROVED_VERSION" && "$version" =~ ^(0|[1-9][0-9]{0,6})\.(0|[1-9][0-9]{0,6})\.(0|[1-9][0-9]{0,6})$ ]]
[[ "$APPROVED_SHA256" =~ ^[0-9a-f]{64}$ ]]
name="TUX-Operations-$version-x64.exe"
artifact="release-approved/$name"
[[ -f "$artifact" ]]
printf '%s  %s\n' "$APPROVED_SHA256" "$artifact" | sha256sum -c -
size="$(stat -c %s "$artifact")"
url="https://github.com/$repo/releases/download/v$version/$name"
umask 077
work="$(mktemp -d "${RUNNER_TEMP:-/tmp}/tux-public-release.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
# Private key exists only in this isolated job, never in the checked-out tree or artifacts.
[[ -n "${TUX_WINDOWS_UPDATE_SIGNING_KEY:-}" ]]
printf '%s' "$TUX_WINDOWS_UPDATE_SIGNING_KEY" | base64 --decode > "$work/key.pem"
unset TUX_WINDOWS_UPDATE_SIGNING_KEY
node scripts/sign-windows-update.mjs "$artifact" "$url" "$version" "$work/key.pem" "$work/stable.json" 30
rm -f "$work/key.pem"
node scripts/verify-windows-update.mjs "$artifact" "$work/stable.json" "$feed" deployments/windows-update-public.pem "$version" "$APPROVED_SHA256"
# Repository administrator enables immutable-releases before this workflow; verify the actual Release immutability after publishing, because the default job token lacks administration permission.
# Fetch the manifest branch before publication. Reject an unknown branch or any downgrade; use existing file SHA for a compare-and-swap update.
head="$(gh api "repos/$repo/git/ref/heads/windows-updates" --jq .object.sha)"
tree="$(gh api "repos/$repo/git/commits/$head" --jq .tree.sha)"
old_sha="$(gh api "repos/$repo/git/trees/$tree" --jq '.tree[]|select(.path=="stable.json")|.sha')"
if [[ -n "$old_sha" ]]; then
  gh api "repos/$repo/git/blobs/$old_sha" --jq .content | base64 -d > "$work/old.json"
  node --input-type=module -e 'import {readFileSync} from "node:fs"; const [file,v]=process.argv.slice(1);const o=JSON.parse(readFileSync(file)).version;if(!/^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/.test(o)) throw Error("Previous manifest has invalid version");const a=v.split(".").map(Number),b=o.split(".").map(Number); const c=a.findIndex((x,i)=>x!==b[i]);if(c<0||a[c]<=b[c])throw Error("Release version must advance");' "$work/old.json" "$version"
fi
# Do not overwrite or delete any released asset/tag. Only publish a new draft.
if gh release view "v$version" --repo "$repo" >/dev/null 2>&1; then echo 'Release tag already exists; refuse overwrite.' >&2; exit 1; fi
if gh api "repos/$repo/git/ref/tags/v$version" >/dev/null 2>&1; then echo 'Tag already exists; refuse overwrite.' >&2; exit 1; fi
gh release create "v$version" "$artifact" --repo "$repo" --target "$GITHUB_SHA" --draft --title "TUX Operations $version" --notes 'Windows x64. App update manifest is Ed25519 signed; Windows installer is unsigned Authenticode. No business data or credentials are included.'
release_api="$(gh release view "v$version" --repo "$repo" --json apiUrl --jq .apiUrl)"
[[ "$release_api" == "https://api.github.com/repos/$repo/releases/"* ]]
release_id="${release_api##*/}"
[[ "$release_id" =~ ^[0-9]+$ ]]
check_release() {
  gh api "repos/$repo/releases/$release_id" | jq -e --arg name "$name" --arg digest "sha256:$APPROVED_SHA256" --argjson bytes "$size" --arg draft "$1" '(.draft == ($draft == "true")) and ([.assets[] | select(.name==$name and .digest==$digest and .size==$bytes)]|length == 1) and (.assets|length == 1)' >/dev/null
}
check_release true
gh release edit "v$version" --repo "$repo" --draft=false --latest=false
check_release false
gh api "repos/$repo/releases/$release_id" --jq '.immutable' | grep -Fx true >/dev/null
# A lightweight tag must point exactly at the source commit; GitHub may create an annotated tag instead.
ref="$(gh api "repos/$repo/git/ref/tags/v$version")"
refsha="$(jq -r '.object.sha' <<<"$ref")"; reftype="$(jq -r '.object.type' <<<"$ref")"
if [[ "$reftype" == tag ]]; then refsha="$(gh api "repos/$repo/git/tags/$refsha" --jq '.object.sha')"; fi
[[ "$refsha" == "$GITHUB_SHA" ]]
# Independently download the unauthenticated public bytes over HTTPS/CDN and verify before manifest publication.
mkdir "$work/public"
public_artifact="$work/public/$name"
final_url="$(curl --fail --silent --show-error --location --max-redirs 1 --proto '=https' --proto-redir '=https' --max-time 180 --output "$public_artifact" --write-out '%{url_effective}' "$url")"
node -e 'const u=new URL(process.argv[1]);if(!["github.com","release-assets.githubusercontent.com"].includes(u.hostname)||u.protocol!=="https:")throw Error("Unexpected release CDN")' "$final_url"
node scripts/verify-windows-update.mjs "$public_artifact" "$work/stable.json" "$feed" deployments/windows-update-public.pem "$version" "$APPROVED_SHA256"
# Last side effect: advance only the signed manifest. Compare-and-swap prevents replacement after unrelated edits.
args=(-X PUT "repos/$repo/contents/stable.json" -f "message=Publish signed Windows update $version" -f branch=windows-updates -f "content=$(base64 -w0 "$work/stable.json")")
if [[ -n "$old_sha" ]]; then args+=(-f "sha=$old_sha"); fi
gh api "${args[@]}" --silent
# GitHub's raw CDN can cache the old manifest. Wait for the exact publicly reachable signed bytes, not just the commit response.
for attempt in $(seq 1 36); do
  if curl --fail --silent --show-error --max-time 15 -H 'Cache-Control: no-cache' "$feed" -o "$work/public/stable.json" && cmp -s "$work/stable.json" "$work/public/stable.json"; then
    node scripts/verify-windows-update.mjs "$public_artifact" "$work/public/stable.json" "$feed" deployments/windows-update-public.pem "$version" "$APPROVED_SHA256"
    echo "Verified immutable public installer and signed stable manifest for $version."
    exit 0
  fi
  sleep 10
done
echo 'Public manifest not yet verified; do not deliver this release.' >&2; exit 1
