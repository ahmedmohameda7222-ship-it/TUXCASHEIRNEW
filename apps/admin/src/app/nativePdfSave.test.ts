import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('native PDF transport', () => {
  it('keeps browser anchor download fallback when no native port exists', async () => {
    const { saveNativePdf } = await import('./nativePdfSave');
    expect(
      await saveNativePdf(new Blob(['%PDF-test']), 'tux-test.pdf', new AbortController().signal),
    ).toBe(false);
  });
  it('transfers exactly the PDF bytes and waits for matching native save status', async () => {
    const fakeWindow = new EventTarget();
    vi.stubGlobal('window', fakeWindow);
    const { registerNativePdfSave, saveNativePdf } = await import('./nativePdfSave');
    const channel = new MessageChannel();
    registerNativePdfSave();
    fakeWindow.dispatchEvent(
      new MessageEvent('message', { data: 'tux-admin-pdf-v1', ports: [channel.port1] }),
    );
    let received: Record<string, string> | undefined;
    channel.port2.onmessage = (event) => {
      received = JSON.parse(String(event.data)) as Record<string, string>;
      channel.port2.postMessage(JSON.stringify({ id: received.id, status: 'saved' }));
    };
    try {
      const pdf = new Blob(['%PDF-test']);
      expect(await saveNativePdf(pdf, 'tux-test.pdf', new AbortController().signal)).toBe(true);
      expect(received).toMatchObject({
        action: 'savePdf',
        fileName: 'tux-test.pdf',
        base64: btoa('%PDF-test'),
      });
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  });
});
