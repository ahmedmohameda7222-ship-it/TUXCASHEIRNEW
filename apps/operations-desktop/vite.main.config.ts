import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { readDesktopPublicConfig } from './src/main/desktopPublicConfig';

const root = path.dirname(fileURLToPath(import.meta.url));

const deployment = readDesktopPublicConfig(process.env);
if (process.env['TUX_REQUIRE_PUBLIC_DEPLOYMENT'] === '1' && deployment === null) {
  throw new Error('Windows distribution requires the TUX public deployment configuration.');
}

export default defineConfig({
  define: { __TUX_DESKTOP_PUBLIC_CONFIG__: JSON.stringify(deployment) },
  build: {
    target: 'node24',
    outDir: path.resolve(root, 'dist/main'),
    emptyOutDir: true,
    minify: false,
    sourcemap: true,
    rollupOptions: {
      input: path.resolve(root, 'src/main/index.ts'),
      external: (id) => id === 'electron' || id.startsWith('node:'),
      output: {
        format: 'cjs',
        entryFileNames: 'index.js',
        inlineDynamicImports: true,
      },
    },
  },
});
