// Build-time Node-only guard. Vite substitutes public env values before any
// browser-side validation executes, so rejecting a key at runtime is too late.
const unsafe = () =>
  new Error(
    'Unsafe Menu public environment: use only browser-safe configuration and a Supabase publishable key or legacy anon JWT.',
  );
const jwtPattern = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
function jwtRole(token: string): string | null {
  if (!jwtPattern.test(token)) return null;
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8'),
    );
    return typeof payload === 'object' &&
      payload !== null &&
      'role' in payload &&
      typeof payload.role === 'string'
      ? payload.role
      : null;
  } catch {
    return null;
  }
}

export function assertPublicMenuBuildEnv(env: Readonly<Record<string, string | undefined>>): void {
  for (const [name, raw] of Object.entries(env)) {
    if (!name.startsWith('VITE_') || !raw?.trim()) continue;
    const value = raw.trim();
    if (
      /(?:^|_)(?:SERVICE_ROLE(?:_KEY)?|PRIVATE_KEY|SECRET(?:_KEY)?|PASSWORD|ACCESS_TOKEN|REFRESH_TOKEN)(?:_|$)/i.test(
        name,
      ) ||
      /sb_secret_/i.test(value)
    )
      throw unsafe();
    // Check elsewhere in public env as well, including accidental URL/query
    // embedding, without ever writing the input or decoded JWT to build logs.
    for (const token of value.match(/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g) ?? []) {
      const role = jwtRole(token);
      if (
        role &&
        ['service_role', 'supabase_admin', 'postgres', 'authenticated'].includes(role.toLowerCase())
      )
        throw unsafe();
    }
  }
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '';
  if (key && !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key) && jwtRole(key) !== 'anon')
    throw unsafe();
}
