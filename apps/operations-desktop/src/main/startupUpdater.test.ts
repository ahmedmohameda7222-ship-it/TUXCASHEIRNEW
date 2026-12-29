import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  consumeConfirmedUpdate,
  signedUpdatePayload,
  tryStartupUpdate,
  validateUpdateManifest,
  type StartupUpdateStatus,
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
  it('accepts a cold six-second manifest response instead of silently abandoning the update', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tux-update-slow-'));
    temp.push(directory);
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) !== feed.manifestUrl) return new Response(Uint8Array.from(packageBytes));
      return new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(new Response(JSON.stringify(manifest))), 6000);
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(init.signal?.reason);
          },
          { once: true },
        );
      });
    });
    const launch = vi.fn(async () => {});
    const result = await tryStartupUpdate({
      currentVersion: '1.2.2',
      feed,
      directory,
      isQuiet: async () => true,
      backup: async () => {},
      launch,
      fetcher,
      progress: () => {},
      now: () => now,
    });
    expect(result).toBe('INSTALLING');
    expect(launch).toHaveBeenCalledOnce();
  }, 15000);
  it('retries a temporary service error once, preserving signed verification and launch order', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tux-update-retry-'));
    temp.push(directory);
    const status: StartupUpdateStatus[] = [];
    let request = 0;
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url) !== feed.manifestUrl) return new Response(Uint8Array.from(packageBytes));
      request++;
      return request === 1
        ? new Response('', { status: 503 })
        : new Response(JSON.stringify(manifest));
    });
    const launch = vi.fn(async () => {});
    expect(
      await tryStartupUpdate({
        currentVersion: '1.2.2',
        feed,
        directory,
        isQuiet: async () => true,
        backup: async () => {},
        launch,
        fetcher,
        progress: () => {},
        status: (event) => status.push(event),
        now: () => now,
      }),
    ).toBe('INSTALLING');
    expect(request).toBe(2);
    expect(launch).toHaveBeenCalledOnce();
    expect(status).toEqual(['CHECKING', 'INSTALLING']);
  });
  it('reports exact local safety deferral before any network call, or offline without checking', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tux-update-defer-'));
    temp.push(directory);
    const fetcher = vi.fn(async () => new Response(JSON.stringify(manifest)));
    const launch = vi.fn(async () => {});
    const status: StartupUpdateStatus[] = [];
    const input = {
      currentVersion: '1.2.2',
      feed,
      directory,
      backup: async () => {},
      launch,
      fetcher,
      progress: () => {},
      status: (event: StartupUpdateStatus) => status.push(event),
    };
    expect(
      await tryStartupUpdate({
        ...input,
        isQuiet: async () => ({ ready: false, reason: 'DEFERRED_OPEN_DAY' }),
      }),
    ).toBe('CONTINUE');
    expect(status).toEqual(['DEFERRED_OPEN_DAY']);
    status.length = 0;
    expect(
      await tryStartupUpdate({ ...input, isQuiet: async () => true, online: () => false }),
    ).toBe('CONTINUE');
    expect(status).toEqual(['OFFLINE']);
    expect(fetcher).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });
  it('does not retry a bad signature and does not record an installer attempt', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tux-update-invalid-'));
    temp.push(directory);
    const status: StartupUpdateStatus[] = [];
    const fetcher = vi.fn(
      async () => new Response(JSON.stringify({ ...manifest, signature: 'invalid' })),
    );
    const launch = vi.fn(async () => {});
    expect(
      await tryStartupUpdate({
        currentVersion: '1.2.2',
        feed,
        directory,
        isQuiet: async () => true,
        backup: async () => {},
        launch,
        fetcher,
        progress: () => {},
        status: (event) => status.push(event),
        now: () => now,
      }),
    ).toBe('CONTINUE');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(status).toEqual(['CHECKING', 'MANIFEST_INVALID']);
    expect(launch).not.toHaveBeenCalled();
  });
  it('retries a failed download only on the next clean startup, not if its installer was launched', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tux-update-download-retry-'));
    temp.push(directory);
    const status: StartupUpdateStatus[] = [];
    const common = {
      currentVersion: '1.2.2',
      feed,
      directory,
      isQuiet: async () => true,
      backup: async () => {},
      launch: vi.fn(async () => {}),
      progress: () => {},
      status: (event: StartupUpdateStatus) => status.push(event),
      now: () => now,
    };
    const fetcher = vi.fn(async (url: RequestInfo | URL) =>
      String(url) === feed.manifestUrl
        ? new Response(JSON.stringify(manifest))
        : new Response('', { status: 503 }),
    );
    expect(await tryStartupUpdate({ ...common, fetcher })).toBe('CONTINUE');
    expect(status).toEqual(['CHECKING', 'DOWNLOAD_FAILED']);
    expect(common.launch).not.toHaveBeenCalled();
    status.length = 0;
    expect(
      await tryStartupUpdate({
        ...common,
        fetcher: async (url) =>
          String(url) === feed.manifestUrl
            ? new Response(JSON.stringify(manifest))
            : new Response(Uint8Array.from(packageBytes)),
      }),
    ).toBe('INSTALLING');
    expect(status).toEqual(['CHECKING', 'INSTALLING']);
    expect(common.launch).toHaveBeenCalledOnce();
  });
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

