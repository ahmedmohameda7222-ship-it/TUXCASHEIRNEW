import { describe, expect, it, vi } from 'vitest';
import {
  startCatalogRefreshLifecycle,
  CATALOG_REFRESH_INTERVAL_MS,
} from './catalogRefreshLifecycle';

function fixture() {
  const events = new Map<string, () => void>();
  let visible = true;
  let tick = () => {};
  const win = {
    setInterval: vi.fn((cb: () => void) => {
      tick = cb;
      return 7;
    }),
    clearInterval: vi.fn(),
    addEventListener: vi.fn((name: string, cb: () => void) => {
      events.set(name, cb);
    }),
    removeEventListener: vi.fn((name: string) => {
      events.delete(name);
    }),
  };
  const doc = {
    get visibilityState() {
      return visible ? ('visible' as const) : ('hidden' as const);
    },
    addEventListener: win.addEventListener,
    removeEventListener: win.removeEventListener,
  };
  return {
    win,
    doc,
    events,
    tick: () => tick(),
    hide: () => {
      visible = false;
    },
    show: () => {
      visible = true;
    },
  };
}
describe('Operations menu refresh lifecycle', () => {
  it('discovery is immediate, at most one in flight, foreground only, and refreshes on reconnect', async () => {
    const f = fixture();
    let done!: () => void;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          done = resolve;
        }),
    );
    const stop = startCatalogRefreshLifecycle(f.win, f.doc, run);
    expect(run).toHaveBeenCalledTimes(1);
    expect(f.win.setInterval).toHaveBeenCalledWith(
      expect.any(Function),
      CATALOG_REFRESH_INTERVAL_MS,
    );
    f.tick();
    f.events.get('focus')!();
    expect(run).toHaveBeenCalledTimes(1);
    done();
    await new Promise((resolve) => setTimeout(resolve, 0));
    f.hide();
    f.tick();
    expect(run).toHaveBeenCalledTimes(1);
    f.show();
    f.events.get('visibilitychange')!();
    expect(run).toHaveBeenCalledTimes(2);
    done();
    await new Promise((resolve) => setTimeout(resolve, 0));
    f.events.get('online')!();
    expect(run).toHaveBeenCalledTimes(3);
    stop();
    done();
    await new Promise((resolve) => setTimeout(resolve, 0));
    f.tick();
    expect(run).toHaveBeenCalledTimes(3);
    expect(f.win.clearInterval).toHaveBeenCalledWith(7);
    expect(f.events.size).toBe(0);
  });
});
