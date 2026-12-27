import { describe, expect, it } from 'vitest';
import { createInboxProjectionFence } from './inboxProjectionFence';

describe('online inbox projection fence', () => {
  it('ignores cached/synced subscription emissions during a delayed revision read and claim; an authoritative claim receipt wins', () => {
    const fence = createInboxProjectionFence();
    const read = fence.beginRead();
    expect(fence.canPublish()).toBe(false);
    expect(fence.beginAction()).toBe(true);
    expect(fence.beginAction()).toBe(false);
    expect(read.isCurrent()).toBe(false);
    expect(fence.canPublish()).toBe(false);
    fence.finishAction();
    // Delayed second publication after claim receipt is also fenced.
    expect(fence.canPublish()).toBe(false);
    expect(read.isCurrent()).toBe(false);
    read.finish();
    expect(fence.canPublish()).toBe(true);
    const fresh = fence.beginRead();
    expect(fresh.isCurrent()).toBe(true);
    fresh.finish();
  });
  it('rejects delayed read after accept starts and completes even when ready again', () => {
    const fence = createInboxProjectionFence();
    const read = fence.beginRead();
    const revision = fence.revision();
    expect(fence.beginAction()).toBe(true);
    fence.finishAction();
    expect(fence.revision()).not.toBe(revision);
    expect(read.isCurrent()).toBe(false);
    read.finish();
    expect(fence.canRead()).toBe(true);
  });
});
