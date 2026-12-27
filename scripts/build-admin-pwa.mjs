import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const dist = fileURLToPath(new URL('../apps/admin/dist/', import.meta.url));
async function walk(dir, prefix) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) files.push(...(await walk(join(dir, entry.name), path + '/')));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}
const assets = [
  '/index.html',
  '/favicon.svg',
  '/manifest.webmanifest',
  '/icon-180.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  ...(await walk(join(dist, 'assets'), '/assets/')),
].sort();
const hash = createHash('sha256');
for (const asset of assets) hash.update(asset).update(await readFile(join(dist, asset)));
const template = await readFile(
  new URL('../apps/admin/service-worker.js', import.meta.url),
  'utf8',
);
hash.update(template);
await writeFile(
  join(dist, 'admin-sw.js'),
  template
    .replace('__TUX_BUILD_ID__', hash.digest('hex'))
    .replace('__TUX_ASSETS__', JSON.stringify(assets)),
);
