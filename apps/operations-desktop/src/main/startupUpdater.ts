import { createHash, createPublicKey, verify } from 'node:crypto';
import { access, mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface UpdateManifest {
  version: string;
  url: string;
  sha256: string;
  bytes: number;
  expiresAt: number;
  signature: string;
}
export interface UpdateFeed {
  manifestUrl: string;
  publicKey: string;
}
const MAX_PACKAGE_BYTES = 512 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 16 * 1024;
// The previous 3s cap abandoned legitimate cold GitHub requests. Keep one
// retry within a strict total manifest budget; no unbounded offline startup.
const MANIFEST_TOTAL_MS = 12000;
const MANIFEST_FIRST_MS = 8500;
const MANIFEST_RETRY_DELAY_MS = 350;

export type StartupUpdateDeferral =
  | 'DEFERRED_OPEN_DAY'
  | 'DEFERRED_WORKER_SESSION'
  | 'DEFERRED_PENDING_SYNC'
  | 'DEFERRED_ORDER_DRAFT'
  | 'DEFERRED_PARKED_DRAFT'
  | 'DEFERRED_LOCAL_SETTINGS'
  | 'DEFERRED_WHATSAPP_DRAFT'
  | 'DEFERRED_UNKNOWN';
export type StartupUpdateReadiness =
  { ready: true } | { ready: false; reason: StartupUpdateDeferral };
export type StartupUpdateStatus =
  | StartupUpdateDeferral
  | 'DISABLED'
  | 'CHECKING'
  | 'CURRENT'
  | 'OFFLINE'
  | 'MANIFEST_UNAVAILABLE'
  | 'MANIFEST_INVALID'
  | 'DOWNLOAD_FAILED'
  | 'BACKUP_FAILED'
  | 'ATTEMPT_ALREADY_RECORDED'
  | 'INSTALL_FAILED'
  | 'INSTALLING';

class ManifestUnavailable extends Error {}
async function retrieveManifest(feed: UpdateFeed, fetcher: typeof fetch): Promise<unknown> {
  const started = performance.now();
  for (let attempt = 0; attempt < 2; attempt++) {
    const remaining = Math.floor(MANIFEST_TOTAL_MS - (performance.now() - started));
    if (remaining <= 0) break;
    const signal = AbortSignal.timeout(
      Math.min(remaining, attempt === 0 ? MANIFEST_FIRST_MS : remaining),
    );
    let response: Response;
    try {
      response = await fetcher(feed.manifestUrl, {
        cache: 'no-store',
        redirect: 'error',
        credentials: 'omit',
        signal,
      });
    } catch {
      if (attempt === 1) break;
      await new Promise<void>((resolve) => setTimeout(resolve, MANIFEST_RETRY_DELAY_MS));
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (
        attempt === 0 &&
        (response.status === 408 ||
          response.status === 425 ||
          response.status === 429 ||
          response.status >= 500)
      ) {
        await new Promise<void>((resolve) => setTimeout(resolve, MANIFEST_RETRY_DELAY_MS));
        continue;
      }
      break;
    }
    // A bad JSON / oversized payload is not a transient service error.
    // Response-body transport failure may be retried, but parsed security
    // validation is intentionally outside this retry loop.
    try {
      return await smallJson(response);
    } catch (error) {
      if (error instanceof SyntaxError || !(signal.aborted || error instanceof TypeError))
        throw error;
      if (attempt === 1) break;
      await new Promise<void>((resolve) => setTimeout(resolve, MANIFEST_RETRY_DELAY_MS));
    }
  }
  throw new ManifestUnavailable('Update manifest unavailable.');
}

function versionParts(version: string): number[] {
  if (!/^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/.test(version))
    throw new Error('Invalid update version.');
  return version.split('.').map(Number);
}
function newer(version: string, current: string): boolean {
  const v = versionParts(version),
    c = versionParts(current);
  for (let i = 0; i < 3; i++) {
    if (v[i] !== c[i]) return v[i]! > c[i]!;
  }
  return false;
}
function safeUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash)
    throw new Error('Invalid update URL.');
  return url;
}
/** A single narrowly specified, build-time pinned public GitHub feed. The
 * manifest never redirects; the versioned release asset may redirect once to
 * GitHub's documented release CDN. No token, auth or arbitrary origins. */
