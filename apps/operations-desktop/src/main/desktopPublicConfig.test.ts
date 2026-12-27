import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readDesktopPublicConfig } from './desktopPublicConfig';
const env = {
  TUX_SUPABASE_URL: 'https://example.supabase.co',
  TUX_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_public_test',
  TUX_OPERATIONS_API_ORIGIN: 'https://ops.example.com',
};
describe('public installer deployment configuration', () => {
  it('requires public deployment settings, never a restaurant ID or manual device code', () => {
    expect(readDesktopPublicConfig({ ...env, TUX_OPERATIONS_SHOP_ID: 'foreign' })).toEqual({
      projectUrl: env.TUX_SUPABASE_URL,
      publishableKey: env.TUX_SUPABASE_PUBLISHABLE_KEY,
      operationsOrigin: env.TUX_OPERATIONS_API_ORIGIN,
    });
    expect(() =>
      readDesktopPublicConfig({ ...env, TUX_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_not_public' }),
    ).toThrow('public');
    expect(() =>
      readDesktopPublicConfig({ ...env, TUX_OPERATIONS_API_ORIGIN: 'http://ops.example.com' }),
    ).toThrow();
  });
  it('refuses private keys in the public installer configuration even when createPublicKey could derive them', () => {
    const { privateKey } = generateKeyPairSync('ed25519');
    const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    expect(() =>
      readDesktopPublicConfig({
        ...env,
        TUX_UPDATE_PUBLIC_KEY: pem,
        TUX_UPDATE_MANIFEST_URL: 'https://updates.example.com/stable.json',
      }),
    ).toThrow('Invalid public update configuration');
  });
  it('requires a valid Ed25519 public key and HTTPS feed together', () => {
    const publicKey = generateKeyPairSync('ed25519')
      .publicKey.export({ format: 'pem', type: 'spki' })
      .toString()
      .trim();
    expect(() => readDesktopPublicConfig({ ...env, TUX_UPDATE_PUBLIC_KEY: publicKey })).toThrow();
    expect(
      readDesktopPublicConfig({
        ...env,
        TUX_UPDATE_PUBLIC_KEY: publicKey,
        TUX_UPDATE_MANIFEST_URL: 'https://updates.example.com/stable.json',
      })?.updateFeed,
    ).toEqual({ publicKey, manifestUrl: 'https://updates.example.com/stable.json' });
  });
});
