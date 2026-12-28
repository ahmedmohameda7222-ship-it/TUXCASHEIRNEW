import type * as SyncRealtime from '../packages/sync/src/index';
import type * as RevisionProbe from '../packages/sync/src/revisionProbe';
import { resolve } from 'node:path';
import { build } from 'vite';
import { expect, test } from '@playwright/test';
import {
  instant,
  operationsSyncPayloadJson,
  parseEntityId,
  type BusinessDayId,
  type OutboxEvent,
  type OutboxEventId,
  type ShopId,
  type WorkerId,
} from '@tux/domain';

const SHOP_ID = parseEntityId<ShopId>('12000000-0000-4000-8000-000000000001');
const EVENT_ID = parseEntityId<OutboxEventId>('22000000-0000-4000-8000-000000000001');
const DAY_ID = parseEntityId<BusinessDayId>('32000000-0000-4000-8000-000000000001');
const WORKER_ID = parseEntityId<WorkerId>('42000000-0000-4000-8000-000000000001');

const event: OutboxEvent = {
  id: EVENT_ID,
  shopId: SHOP_ID,
  businessDayId: DAY_ID,
  aggregateType: 'BUSINESS_DAY',
  aggregateId: DAY_ID,
  aggregateRevision: 0,
  eventType: 'BUSINESS_DAY_STARTED',
  idempotencyKey: 'chromium-sync-browser-fetch-fixture',
  payloadVersion: 1,
  payload: operationsSyncPayloadJson({
    eventType: 'BUSINESS_DAY_STARTED',
    version: 1,
    businessDay: {
      id: DAY_ID,
      shopId: SHOP_ID,
      status: 'OPEN',
      startedAt: instant('2026-10-24T10:00:00.000Z'),
      endedAt: null,
      startedByWorkerId: WORKER_ID,
      endedByWorkerId: null,
      lastAllocatedDisplayOrderNo: 0,
    },
  }),
  createdAt: instant('2026-10-24T10:00:00.000Z'),
  attemptCount: 0,
  nextAttemptAt: null,
  lastError: null,
  deliveredAt: null,
};

type CapturedRequest = {
  method: string;
  url: string;
  eventId: string | undefined;
  body: unknown;
};

test('native Chromium POST accepts APPLIED and REPLAY receipts', async ({ page }) => {
  // Bundle the actual production transport and its dependencies for a browser execution,
  // rather than reproducing the bug with a synthetic copy of the implementation.
  const bundled = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      target: 'es2022',
      lib: {
        entry: resolve('packages/sync/src/httpTransport.ts'),
        name: 'TuxNativeSyncProbe',
        formats: ['iife'],
      },
    },
  });
  const artifact = Array.isArray(bundled) ? bundled[0] : bundled;
  if (artifact === undefined || !('output' in artifact)) {
    throw new Error('Native browser probe build did not emit JavaScript output.');
  }
  const source = artifact.output.find((asset) => asset.type === 'chunk')?.code;
  if (!source) throw new Error('Native browser probe output is empty.');

  const requests: CapturedRequest[] = [];
  await page.route('**/__tux_native_sync_probe__', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><title>Native Sync</title>',
    }),
  );
  await page.route('**/api/operations-sync', async (route) => {
    const request = route.request();
    requests.push({
      method: request.method(),
      url: request.url(),
      eventId: request.headers()['x-tux-event-id'],
      body: request.postDataJSON(),
    });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ status: requests.length === 1 ? 'APPLIED' : 'REPLAY' }),
    });
  });

  await page.goto('/__tux_native_sync_probe__');
  await page.addScriptTag({ content: source });
  await page.evaluate(async (serializedEvent) => {
    const modules = (
      window as unknown as {
        TuxNativeSyncProbe: {
          HttpOutboxTransport: new (options: { endpoint: string }) => {
            deliver(event: unknown): Promise<void>;
          };
        };
      }
    ).TuxNativeSyncProbe;
    const transport = new modules.HttpOutboxTransport({
      endpoint: `${location.origin}/api/operations-sync`,
    });
    const outbox: unknown = JSON.parse(serializedEvent);
    await transport.deliver(outbox);
    await transport.deliver(outbox);
  }, JSON.stringify(event));

  expect(requests).toHaveLength(2);
  for (const request of requests) {
    expect(request.method).toBe('POST');
    expect(request.url).toBe('http://127.0.0.1:4173/api/operations-sync');
    expect(request.eventId).toBe(EVENT_ID);
    expect(request.body).toMatchObject({
      eventId: EVENT_ID,
      shopId: SHOP_ID,
      idempotencyKey: event.idempotencyKey,
      eventType: 'BUSINESS_DAY_STARTED',
    });
  }
});

