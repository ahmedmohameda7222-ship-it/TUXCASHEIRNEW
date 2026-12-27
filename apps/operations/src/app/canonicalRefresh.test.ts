import { describe, it, expect, vi } from 'vitest';
import { createCanonicalRefreshGate } from './canonicalRefresh';
describe('canonical local refresh gate', () => {
  it('coalesces while busy, ignores stale read and applies latest only after mutation', async () => {
    let ready = false,
      revision = 0;
    const resolvers: Array<(n: number) => void> = [];
    const read = vi.fn(() => new Promise<number>((resolve) => resolvers.push(resolve)));
    const apply = vi.fn();
    const gate = createCanonicalRefreshGate({
      read,
      apply,
      isReady: () => ready,
      revision: () => revision,
    });
    gate.request();
    gate.request();
    expect(read).not.toHaveBeenCalled();
    ready = true;
    gate.resume();
    expect(read).toHaveBeenCalledTimes(1);
    revision++;
    ready = false;
    gate.request();
    resolvers[0]!(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(apply).not.toHaveBeenCalled();
    ready = true;
    gate.resume();
    expect(read).toHaveBeenCalledTimes(2);
    resolvers[1]!(2);
    await Promise.resolve();
    await Promise.resolve();
    expect(apply).toHaveBeenCalledWith(2);
    gate.dispose();
    gate.request();
    expect(read).toHaveBeenCalledTimes(2);
  });
});
