let nativePort: MessagePort | null = null;
let pending: { id: string; resolve(status: string): void } | null = null;

export function registerNativePdfSave() {
  window.addEventListener('message', (event) => {
    const [port] = event.ports;
    if (event.data !== 'tux-admin-pdf-v1' || event.ports.length !== 1 || !port) return;
    if (event.source && event.source !== window) return;
    nativePort?.close();
    nativePort = port;
    port.onmessage = (reply) => {
      try {
        const payload = JSON.parse(String(reply.data)) as { id?: string; status?: string };
        if (pending && payload.id === pending.id) pending.resolve(payload.status ?? 'failed');
      } catch {
        // Ignore invalid or unrelated messages.
      }
    };
  });
}

// False means the ordinary browser anchor download continues.
export async function saveNativePdf(
  blob: Blob,
  fileName: string,
  signal: AbortSignal,
): Promise<boolean> {
  const port = nativePort;
  if (!port) return false;
  if (pending) throw new Error('Another PDF save is already open.');
  if (blob.size > 10 * 1024 * 1024) throw new Error('PDF exceeds the 10 MB Android save limit.');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let raw = '';
  for (let offset = 0; offset < bytes.length; offset += 16384)
    raw += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  const id = crypto.randomUUID();
  await new Promise<void>((resolve, reject) => {
    const complete = (status: string) => {
      if (pending?.id !== id) return;
      pending = null;
      clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
      if (status === 'saved' || status === 'cancelled') resolve();
      else reject(new Error('Android could not save the PDF. Please try again.'));
    };
    const onAbort = () => complete('cancelled');
    pending = { id, resolve: complete };
    const timeout = setTimeout(() => complete('failed'), 300000);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    try {
      port.postMessage(JSON.stringify({ action: 'savePdf', id, fileName, base64: btoa(raw) }));
    } catch {
      complete('failed');
    }
  });
  return true;
}
