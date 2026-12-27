import { httpsOrigin } from './desktopBootstrap';
import { createPublicKey } from 'node:crypto';
import type { UpdateFeed } from './startupUpdater';

export interface DesktopPublicConfig {
  projectUrl: string;
  publishableKey: string;
  operationsOrigin: string;
  updateFeed?: UpdateFeed;
}
declare const __TUX_DESKTOP_PUBLIC_CONFIG__: DesktopPublicConfig | null;

/** No private API credentials or deployment tokens accepted. Legacy public anon JWT is allowed. */
export function readDesktopPublicConfig(env: NodeJS.ProcessEnv): DesktopPublicConfig | null {
  const projectUrl = env['TUX_SUPABASE_URL']?.trim();
  const publishableKey = env['TUX_SUPABASE_PUBLISHABLE_KEY']?.trim();
  const operationsOrigin = env['TUX_OPERATIONS_API_ORIGIN']?.trim();
  if (!projectUrl && !publishableKey && !operationsOrigin) return null;
  if (!projectUrl || !publishableKey || !operationsOrigin)
    throw new Error('Provide all three public Operations deployment settings.');
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey)) {
    try {
      const payload = JSON.parse(
        Buffer.from(publishableKey.split('.')[1] ?? '', 'base64url').toString('utf8'),
      ) as { role?: unknown };
      if (payload.role !== 'anon') throw new Error();
    } catch {
      throw new Error('Only a public Supabase publishable or legacy anon key is allowed.');
    }
  }
  const manifestUrl = env['TUX_UPDATE_MANIFEST_URL']?.trim();
  const updatePublicKey = env['TUX_UPDATE_PUBLIC_KEY']?.trim();
  if (Boolean(manifestUrl) !== Boolean(updatePublicKey))
    throw new Error('Both public update settings are required.');
  if (manifestUrl && updatePublicKey) {
    const url = new URL(manifestUrl);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.hash ||
      !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----$/.test(
        updatePublicKey,
      ) ||
      createPublicKey(updatePublicKey).asymmetricKeyType !== 'ed25519'
    )
      throw new Error('Invalid public update configuration.');
  }
  return {
    ...(manifestUrl && updatePublicKey
      ? { updateFeed: { manifestUrl, publicKey: updatePublicKey } }
      : {}),
    projectUrl: httpsOrigin(projectUrl),
    publishableKey,
    operationsOrigin: httpsOrigin(operationsOrigin),
  };
}
export function desktopPublicConfig(packaged: boolean): DesktopPublicConfig | null {
  const embedded =
    typeof __TUX_DESKTOP_PUBLIC_CONFIG__ === 'undefined' ? null : __TUX_DESKTOP_PUBLIC_CONFIG__;
  return embedded ?? (packaged ? null : readDesktopPublicConfig(process.env));
}
