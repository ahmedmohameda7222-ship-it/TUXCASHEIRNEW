import { createHash, createPrivateKey, sign } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { signedUpdatePayload } from '../apps/operations-desktop/src/main/startupUpdater.ts';

// Private key is supplied at release time, outside the source repository.
// This builds an authenticated manifest; it does not publish an executable.
const [artifact, artifactUrl, version, privateKeyFile, output, expiryDays = '7'] =
  process.argv.slice(2);
if (!artifact || !artifactUrl || !version || !privateKeyFile || !output)
  throw new Error(
    'Usage: node scripts/sign-windows-update.mjs <exe> <https-artifact-url> <version> <private-key-file> <manifest-json> [expiry-days:1..30]',
  );
const url = new URL(artifactUrl);
if (
  url.protocol !== 'https:' ||
  url.username ||
  url.password ||
  url.hash ||
  !url.pathname.toLowerCase().endsWith('.exe')
)
  throw new Error('Invalid public HTTPS installer URL.');
if (!/^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/.test(version))
  throw new Error('Invalid release version.');
if (basename(artifact) !== `TUX-Operations-${version}-x64.exe`)
  throw new Error('Installer name must match the release version.');
if (!/^[0-9]+$/.test(expiryDays) || Number(expiryDays) < 1 || Number(expiryDays) > 30)
  throw new Error('Expiry must be 1..30 days.');
const key = createPrivateKey(await readFile(privateKeyFile));
if (key.asymmetricKeyType !== 'ed25519') throw new Error('An Ed25519 signing key is required.');
const bytes = (await stat(artifact)).size;
if (bytes <= 0 || bytes > 512 * 1024 * 1024) throw new Error('Unsupported installer size.');
const hash = createHash('sha256');
for await (const chunk of createReadStream(artifact)) hash.update(chunk);
const manifest = {
  version,
  url: artifactUrl,
  sha256: hash.digest('hex'),
  bytes,
  expiresAt: Math.floor(Date.now() / 1000) + Number(expiryDays) * 86400,
};
const signature = sign(null, signedUpdatePayload(manifest), key).toString('base64');
await writeFile(output, JSON.stringify({ ...manifest, signature }, null, 2) + '\n', { flag: 'wx' });
console.log('Signed update manifest written. No files published.');
