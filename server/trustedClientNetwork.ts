import { isIP } from 'node:net';

/** Normalize only deployment-trusted, already selected client address input. */
export function trustedClientNetwork(address: string): string {
  const ip = address.trim().toLowerCase();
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
  return network;
}