test('native Chromium uses one cheap scoped GET and refreshes only changed projections', async ({
  page,
}) => {
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      target: 'es2022',
      lib: {
        entry: resolve('packages/sync/src/revisionProbe.ts'),
        name: 'TuxNativeRevisionProbe',
        formats: ['iife'],
      },
    },
  });
  const artifact = Array.isArray(built) ? built[0] : built;
  if (!artifact || !('output' in artifact)) throw Error('Revision probe build missing.');
  const source = artifact.output.find((asset) => asset.type === 'chunk')?.code;
  if (!source) throw Error('Revision probe JS missing.');
  await page.route('**/__tux_native_revision_probe__', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Scoped revision probe</title>',
    }),
  );
  const calls: string[] = [];
  let orders = '900719925474099300001';
  await page.route('**/api/operations-sync?revisions=1', async (route) => {
    calls.push(route.request().method());
    expect(route.request().postData()).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 450));
    await route.fulfill({
      json: {
        shopId: SHOP_ID,
        scopes: {
          configuration: '1',
          orders,
          inventory: '1',
          purchasing: '1',
          staff: '1',
          whatsapp: '1',
        },
      },
    });
  });
  await page.goto('/__tux_native_revision_probe__');
  await page.addScriptTag({ content: source });
  await page.evaluate(async (shopId) => {
    const host = window as unknown as {
      TuxNativeRevisionProbe: typeof RevisionProbe;
      revisionRefreshes: readonly string[][];
      probe: { tick: () => Promise<void> };
    };
    const changes: string[][] = [];
    host.revisionRefreshes = changes;
    host.probe = host.TuxNativeRevisionProbe.createOperationsRevisionProbe({
      read: () =>
        host.TuxNativeRevisionProbe.readOperationsRevisions(
          location.origin + '/api/operations-sync',
          shopId,
        ),
      refresh: async (scopes) => {
        changes.push([...scopes]);
      },
      isVisible: () => true,
    });
    await host.probe.tick();
    await host.probe.tick();
  }, SHOP_ID);
  expect(calls).toEqual(['GET', 'GET']);
  orders = '0';
  await page.evaluate(async () =>
    (window as unknown as { probe: { tick: () => Promise<void> } }).probe.tick(),
  );
  const changes = await page.evaluate(
    () => (window as unknown as { revisionRefreshes: string[][] }).revisionRefreshes,
  );
  expect(changes).toEqual([
    ['configuration', 'orders', 'inventory', 'purchasing', 'staff', 'whatsapp'],
    ['orders'],
  ]);
  expect(calls).toEqual(['GET', 'GET', 'GET']);
});