function githubReleaseRepository(feedUrl: URL): string | null {
  if (feedUrl.origin !== 'https://raw.githubusercontent.com' || feedUrl.search !== '') return null;
  const match =
    /^\/([A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*)\/windows-updates\/stable\.json$/.exec(
      feedUrl.pathname,
    );
  return match?.[1] ?? null;
}
function releaseArtifactUrl(feed: UpdateFeed, manifest: UpdateManifest): URL {
  const feedUrl = safeUrl(feed.manifestUrl),
    url = safeUrl(manifest.url);
  const githubRepo = githubReleaseRepository(feedUrl);
  if (githubRepo !== null) {
    versionParts(manifest.version);
    const expected = `https://github.com/${githubRepo}/releases/download/v${manifest.version}/TUX-Operations-${manifest.version}-x64.exe`;
    if (manifest.url !== expected || url.href !== expected)
      throw new Error('Update artifact must be the pinned GitHub versioned installer.');
  } else if (url.origin !== feedUrl.origin || !url.pathname.toLowerCase().endsWith('.exe')) {
    throw new Error('Update artifact must be a same-origin HTTPS installer.');
  }
  return url;
}
export function signedUpdatePayload(value: Omit<UpdateManifest, 'signature'>): Buffer {
  return Buffer.from(
    JSON.stringify([
      'tux-operations-update:v1',
      value.version,
      value.url,
      value.sha256,
      value.bytes,
      value.expiresAt,
    ]),
    'utf8',
  );
}
export function validateUpdateManifest(
  value: unknown,
  feed: UpdateFeed,
  current: string,
  now: number,
): UpdateManifest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid update manifest.');
  const m = value as UpdateManifest;
  if (
    typeof m.version !== 'string' ||
    typeof m.url !== 'string' ||
    typeof m.sha256 !== 'string' ||
    typeof m.signature !== 'string' ||
    !/^[0-9a-f]{64}$/.test(m.sha256) ||
    !Number.isSafeInteger(m.bytes) ||
    m.bytes <= 0 ||
    m.bytes > MAX_PACKAGE_BYTES ||
    !Number.isSafeInteger(m.expiresAt) ||
    m.expiresAt <= now ||
    m.expiresAt > now + 31 * 24 * 60 * 60
  )
    throw new Error('Invalid update manifest.');
  releaseArtifactUrl(feed, m);
  const publicKey = createPublicKey(feed.publicKey);
  if (
    publicKey.asymmetricKeyType !== 'ed25519' ||
    !/^[A-Za-z0-9+/]{86}==$/.test(m.signature) ||
    !verify(null, signedUpdatePayload(m), publicKey, Buffer.from(m.signature, 'base64'))
  )
    throw new Error('Update signature is invalid.');
  return newer(m.version, current) ? m : null;
}
async function smallJson(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) throw new Error('Update manifest unavailable.');
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_MANIFEST_BYTES) throw new Error('Update manifest too large.');
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
}
async function download(
  m: UpdateManifest,
  feed: UpdateFeed,
  destination: string,
  fetcher: typeof fetch,
  progress: (percent: number) => void,
): Promise<void> {
  await mkdir(dirname(destination), { recursive: true });
  const tmp = destination + '.part';
  await rm(tmp, { force: true });
  try {
    const artifactUrl = releaseArtifactUrl(feed, m);
    const github = githubReleaseRepository(safeUrl(feed.manifestUrl)) !== null;
    const signal = AbortSignal.timeout(180000);
    let response = await fetcher(artifactUrl.href, {
      redirect: github ? 'manual' : 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal,
    });
    if (github && response.status === 302) {
      const target = response.headers.get('location');
      await response.body?.cancel().catch(() => undefined);
      if (!target) throw new Error('Missing GitHub release redirect.');
      const cdn = safeUrl(target);
      if (cdn.origin !== 'https://release-assets.githubusercontent.com')
        throw new Error('GitHub release redirect is not on the approved CDN.');
      // The short-lived CDN query is GitHub-generated. The original signed URL,
      // expected bytes and digest still fence the actual installer; never log it.
      response = await fetcher(cdn.href, {
        redirect: 'error',
        cache: 'no-store',
        credentials: 'omit',
        signal,
      });
    }
    if (!response.ok || !response.body) throw new Error('Update download unavailable.');
    const length = response.headers.get('content-length');
    if (length !== null && Number(length) !== m.bytes)
      throw new Error('Incorrect installer length.');
    const file = await open(tmp, 'wx', 0o600);
    const reader = response.body.getReader();
    const hash = createHash('sha256');
    let received = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > m.bytes) throw new Error('Incorrect installer size.');
        hash.update(value);
        await file.writeFile(value);
        progress(Math.floor((received * 100) / m.bytes));
      }
      await file.sync();
    } finally {
      await reader.cancel().catch(() => {});
      await file.close();
    }
    if (received !== m.bytes || hash.digest('hex') !== m.sha256)
      throw new Error('Installer integrity check failed.');
    await rm(destination, { force: true });
    await rename(tmp, destination);
  } finally {
    await rm(tmp, { force: true });
  }
}
/** Persistent per-target attempt marker. A failed/interrupted installer must not
 * repeatedly prevent the old version from reaching the PIN screen. A higher
 * release or manual installer remains available. The marker contains no secrets. */
