import { readFileSync } from 'node:fs';
import process from 'node:process';
import { defineConfig } from 'vite';
import { validatedCatalogImageOrigin } from './src/app/catalogProductImage.ts';

// The renderer needs only an already-public project origin. Reuse the same deployment
// setting as browser gateways and the Windows package, never any API or service key.
const deployment = JSON.parse(
  readFileSync(new URL('../../deployments/operations-public.json', import.meta.url), 'utf8'),
) as { projectUrl?: unknown };
const configured = [
  'TUX_SUPABASE_URL',
  'SUPABASE_URL',
  'VITE_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_URL',
]
  .map((key) => process.env[key]?.trim())
  .find(Boolean);
const imageOrigin = validatedCatalogImageOrigin(configured ?? deployment.projectUrl);
if (configured && !imageOrigin) throw new Error('Invalid public Catalog image origin.');

// The same strictly validated, public deployment origin constrains both the
// catalog images and the receive-only socket. Never allow arbitrary hosts.
const realtimeOrigin = imageOrigin ?? '';

export default defineConfig({
  base: './',
  define: {
    __TUX_CATALOG_IMAGE_ORIGIN__: JSON.stringify(imageOrigin),
    __TUX_OPERATIONS_REALTIME_ORIGIN__: JSON.stringify(realtimeOrigin),
  },
  plugins: [
    {
      name: 'catalog-image-origin-csp',
      // Preserve the existing public catalog image rule.
      transformIndexHtml: (html) =>
        imageOrigin
          ? html.replace(
              "img-src 'self' data: blob:;",
              `img-src 'self' data: blob: ${imageOrigin};`,
            )
          : html,
    },
    {
      name: 'tux-operations-realtime-csp',
      // Permit only the exact validated project WSS origin; no wildcard.
      transformIndexHtml: (html) =>
        realtimeOrigin
          ? html.replace(
              "connect-src 'self'",
              "connect-src 'self' " + realtimeOrigin.replace(/^https:/, 'wss:'),
            )
          : html,
    },
  ],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