test('Operations private socket wakes only changed authoritative scope and disconnect uses five-second poll', async ({
  page,
}) => {
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      target: 'es2022',
      lib: { entry: resolve('packages/sync/src/index.ts'), name: 'TuxRealtime', formats: ['iife'] },
    },
  });
  const artifact = Array.isArray(built) ? built[0] : built;
  if (!artifact || !('output' in artifact)) throw Error('Realtime bundle missing');
  const code = artifact.output.find((asset) => asset.type === 'chunk')?.code;
  if (!code) throw Error('Realtime bundle missing');
  const topic = 'tux:operations:hint:' + 'a'.repeat(64),
    origin = 'https://realtime-fixture.invalid';
  let revision = '1',
    reads = 0,
    joined = false;
  let hint: ((payload: unknown) => void) | undefined, disconnect: (() => void) | undefined;
  await page.route('**/__tux_operations_realtime__', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div id="orders">waiting</div>',
    }),
  );
  await page.route('**/api/operations-sync?realtime=1', (route) =>
    route.fulfill({
      json: {
        shopId: SHOP_ID,
        topic,
        expiresIn: 120,
        projectUrl: origin,
        publishableKey: 'sb_publishable_' + 'p'.repeat(36),
      },
    }),
  );
  await page.route('**/api/operations-sync?revisions=1', (route) => {
    reads++;
    return route.fulfill({
      json: {
        shopId: SHOP_ID,
        scopes: {
          configuration: '1',
          orders: revision,
          inventory: '1',
          purchasing: '1',
          staff: '1',
          whatsapp: '1',
        },
      },
    });
  });
  await page.routeWebSocket('wss://realtime-fixture.invalid/**', (socket) => {
    socket.onMessage((raw) => {
      const [joinRef, ref, channel, event, payload] = JSON.parse(
        typeof raw === 'string' ? raw : raw.toString(),
      );
      if (event === 'phx_join') {
        expect(channel).toBe('realtime:' + topic);
        expect(payload).toMatchObject({
          config: { private: true, broadcast: { ack: false, self: false } },
        });
        socket.send(
          JSON.stringify([joinRef, ref, channel, 'phx_reply', { status: 'ok', response: {} }]),
        );
        hint = (data) =>
          socket.send(
            JSON.stringify([
              joinRef,
              null,
              channel,
              'broadcast',
              { event: 'invalidate', type: 'broadcast', payload: data },
            ]),
          );
        disconnect = () => socket.close();
        joined = true;
      } else if (event === 'heartbeat' || event === 'phx_leave')
        socket.send(
          JSON.stringify([joinRef, ref, channel, 'phx_reply', { status: 'ok', response: {} }]),
        );
      else throw Error('Unexpected socket send ' + event);
    });
  });
  await page.goto('/__tux_operations_realtime__');
  await page.addScriptTag({ content: code });
  await page.evaluate(
    async ({ shopId, origin }) => {
      const api = (window as unknown as { TuxRealtime: typeof SyncRealtime }).TuxRealtime;
      const endpoint = location.origin + '/api/operations-sync';
      let last = '';
      const probe = api.createOperationsRevisionProbe({
        read: async () => {
          const r = await api.readOperationsRevisions(endpoint, shopId);
          last = r.orders;
          return r;
        },
        refresh: async (scopes) => {
          document.getElementById('orders')!.textContent = last + ':' + scopes.join(',');
        },
        isVisible: () => true,
      });
      await probe.tick();
      api.startPrivateRealtimeHints({
        shopId,
        namespace: 'operations',
        expectedOrigin: origin,
        available: () => true,
        readLease: (signal) => api.readOperationsRealtimeLease(endpoint, signal),
        onHint: () => void probe.wake(),
        onReconnect: () => void probe.wake(),
      });
      setInterval(() => void probe.tick(), 5000);
    },
    { shopId: SHOP_ID, origin },
  );
  await expect.poll(() => joined).toBe(true);
  await expect.poll(() => reads).toBe(2);
  revision = '2';
  const started = Date.now();
  hint?.({ kind: 'invalidate', orderId: 'forged' });
  await page.waitForTimeout(200);
  expect(reads).toBe(2);
  hint?.({ kind: 'invalidate' });
  hint?.({ kind: 'invalidate' });
  await expect(page.locator('#orders')).toHaveText('2:orders', { timeout: 2000 });
  console.log(
    'Ops authenticated socket hint -> scoped visible fixture',
    Date.now() - started,
    'ms',
  );
  expect(reads).toBe(3);
  disconnect?.();
  revision = '3';
  await expect(page.locator('#orders')).toHaveText('3:orders', { timeout: 6500 });
  expect(reads).toBe(4);
});
