import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { startupUpdateNotice, writeStartupUpdateDiagnostic } from './startupUpdateStatus';

it('reports only meaningful deferred or failed states without requiring a live session update', () => {
  expect(startupUpdateNotice('CURRENT')).toBeNull();
  expect(startupUpdateNotice('INSTALLING')).toBeNull();
  expect(startupUpdateNotice('DEFERRED_OPEN_DAY')?.body).toMatch(/reconcile the open day/);
  expect(startupUpdateNotice('DOWNLOAD_FAILED')?.body).toMatch(/reopen TUX to retry/);
  expect(startupUpdateNotice('ATTEMPT_ALREADY_RECORDED')?.body).toMatch(
    /do not uninstall or delete local data/,
  );
});

it('keeps bounded, typed diagnostic only; replaces old outcome without recording path or unexpected version', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tux-update-diagnostic-'));
  try {
    await writeStartupUpdateDiagnostic(directory, '0.1.14', 'MANIFEST_UNAVAILABLE');
    await writeStartupUpdateDiagnostic(directory, 'unsafe-external-data', 'DEFERRED_OPEN_DAY');
    expect(await readdir(directory)).toEqual(['startup-status.json']);
    const result = JSON.parse(await readFile(join(directory, 'startup-status.json'), 'utf8'));
    expect(result).toEqual({
      version: 'unknown',
      status: 'DEFERRED_OPEN_DAY',
      checkedAt: expect.any(String),
    });
    expect(JSON.stringify(result)).not.toContain(directory);
    expect(JSON.stringify(result)).not.toContain('unsafe-external-data');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