describe('pinned GitHub public release feed (synthetic only)', () => {
  const githubFeed = {
    manifestUrl:
      'https://raw.githubusercontent.com/fixture-owner/fixture-repo/windows-updates/stable.json',
    publicKey,
  };
  const artifactUrl =
    'https://github.com/fixture-owner/fixture-repo/releases/download/v1.2.3/TUX-Operations-1.2.3-x64.exe';
  const cdn =
    'https://release-assets.githubusercontent.com/github-production-release-asset-fixture/pkg?temporary=signed';
  function signed(url: string) {
    const data = { ...fields, url };
    return {
      ...data,
      signature: sign(null, signedUpdatePayload(data), key.privateKey).toString('base64'),
    };
  }
  async function githubFixture(
    options: {
      location?: string;
      secondRedirect?: boolean;
      manifestRedirect?: boolean;
      corrupt?: boolean;
    } = {},
  ) {
    const directory = await mkdtemp(join(tmpdir(), 'tux-github-update-'));
    temp.push(directory);
    const launch = vi.fn(async (installer: string) => {
      expect(await readFile(installer)).toEqual(packageBytes);
    });
    const backup = vi.fn(async () => {});
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.credentials).toBe('omit');
      expect(init?.headers).toBeUndefined();
      if (String(url) === githubFeed.manifestUrl) {
        expect(init?.redirect).toBe('error');
        return options.manifestRedirect
          ? new Response(null, { status: 302, headers: { location: cdn } })
          : new Response(JSON.stringify(signed(artifactUrl)));
      }
      if (String(url) === artifactUrl) {
        expect(init?.redirect).toBe('manual');
        return new Response(null, {
          status: 302,
          headers: options.location === '' ? {} : { location: options.location ?? cdn },
        });
      }
      expect(String(url)).toBe(cdn);
      expect(init?.redirect).toBe('error');
      if (options.secondRedirect)
        return new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example/installer.exe' },
        });
      return new Response(Uint8Array.from(options.corrupt ? Buffer.from('bad') : packageBytes));
    });
    const result = await tryStartupUpdate({
      currentVersion: '1.2.2',
      feed: githubFeed,
      directory,
      isQuiet: async () => true,
      backup,
      launch,
      progress: () => {},
      fetcher,
      now: () => now,
    });
    return { result, backup, launch, fetcher };
  }
  it('accepts only exact source repo, release tag and versioned filename, with no mutable/latest/extra query URL', () => {
    expect(validateUpdateManifest(signed(artifactUrl), githubFeed, '1.2.2', now)).toMatchObject({
      url: artifactUrl,
    });
    for (const url of [
      artifactUrl.replace('fixture-repo', 'other-repo'),
      artifactUrl.replace('v1.2.3', 'latest'),
      artifactUrl.replace('v1.2.3', 'v1.2.4'),
      artifactUrl.replace('x64.exe', 'arm64.exe'),
      artifactUrl + '?auth=token',
      artifactUrl.replace('github.com', 'someone@github.com'),
      artifactUrl.replace('https:', 'http:'),
      artifactUrl.replace('/download/', '/download/foo/../'),
    ]) {
      expect(() => validateUpdateManifest(signed(url), githubFeed, '1.2.2', now)).toThrow();
    }
  });
  it('follows exactly one approved GitHub CDN redirect and verifies the actual downloaded bytes', async () => {
    const f = await githubFixture();
    expect(f.result).toBe('INSTALLING');
    expect(f.fetcher.mock.calls.map((call) => String(call[0]))).toEqual([
      githubFeed.manifestUrl,
      artifactUrl,
      cdn,
    ]);
    expect(f.backup).toHaveBeenCalledOnce();
    expect(f.launch).toHaveBeenCalledOnce();
  });
  it.each([
    'https://evil.example/installer.exe',
    'https://release-assets.githubusercontent.com.evil.example/pkg',
    'http://release-assets.githubusercontent.com/pkg',
    'https://attacker@release-assets.githubusercontent.com/pkg',
    'https://release-assets.githubusercontent.com:8443/pkg',
    'https://release-assets.githubusercontent.com/pkg#fragment',
    '',
  ])('does not request unapproved/malformed redirect %s', async (location) => {
    const f = await githubFixture({ location });
    expect(f.result).toBe('CONTINUE');
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect(f.backup).not.toHaveBeenCalled();
    expect(f.launch).not.toHaveBeenCalled();
  });
  it.each([{ secondRedirect: true }, { manifestRedirect: true }, { corrupt: true }])(
    'rejects second redirect, manifest redirect or invalid bytes %#',
    async (options) => {
      const f = await githubFixture(options);
      expect(f.result).toBe('CONTINUE');
      expect(f.backup).not.toHaveBeenCalled();
      expect(f.launch).not.toHaveBeenCalled();
      expect(f.fetcher.mock.calls.length).toBeLessThanOrEqual(3);
    },
  );
  it('signs and verifies an exact local artifact with ephemeral key only; approved hash and public-key mismatch fail', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tux-release-preflight-'));
    temp.push(directory);
    const artifact = join(directory, 'TUX-Operations-1.2.3-x64.exe');
    const publicPath = join(directory, 'public.pem');
    const privatePath = join(directory, 'private.pem');
    const manifestPath = join(directory, 'stable.json');
    await writeFile(artifact, packageBytes);
    await writeFile(publicPath, publicKey);
    await writeFile(privatePath, key.privateKey.export({ format: 'pem', type: 'pkcs8' }), {
      mode: 0o600,
    });
    const root = fileURLToPath(new URL('../../../../', import.meta.url));
    const run = (script: string, args: string[]) =>
      spawnSync(process.execPath, [join(root, 'scripts', script), ...args], { encoding: 'utf8' });
    expect(
      run('sign-windows-update.mjs', [
        artifact,
        artifactUrl,
        '1.2.3',
        privatePath,
        manifestPath,
        '30',
      ]).status,
    ).toBe(0);
    const verify = (hash: string, pub = publicPath) =>
      run('verify-windows-update.mjs', [
        artifact,
        manifestPath,
        githubFeed.manifestUrl,
        pub,
        '1.2.3',
        hash,
      ]);
    const verified = verify(fields.sha256);
    expect(verified.status).toBe(0);
    expect(JSON.parse(verified.stdout)).toMatchObject({
      verified: true,
      published: false,
      sha256: fields.sha256,
    });
    expect(verify('f'.repeat(64)).status).not.toBe(0);
    expect(verify(fields.sha256, privatePath).status).not.toBe(0);
    await writeFile(
      publicPath,
      generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }),
    );
    expect(verify(fields.sha256).status).not.toBe(0);
    await writeFile(publicPath, publicKey);
    await writeFile(artifact, Buffer.alloc(packageBytes.length));
    expect(verify(fields.sha256).status).not.toBe(0);
  });
});
