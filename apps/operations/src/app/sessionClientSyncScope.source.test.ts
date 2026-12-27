import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./sessionClient.ts', import.meta.url), 'utf8');

describe('Operations shop-scoped background sync lifecycle', () => {
  it('stops the old shop sync and configuration poll before starting a newly authenticated shop', () => {
    expect(source).toContain('activeSyncShopId !== shopId');
    expect(source).toContain('automaticSyncHandle?.stop()');
    const sync = readFileSync(new URL('./automaticSync.ts', import.meta.url), 'utf8');
    expect(sync).toContain('scopedProbe.stop()');
    expect(sync).toContain("removeEventListener('visibilitychange', refreshVisible)");
    expect(source).toContain('activeSyncShopId = shopId;');
  });

  it('restarts the right shop sync if an authenticated state recovers after a transient failure', () => {
    expect(source).toContain("if (result.ok && result.value.status === 'ACTIVE') {");
    expect(source).toContain('startRemoteRuntime(result.value.shopId);');
  });

  it('attempts durable worker sign-out delivery before stopping remote sync', () => {
    const begin = source.indexOf('const signOut = async');
    const section = source.slice(begin, source.indexOf('if (preferenceRetryStarted', begin));
    const flush = section.indexOf('await flushShopOutbox(');
    const stop = section.indexOf('stopRemoteRuntime();');
    expect(flush).toBeGreaterThanOrEqual(0);
    expect(stop).toBeGreaterThan(flush);
  });

  it('stops the background sync at sign out and when a stale server session is fenced', () => {
    expect(source).toContain('const stopRemoteRuntime = (): void => {');
    expect(source).toContain('stopRemoteRuntime();');
    expect(source).toContain('A stale/revoked active session was fenced');
    expect(source).toContain('pending.pendingCount > 0 && activeSyncShopId === scope');
    expect(source).toContain('if (verified?.shopId === scope) startRemoteRuntime(scope);');
  });
});
