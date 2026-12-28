import { describe, expect, it } from 'vitest';
import { assertPublicMenuBuildEnv } from '../apps/menu/publicBuildEnv';
const jwt = (role: string) =>
  `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.fixtureSignature`;

describe('Menu pre-bundle public configuration', () => {
  it('accepts guest, synthetic publishable and legacy anon only', () => {
    for (const key of ['', 'sb_publishable_fixture', jwt('anon')])
      expect(() => assertPublicMenuBuildEnv({ VITE_SUPABASE_PUBLISHABLE_KEY: key })).not.toThrow();
  });
  it('rejects private or malformed designated keys even with feature off and never echoes them', () => {
    for (const key of [
      'sb_secret_fixture_only',
      jwt('service_role'),
      jwt('authenticated'),
      'garbage_fixture',
    ]) {
      expect(() =>
        assertPublicMenuBuildEnv({
          VITE_MENU_CUSTOMER_AUTH_ENABLED: 'false',
          VITE_SUPABASE_PUBLISHABLE_KEY: key,
        }),
      ).toThrow(/Unsafe Menu public environment/);
      try {
        assertPublicMenuBuildEnv({ VITE_SUPABASE_PUBLISHABLE_KEY: key });
      } catch (error) {
        expect(String(error)).not.toContain(key);
      }
    }
  });
  it('rejects misplaced privileged JWTs and private-looking variable names', () => {
    expect(() =>
      assertPublicMenuBuildEnv({
        VITE_MENU_GEOAPIFY_API_KEY: `https://fixture.invalid/?token=${jwt('service_role')}`,
      }),
    ).toThrow(/Unsafe Menu public environment/);
    expect(() => assertPublicMenuBuildEnv({ VITE_PRIVATE_KEY: 'synthetic-only' })).toThrow(
      /Unsafe Menu public environment/,
    );
    expect(() =>
      assertPublicMenuBuildEnv({ SUPABASE_SERVICE_ROLE_KEY: 'server-only-synthetic' }),
    ).not.toThrow();
  });
});
