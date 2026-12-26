import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function desktopDeviceId(file: string): Promise<string> {
  try {
    const id = (await readFile(file, 'utf8')).trim();
    if (!uuid.test(id)) throw new Error('Local device identity is invalid.');
    return id;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
  }
  await mkdir(dirname(file), { recursive: true });
  try {
    const id = randomUUID();
    await writeFile(file, id, { flag: 'wx', mode: 0o600 });
    return id;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'EEXIST') return desktopDeviceId(file);
    throw cause;
  }
}
