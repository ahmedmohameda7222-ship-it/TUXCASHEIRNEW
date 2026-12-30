import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { AdminApiError } from './adminApi';

function stableFingerprint(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableFingerprint(entry)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableFingerprint(object[key])}`)
      .join(',')}}`;
  }
  const encoded = JSON.stringify(value);
  return encoded === undefined ? String(value) : encoded;
}

function retainedKey(namespace: string, scope: string, intent: unknown): string {
  return `${namespace}\u0000${scope}\u0000${stableFingerprint(intent)}`;
}

const LEGACY_PREFIX = 'tux.admin.pending-command.v1:';
const OPAQUE_PREFIX = 'tux.admin.pending-command.v2:';
const RETENTION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const CONFLICT_PREFIX = 'conflict:';

function storageKey(key: string): string {
  return OPAQUE_PREFIX + bytesToHex(sha256(new TextEncoder().encode(key)));
}

type RetainedRecord = { commandId: string; expiresAt: number };
function recordFor(commandId: string): string {
  return JSON.stringify({ commandId, expiresAt: Date.now() + RETENTION_WINDOW_MS });
}

/** Expiration compacts metadata, never discards an unresolved command ID.
 * Even a month-old uncertain financial write may already have committed.
 * The opaque ID is retained until an authoritative response clears it. */
function readCommandId(storage: Storage, key: string): string | null {
  const value = storage.getItem(key);
  if (!value) return null;
  if (value.startsWith(CONFLICT_PREFIX)) throw new Error('retained_command_identity_conflict');
  if (!value.startsWith('{')) return value;
  const parsed = JSON.parse(value) as RetainedRecord;
  if (
    typeof parsed.commandId !== 'string' ||
    !parsed.commandId ||
    !Number.isFinite(parsed.expiresAt)
  )
    throw new Error('retained_command_identity_invalid');
  if (parsed.expiresAt <= Date.now()) {
    // Drop aged metadata but keep the minimal retry tombstone.
    try {
      storage.setItem(key, parsed.commandId);
    } catch {
      /* Retry remains safe. */
    }
  }
  return parsed.commandId;
}

/** Scrub raw legacy keys regardless of which employee signs in next.
 * Write opaque replacement first; if unavailable, keep the old ID recoverable. */
export function migrateLegacyRetainedCommandIds(): void {
  const storage = durableStorage();
  if (!storage) return;
  try {
    const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
    for (const oldKey of keys) {
      if (oldKey?.startsWith(OPAQUE_PREFIX)) {
        try {
          readCommandId(storage, oldKey);
        } catch {
          /* Preserve uncertain IDs. */
        }
        continue;
      }
      if (!oldKey?.startsWith(LEGACY_PREFIX)) continue;
      try {
        const id = storage.getItem(oldKey);
        if (!id) {
          storage.removeItem(oldKey);
          continue;
        }
        const nextKey = storageKey(decodeURIComponent(oldKey.slice(LEGACY_PREFIX.length)));
        const previous = storage.getItem(nextKey);
        if (!previous) storage.setItem(nextKey, recordFor(id));
        else if (!previous.startsWith(CONFLICT_PREFIX) && readCommandId(storage, nextKey) !== id) {
          // A stale pre-upgrade tab could have written a second unresolved ID.
          // Preserve both as opaque evidence rather than replaying an arbitrary command.
          storage.setItem(
            nextKey,
            CONFLICT_PREFIX + JSON.stringify([readCommandId(storage, nextKey), id]),
          );
        }
        if (storage.getItem(nextKey)) storage.removeItem(oldKey);
      } catch {
        // Leave the original intact if replacement could not be verified.
      }
    }
  } catch {
    /* Browser storage is unavailable. */
  }
}

function durableStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function storedCommandId(storage: Storage | null, key: string): string | null {
  if (storage === null) return null;
  try {
    return (
      readCommandId(storage, storageKey(key)) ??
      storage.getItem(LEGACY_PREFIX + encodeURIComponent(key))
    );
  } catch (error) {
    // Corrupt/conflicting records are uncertain, not proof of no prior write.
    if (
      error instanceof SyntaxError ||
      (error instanceof Error && error.message.startsWith('retained_command_identity_'))
    )
      throw error;
    return null;
  }
}

function persistCommandId(storage: Storage | null, key: string, commandId: string): void {
  if (storage === null) return;
  try {
    storage.setItem(storageKey(key), recordFor(commandId));
  } catch {
    // Storage can be unavailable or quota-restricted. In-memory retention still protects this mount.
  }
}

function clearCommandId(storage: Storage | null, key: string, expected: string | undefined): void {
  if (storage === null || !expected) return;
  try {
    const opaqueKey = storageKey(key);
    const legacyKey = LEGACY_PREFIX + encodeURIComponent(key);
    // An authoritative response for one ID cannot clear an unrelated command.
    if (readCommandId(storage, opaqueKey) === expected) storage.removeItem(opaqueKey);
    if (storage.getItem(legacyKey) === expected) storage.removeItem(legacyKey);
  } catch {
    // An authoritative terminal response has already been received; storage cleanup is best-effort.
  }
}

/** Authentication failures cannot confirm the outcome of an earlier
 * uncertain command with the same intent. Preserve its ID across sign-in. */
export function isTerminalRetainedCommandError(error: unknown): boolean {
  return (
    error instanceof AdminApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 403, 408, 429].includes(error.status)
  );
}

export function isPendingApprovalResult(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (value as Readonly<Record<string, unknown>>)['state'] === 'PENDING_APPROVAL'
  );
}

export function createRetainedCommandIds(
  namespace: string,
  createId: () => string = () => crypto.randomUUID(),
) {
  if (namespace.trim().length === 0) throw new Error('retained_command_namespace_required');
  migrateLegacyRetainedCommandIds();
  const retained = new Map<string, string>();
  const storage = durableStorage();

  return {
    forIntent(scope: string, intent: unknown): string {
      migrateLegacyRetainedCommandIds();
      const key = retainedKey(namespace, scope, intent);
      const digest = storageKey(key);
      const inMemory = retained.get(digest);
      const durable = storedCommandId(storage, key);
      if (inMemory && durable && inMemory !== durable) {
        try {
          storage?.setItem(digest, CONFLICT_PREFIX + JSON.stringify([inMemory, durable]));
        } catch {
          /* Still fail closed if storage cannot preserve conflict evidence. */
        }
        throw new Error('retained_command_identity_conflict');
      }
      const existing = durable ?? inMemory;
      if (existing !== null && existing !== undefined) {
        retained.set(digest, existing);
        return existing;
      }
      const commandId = createId();
      retained.set(digest, commandId);
      persistCommandId(storage, key, commandId);
      return commandId;
    },
    complete(scope: string, intent: unknown): void {
      const key = retainedKey(namespace, scope, intent);
      const digest = storageKey(key);
      const expected = retained.get(digest);
      retained.delete(digest);
      clearCommandId(storage, key, expected);
    },
  };
}
