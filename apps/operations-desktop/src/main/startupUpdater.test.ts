import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  consumeConfirmedUpdate,
  signedUpdatePayload,
  tryStartupUpdate,
  validateUpdateManifest,
} from './startupUpdater';
const key = generateKeyPairSync('ed25519');
const publicKey = key.publicKey.export({ format: 'pem', type: 'spki' }).toString();
const feed = { manifestUrl: 'https://updates.example.com/stable.json', publicKey };
const packageBytes = Buffer.from('synthetic installer bytes');
const now = 1800000000;
const fields = {
  version: '1.2.3',
  url: 'https://updates.example.com/TUX-1.2.3.exe',
  sha256: createHash('sha256').update(packageBytes).digest('hex'),
  bytes: packageBytes.length,
  expiresAt: now + 3600,
};
const manifest = {
  ...fields,
  signature: sign(null, signedUpdatePayload(fields), key.privateKey).toString('base64'),
};
const temp: string[] = [];
afterEach(async () => {
  for (const t of temp.splice(0)) await rm(t, { force: true, recursive: true });
});
async function fixture(
  options: {
    quiet?: boolean[];
    manifest?: unknown;
    bytes?: Buffer;
    offline?: boolean;
    failLaunch?: boolean;
    directory?: string;
  } = {},
) {
  const directory = options.directory ?? (await mkdtemp(join(tmpdir(), 'tux-update-')));
  if (!options.directory) temp.push(directory);
  const events: string[] = [];
  const quiet = options.quiet ?? [true, true];
  const launch = vi.fn(async (installer: string) => {
    expect(await readFile(installer)).toEqual(packageBytes);
    events.push('launch');
    if (options.failLaunch) throw new Error('simulated spawn failure');
  });
  const backup = vi.fn(async () => {
    events.push('backup');
  });
  const fetcher = vi.fn(async (url: RequestInfo | URL) => {
    if (options.offline) throw new Error('offline');
    return String(url) === feed.manifestUrl
      ? new Response(JSON.stringify(options.manifest ?? manifest))
      : new Response(Uint8Array.from(options.bytes ?? packageBytes));
  });
  const progress: number[] = [];
  const result = await tryStartupUpdate({
    currentVersion: '1.2.2',
    feed,
    directory,
    isQuiet: async () => quiet.shift() ?? true,
    backup,
    launch,
    fetcher,
    progress: (percent) => progress.push(percent),
    now: () => now,
  });
  return { result, events, fetcher, launch, backup, directory, progress };
}
describe('authenticated startup updates', () => {
  it('accepts only signed newer same-origin version with unexpired manifest', () => {
    expect(validateUpdateManifest(manifest, feed, '1.2.2', now)).toEqual(manifest);
    expect(validateUpdateManifest(manifest, feed, '1.2.3', now)).toBeNull();
    expect(() =>
      validateUpdateManifest({ ...manifest, version: '1.2.4' }, feed, '1.2.2', now),
    ).toThrow();
    expect(() => validateUpdateManifest(manifest, feed, '1.2.2', now + 3601)).toThrow();
    expect(() =>
      validateUpdateManifest(
        { ...manifest, url: 'https://evil.example/x.exe' },
        feed,
        '1.2.2',
        now,
      ),
    ).toThrow();
  });
  it('downloads exact verified bytes then backs up then launches', async () => {
    const f = await fixture();
    expect(f.result).toBe('INSTALLING');
    expect(f.events).toEqual(['backup', 'launch']);
    expect(f.progress).toEqual([0, 100]);
  });
  it('does not retry the same target after failed or interrupted launch and only confirms the running target', async () => {
    const failed = await fixture({ failLaunch: true });
    expect(failed.result).toBe('CONTINUE');
    expect(await consumeConfirmedUpdate(failed.directory, '1.2.2')).toBe(false);
    const next = await fixture({ directory: failed.directory });
    expect(next.result).toBe('CONTINUE');
    expect(next.launch).not.toHaveBeenCalled();
    expect(next.progress).toEqual([]);
    expect(await consumeConfirmedUpdate(failed.directory, '1.2.3')).toBe(true);
    expect(await consumeConfirmedUpdate(failed.directory, '1.2.3')).toBe(false);
  });
  it.each([
    { quiet: [false] },
    { quiet: [true, false] },
    { offline: true },
    { bytes: Buffer.from('bad') },
    { manifest: { ...manifest, signature: 'invalid' } },
  ])('continues normally and never launches when unsafe: %#', async (opts) => {
    const f = await fixture(opts);
    expect(f.result).toBe('CONTINUE');
    expect(f.launch).not.toHaveBeenCalled();
    expect(f.backup).not.toHaveBeenCalled();
  });
});
