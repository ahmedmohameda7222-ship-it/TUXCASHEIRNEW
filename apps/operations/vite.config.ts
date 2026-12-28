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

export default defineConfig({
  base: './',
  define: { __TUX_CATALOG_IMAGE_ORIGIN__: JSON.stringify(imageOrigin) },
  plugins: [
    {
      name: 'catalog-image-origin-csp',
      // Permit only the exact configured public origin for images; no wildcard or
      // changes to script/connect policies. Works for browser and file:// Electron.
      transformIndexHtml: (html) =>
        imageOrigin
          ? html.replace(
              "img-src 'self' data: blob:;",
              `img-src 'self' data: blob: ${imageOrigin};`,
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
