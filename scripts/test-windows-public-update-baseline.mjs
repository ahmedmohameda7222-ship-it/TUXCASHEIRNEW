import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signedUpdatePayload } from '../apps/operations-desktop/src/main/startupUpdater.ts';
import {
  downloadPriorInstaller,
  isNewerVersion,
  readPriorBaseline,
  REPO,
  STABLE_URL,
  verifyPriorReleaseMetadata,
} from './windows-public-update-baseline.mjs';
const version = '0.1.9';
const bytes = Buffer.from('synthetic immutable installer');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const url = `https://github.com/${REPO}/releases/download/v${version}/TUX-Operations-${version}-x64.exe`;
const pin = { version, sha256, bytes: bytes.length };
const release = {
  tag_name: `v${version}`,
  immutable: true,
  draft: false,
  prerelease: false,
  assets: [
    {
      name: `TUX-Operations-${version}-x64.exe`,
      browser_download_url: url,
      state: 'uploaded',
      digest: `sha256:${sha256}`,
      size: bytes.length,
    },
  ],
};

test('captured stable baseline is signed, older and agrees with real immutable release metadata', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const now = 1760000000;
  const unsigned = { ...pin, url, expiresAt: now + 86400 };
  const signed = {
    ...unsigned,
    signature: sign(null, signedUpdatePayload(unsigned), privateKey).toString('base64'),
  };
  const calls = [];
  const fetcher = async (target, options) => {
    calls.push(target);
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    return Response.json(target === STABLE_URL ? signed : release);
  };
  const key = publicKey.export({ type: 'spki', format: 'pem' });
  assert.deepEqual(
    await readPriorBaseline({ nextVersion: '0.1.10', publicKey: key, fetcher, now }),
    pin,
  );
  assert.deepEqual(calls, [
    STABLE_URL,
    `https://api.github.com/repos/${REPO}/releases/tags/v${version}`,
  ]);
  await assert.rejects(() =>
    readPriorBaseline({ nextVersion: version, publicKey: key, fetcher, now }),
  );
  await assert.rejects(() =>
    readPriorBaseline({
      nextVersion: '0.1.10',
      publicKey: key,
      fetcher: async () => Response.json({ ...signed, sha256: '0'.repeat(64) }),
      now,
    }),
  );
  assert.equal(isNewerVersion('0.2.0', '0.1.9'), true);
  assert.equal(isNewerVersion('0.1.8', '0.1.9'), false);
  assert.throws(() => verifyPriorReleaseMetadata(pin, { ...release, immutable: false }));
  assert.throws(() =>
    verifyPriorReleaseMetadata(pin, {
      ...release,
      assets: [{ ...release.assets[0], digest: 'sha256:' + '0'.repeat(64) }],
    }),
  );
});

test('downloads actual prior bytes through exact one-hop approved CDN; rejects foreign and wrong digest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tux-prior-download-test-'));
  try {
    const path = join(dir, 'prior.exe');
    const calls = [];
    await downloadPriorInstaller(pin, path, async (target, options) => {
      calls.push(target);
      assert.equal(options.credentials, 'omit');
      if (target === url) {
        assert.equal(options.redirect, 'manual');
        return new Response(null, {
          status: 302,
          headers: { location: 'https://release-assets.githubusercontent.com/fixture?opaque=1' },
        });
      }
      assert.equal(options.redirect, 'error');
      return new Response(bytes);
    });
    assert.deepEqual(await readFile(path), bytes);
    assert.equal(calls.length, 2);
    await assert.rejects(() =>
      downloadPriorInstaller(
        pin,
        join(dir, 'foreign.exe'),
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://evil.example/fixture' },
          }),
      ),
    );
    const bad = join(dir, 'bad.exe');
    await assert.rejects(() =>
      downloadPriorInstaller(pin, bad, async () => new Response(Buffer.alloc(bytes.length))),
    );
    await assert.rejects(() => readFile(bad));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
