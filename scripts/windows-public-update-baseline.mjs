// Read-only release QA inventory: capture the real current public installer
// before the protected publisher changes stable.json. No key other than the
// checked-in public verification key; no tokens, publishing, or deployment.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, open, readFile, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { validateUpdateManifest } from '../apps/operations-desktop/src/main/startupUpdater.ts';

export const REPO = 'ahmedmohameda7222-ship-it/TUXCASHEIRNEW';
export const STABLE_URL = `https://raw.githubusercontent.com/${REPO}/windows-updates/stable.json`;
const MAX_PACKAGE_BYTES = 512 * 1024 * 1024;
const VERSION = /^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/;
export function isNewerVersion(next, prior) {
  assert.match(next, VERSION);
  assert.match(prior, VERSION);
  const a = next.split('.').map(Number),
    b = prior.split('.').map(Number);
  const diff = a.findIndex((value, i) => value !== b[i]);
  return diff >= 0 && a[diff] > b[diff];
}
function priorUrl(version) {
  assert.match(version, VERSION);
  return `https://github.com/${REPO}/releases/download/v${version}/TUX-Operations-${version}-x64.exe`;
}
function validPin({ version, sha256, bytes }) {
  assert.match(version, VERSION);
  assert.match(sha256, /^[0-9a-f]{64}$/);
  assert.ok(Number.isSafeInteger(bytes) && bytes > 0 && bytes <= MAX_PACKAGE_BYTES);
}
function options() {
  return {
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  };
}
async function boundedJSON(response, maxBytes) {
  assert.ok(response.ok && response.body, 'Public metadata unavailable');
  const chunks = [];
  let received = 0;
  for await (const chunk of response.body) {
    received += chunk.byteLength;
    assert.ok(received <= maxBytes, 'Public metadata exceeds size cap');
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export function verifyPriorReleaseMetadata(manifest, release) {
  validPin(manifest);
  assert.equal(release?.tag_name, `v${manifest.version}`);
  assert.equal(release?.immutable, true, 'Prior release must be immutable');
  assert.equal(release?.draft, false);
  assert.equal(release?.prerelease, false);
  assert.equal(release?.assets?.length, 1);
  const asset = release.assets[0];
  assert.equal(asset.name, `TUX-Operations-${manifest.version}-x64.exe`);
  assert.equal(asset.browser_download_url, priorUrl(manifest.version));
  assert.equal(asset.state, 'uploaded');
  assert.equal(asset.digest, `sha256:${manifest.sha256}`);
  assert.equal(asset.size, manifest.bytes);
  return { version: manifest.version, sha256: manifest.sha256, bytes: manifest.bytes };
}
export async function readPriorBaseline({
  nextVersion,
  publicKey,
  fetcher = fetch,
  now = Math.floor(Date.now() / 1000),
}) {
  const manifest = validateUpdateManifest(
    await boundedJSON(await fetcher(STABLE_URL, options()), 16 * 1024),
    { manifestUrl: STABLE_URL, publicKey },
    '0.0.0',
    now,
  );
  assert.ok(
    manifest && isNewerVersion(nextVersion, manifest.version),
    'Release version must advance the verified stable feed',
  );
  const release = await boundedJSON(
    await fetcher(`https://api.github.com/repos/${REPO}/releases/tags/v${manifest.version}`, {
      ...options(),
      headers: { Accept: 'application/vnd.github+json' },
    }),
    256 * 1024,
  );
  return verifyPriorReleaseMetadata(manifest, release);
}

// The prior installer was approved by the verified feed + immutable release
// metadata in the build job. Re-fetch exact public bytes on the Windows runner;
// only the same documented, one-hop GitHub release CDN redirect is allowed.
export async function downloadPriorInstaller(pin, destination, fetcher = fetch) {
  validPin(pin);
  const signal = AbortSignal.timeout(180000);
  const fetchOptions = { redirect: 'manual', credentials: 'omit', cache: 'no-store', signal };
  let response = await fetcher(priorUrl(pin.version), fetchOptions);
  if (response.status === 302) {
    const location = response.headers.get('location');
    await response.body?.cancel().catch(() => undefined);
    assert.ok(location, 'Missing release CDN redirect');
    const target = new URL(location);
    assert.equal(target.origin, 'https://release-assets.githubusercontent.com');
    assert.ok(
      !target.username && !target.password && !target.hash,
      'Unexpected CDN URL credentials or fragment',
    );
    response = await fetcher(target.href, { ...fetchOptions, redirect: 'error' });
  }
  assert.ok(response.ok && response.body, 'Prior public installer unavailable');
  const length = response.headers.get('content-length');
  if (length !== null) assert.equal(Number(length), pin.bytes, 'Prior installer length differs');
  const file = await open(destination, 'wx', 0o600);
  let complete = false;
  try {
    const hash = createHash('sha256');
    let received = 0;
    for await (const chunk of response.body) {
      received += chunk.byteLength;
      assert.ok(received <= pin.bytes, 'Prior installer exceeds reviewed bytes');
      hash.update(chunk);
      await file.writeFile(chunk);
    }
    assert.equal(received, pin.bytes, 'Prior installer byte count differs');
    assert.equal(hash.digest('hex'), pin.sha256, 'Prior installer digest differs');
    await file.sync();
    complete = true;
  } finally {
    await file.close();
    if (!complete) await rm(destination, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const nextVersion = JSON.parse(await readFile('package.json', 'utf8')).version;
  const publicKey = (await readFile('deployments/windows-update-public.pem', 'utf8')).trim();
  const prior = await readPriorBaseline({ nextVersion, publicKey });
  const output = process.env.GITHUB_OUTPUT;
  if (output)
    await appendFile(
      output,
      `version=${prior.version}\nsha256=${prior.sha256}\nbytes=${prior.bytes}\n`,
    );
  console.log(
    JSON.stringify({ prior, nextVersion, immutable: true, signedManifestVerified: true }),
  );
}