function attemptPath(directory: string, version: string): string {
  versionParts(version);
  return join(directory, `attempt-${version}`);
}
export async function hasUpdateAttempt(directory: string, version: string): Promise<boolean> {
  try {
    await access(attemptPath(directory, version));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
export async function recordUpdateAttempt(directory: string, version: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const file = await open(attemptPath(directory, version), 'wx', 0o600);
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}
export async function consumeConfirmedUpdate(directory: string, version: string): Promise<boolean> {
  try {
    if (!(await hasUpdateAttempt(directory, version))) return false;
    await rm(attemptPath(directory, version));
    return true;
  } catch {
    return false;
  }
}
export async function tryStartupUpdate(input: {
  currentVersion: string;
  feed: UpdateFeed | null;
  directory: string;
  isQuiet: () => Promise<boolean | StartupUpdateReadiness>;
  online?: () => boolean;
  status?: (status: StartupUpdateStatus) => void;
  backup: () => Promise<void>;
  launch: (installer: string) => Promise<void>;
  progress: (percent: number) => void;
  fetcher?: typeof fetch;
  now?: () => number;
}): Promise<'INSTALLING' | 'CONTINUE'> {
  let failure: StartupUpdateStatus = 'DEFERRED_UNKNOWN';
  const report = (status: StartupUpdateStatus) => {
    try {
      input.status?.(status);
    } catch {
      /* diagnostics cannot prevent startup */
    }
  };
  const quiet = async () => {
    const result = await input.isQuiet();
    if (result === true) return true;
    if (typeof result === 'object') {
      if (result.ready) return true;
      report(result.reason);
    } else report('DEFERRED_UNKNOWN');
    return false;
  };
  if (!input.feed) {
    report('DISABLED');
    return 'CONTINUE';
  }
  try {
    if (!(await quiet())) return 'CONTINUE';
    if (input.online?.() === false) {
      report('OFFLINE');
      return 'CONTINUE';
    }
    report('CHECKING');
    const fetcher = input.fetcher ?? fetch;
    failure = 'MANIFEST_UNAVAILABLE';
    const raw = await retrieveManifest(input.feed, fetcher);
    failure = 'MANIFEST_INVALID';
    const manifest = validateUpdateManifest(
      raw,
      input.feed,
      input.currentVersion,
      (input.now ?? (() => Math.floor(Date.now() / 1000)))(),
    );
    if (!manifest) {
      report('CURRENT');
      return 'CONTINUE';
    }
    failure = 'INSTALL_FAILED';
    if (await hasUpdateAttempt(input.directory, manifest.version)) {
      report('ATTEMPT_ALREADY_RECORDED');
      return 'CONTINUE';
    }
    const destination = join(input.directory, `TUX-Operations-${manifest.version}-x64.exe`);
    failure = 'DOWNLOAD_FAILED';
    input.progress(0);
    await download(manifest, input.feed, destination, fetcher, input.progress);
    failure = 'DEFERRED_UNKNOWN';
    if (!(await quiet())) {
      await rm(destination, { force: true });
      return 'CONTINUE';
    }
    failure = 'BACKUP_FAILED';
    await input.backup();
    failure = 'INSTALL_FAILED';
    // Persist BEFORE starting the installer; even an interrupted spawn cannot loop.
    await recordUpdateAttempt(input.directory, manifest.version);
    await input.launch(destination);
    report('INSTALLING');
    return 'INSTALLING';
  } catch (error) {
    report(
      failure === 'MANIFEST_UNAVAILABLE' && !(error instanceof ManifestUnavailable)
        ? 'MANIFEST_INVALID'
        : failure,
    );
    return 'CONTINUE';
  }
}
