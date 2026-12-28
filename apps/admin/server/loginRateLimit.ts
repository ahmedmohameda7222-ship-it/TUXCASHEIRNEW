import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';

export type AdminClientFingerprint = {
  ip: string;
  userAgent: string;
};

export type AdminPinRateLimitRpc = {
  claim(rateKey: string): Promise<{ allowed: boolean; retryAfterSeconds: number }>;
  clear?(rateKey: string): Promise<void>;
};

type AdminPinRateLimitClient = {
  rpc<T>(name: string, payload: Readonly<Record<string, unknown>>): Promise<T>;
};

export class AdminRateLimitError extends Error {
  readonly code = 'too_many_pin_attempts';
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('too_many_pin_attempts');
    this.name = 'AdminRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export async function deriveAdminRateKey(
  client: AdminClientFingerprint,
  secret: string,
): Promise<string> {
  if (secret.trim().length < 16) throw new Error('rate_limit_secret_too_short');
  const ip = client.ip.trim().toLowerCase();
  // Keep the existing IPv4 HMAC bucket. One IPv6 /64 allocation may contain
  // many interface addresses; per-address budgeting lets a client evade it.
  let network = 'unresolved-vercel-client';
  if (isIP(ip) === 4) network = ip;
  else if (isIP(ip) === 6 && !ip.includes('%')) {
    try {
      const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
      const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
      if (mapped?.[1] && mapped[2]) {
        const high = Number.parseInt(mapped[1], 16);
        const low = Number.parseInt(mapped[2], 16);
        network = [high >>> 8, high & 255, low >>> 8, low & 255].join('.');
      } else {
        const [left = '', right = ''] = canonical.split('::');
        const head = left ? left.split(':') : [];
        const tail = right ? right.split(':') : [];
        const words = canonical.includes('::')
          ? [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail]
          : head;
        if (words.length === 8) network = `${words.slice(0, 4).join(':')}::/64`;
      }
    } catch {
      // Invalid direct input must not create fresh independent buckets.
    }
  }
  return createHmac('sha256', secret).update(`tux-admin-rate-v2:${network}`).digest('hex');
}

export function createAdminPinRateLimitRpc(client: AdminPinRateLimitClient): AdminPinRateLimitRpc {
  return {
    async claim(rateKey) {
      const rows = await client.rpc<Array<{ allowed: boolean; retry_after_seconds: number }>>(
        'claim_tux_admin_pin_attempt',
        { p_rate_key: rateKey, p_max_attempts: 8, p_window_seconds: 900 },
      );
      const row = rows[0];
      if (!row) throw new Error('admin_rate_limit_protocol_error');
      return { allowed: row.allowed === true, retryAfterSeconds: row.retry_after_seconds };
    },
    async clear(rateKey) {
      await client.rpc<unknown>('clear_tux_admin_pin_attempts', { p_rate_key: rateKey });
    },
  };
}

export async function claimAdminPinAttempt(
  rateKey: string,
  rpc: AdminPinRateLimitRpc,
): Promise<void> {
  if (!/^[0-9a-f]{64}$/.test(rateKey)) throw new Error('invalid_rate_key');
  const result = await rpc.claim(rateKey);
  if (result.allowed) return;
  const retryAfter =
    Number.isSafeInteger(result.retryAfterSeconds) && result.retryAfterSeconds > 0
      ? result.retryAfterSeconds
      : 900;
  throw new AdminRateLimitError(retryAfter);
}

export async function clearAdminPinAttempts(
  rateKey: string,
  rpc: AdminPinRateLimitRpc,
): Promise<void> {
  if (!/^[0-9a-f]{64}$/.test(rateKey)) throw new Error('invalid_rate_key');
  if (rpc.clear) await rpc.clear(rateKey);
}
