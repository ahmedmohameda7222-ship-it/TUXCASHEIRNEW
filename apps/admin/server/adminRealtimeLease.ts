import { Buffer } from 'node:buffer';

export function publicRealtimeKey(source: NodeJS.ProcessEnv = process.env): string | null {
  const key = (
    source['TUX_SUPABASE_PUBLISHABLE_KEY'] ??
    source['SUPABASE_PUBLISHABLE_KEY'] ??
    source['SUPABASE_ANON_KEY']
  )?.trim();
  if (!key) return null;
  if (/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(key)) return key;
  // Legacy project's anonymous JWT is public by design. Never send a secret,
  // service-role JWT, PIN verifier, session token, or any other bearer value.
  try {
    const parts = key.split('.');
    if (parts.length !== 3 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) return null;
    const body = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    return body.role === 'anon' ? key : null;
  } catch {
    return null;
  }
}

export function parseRealtimeLease(
  value: unknown,
): { shopId: string; topic: string; expiresIn: number } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.shopId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(row.shopId) ||
    typeof row.topic !== 'string' ||
    !/^tux:admin:hint:[0-9a-f]{64}$/.test(row.topic) ||
    typeof row.expiresIn !== 'number' ||
    !Number.isSafeInteger(row.expiresIn) ||
    row.expiresIn < 1 ||
    row.expiresIn > 120
  )
    return null;
  return { shopId: row.shopId, topic: row.topic, expiresIn: row.expiresIn };
}
