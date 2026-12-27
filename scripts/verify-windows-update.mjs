// Offline release preflight. Does not read a private key, contact a feed, or publish.
import { createHash, createPublicKey } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { validateUpdateManifest } from '../apps/operations-desktop/src/main/startupUpdater.ts';

const [artifact, manifestFile, manifestUrl, publicKeyFile, version, approvedSha256] =
  process.argv.slice(2);
if (!artifact || !manifestFile || !manifestUrl || !publicKeyFile || !version || !approvedSha256)
  throw new Error(
    'Usage: node scripts/verify-windows-update.mjs <exe> <manifest-json> <stable-manifest-url> <approved-public-key.pem> <approved-version> <approved-CI-sha256>',
  );
if (
  !/^[0-9a-f]{64}$/.test(approvedSha256) ||
  basename(artifact) !== `TUX-Operations-${version}-x64.exe`
)
  throw new Error('Expected the exact versioned installer and approved CI SHA-256.');
const publicKey = (await readFile(publicKeyFile, 'utf8')).trim();
if (
  !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----$/.test(
    publicKey,
  )
)
  throw new Error('Only the approved public SPKI key is accepted.');
const manifest = validateUpdateManifest(
  JSON.parse(await readFile(manifestFile, 'utf8')),
  { manifestUrl, publicKey },
  '0.0.0',
  Math.floor(Date.now() / 1000),
);
if (!manifest || manifest.version !== version || manifest.sha256 !== approvedSha256)
  throw new Error('Manifest does not match the reviewed release or CI SHA-256.');
const bytes = (await stat(artifact)).size;
if (bytes !== manifest.bytes) throw new Error('Installer size does not match signed manifest.');
const hash = createHash('sha256');
for await (const chunk of createReadStream(artifact)) hash.update(chunk);
if (hash.digest('hex') !== approvedSha256)
  throw new Error('Installer digest differs from approved CI SHA-256.');
const keyFingerprint = createHash('sha256')
  .update(createPublicKey(publicKey).export({ format: 'der', type: 'spki' }))
  .digest('hex');
console.log(
  JSON.stringify({
    version,
    bytes,
    sha256: approvedSha256,
    publicKeyFingerprintSha256: keyFingerprint,
    expiresAt: manifest.expiresAt,
    verified: true,
    published: false,
  }),
);
