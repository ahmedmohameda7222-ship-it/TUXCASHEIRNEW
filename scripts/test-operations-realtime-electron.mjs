// Actual Electron's main-process Node runtime against a disposable loopback HTTP/WS fixture.
// This does not claim Windows GUI or production provider validation.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electron from 'electron';
import { build } from 'vite';

const shopId = '12000000-0000-4000-8000-000000000001';
const topic = 'tux:operations:hint:' + 'b'.repeat(64);
const sockets = new Set();
let revision = '1',
  reads = 0,
  joined = null,
  child;
const server = createServer((req, res) => {
  assert.equal(req.method, 'GET');
  assert.equal(req.headers.authorization, 'Bearer fixture-device-token');
  assert.equal(req.headers['x-tux-device-id'], 'fixture-device');
  const url = new URL(req.url, origin);
  res.setHeader('content-type', 'application/json');
  if (url.searchParams.get('realtime') === '1') {
    res.end(
      JSON.stringify({
        shopId,
        topic,
        expiresIn: 120,
        projectUrl: origin,
        publishableKey: 'sb_publishable_' + 'p'.repeat(36),
      }),
    );
  } else {
    assert.equal(url.searchParams.get('revisions'), '1');
    reads++;
    res.end(
      JSON.stringify({
        shopId,
        scopes: {
          configuration: '1',
          orders: revision,
          inventory: '1',
          purchasing: '1',
          staff: '1',
          whatsapp: '1',
        },
      }),
    );
  }
});
function frame(socket, payload) {
  const bytes = Buffer.from(JSON.stringify(payload));
  assert(bytes.length < 65536);
  const header =
    bytes.length < 126
      ? Buffer.from([129, bytes.length])
      : Buffer.from([129, 126, bytes.length >> 8, bytes.length & 255]);
  socket.write(Buffer.concat([header, bytes]));
}
server.on('upgrade', (req, socket) => {
  assert.match(req.url, /^\/realtime\/v1\/websocket\?/);
  assert.equal(
    new URL(req.url, origin).searchParams.get('apikey'),
    'sb_publishable_' + 'p'.repeat(36),
  );
  const accept = createHash('sha1')
    .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
      accept +
      '\r\n\r\n',
  );
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
  let input = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    input = Buffer.concat([input, chunk]);
    while (input.length >= 2) {
      const opcode = input[0] & 15,
        masked = (input[1] & 128) !== 0;
      let len = input[1] & 127,
        offset = 2;
      if (len === 126) {
        if (input.length < 4) return;
        len = input.readUInt16BE(2);
        offset = 4;
      }
      if (len === 127) throw Error('Unexpected oversized fixture frame');
      if (input.length < offset + (masked ? 4 : 0) + len) return;
      const mask = masked ? input.subarray(offset, offset + 4) : null;
      offset += masked ? 4 : 0;
      const bytes = Buffer.from(input.subarray(offset, offset + len));
      input = input.subarray(offset + len);
      if (mask) for (let i = 0; i < bytes.length; i++) bytes[i] ^= mask[i % 4];
      if (opcode === 8) {
        socket.end();
        return;
      }
      assert.equal(opcode, 1);
      const [joinRef, ref, channel, event, payload] = JSON.parse(bytes.toString());
      if (event === 'phx_join') {
        assert.equal(channel, 'realtime:' + topic);
        assert.equal(payload.config.private, true);
        assert.equal(payload.config.broadcast.self, false);
        assert.notEqual(payload.access_token, 'fixture-device-token');
        joined = { socket, joinRef, channel };
      } else
        assert(['heartbeat', 'phx_leave'].includes(event), 'Unexpected socket publisher ' + event);
      frame(socket, [joinRef, ref, channel, 'phx_reply', { status: 'ok', response: {} }]);
    }
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;
const directory = await mkdtemp(join(tmpdir(), 'tux-realtime-electron-'));
try {
  const output = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      target: 'node24',
      lib: { entry: resolve('packages/sync/src/index.ts'), name: 'TuxRealtime', formats: ['cjs'] },
    },
  });
  const artifact = Array.isArray(output) ? output[0] : output;
  const code = artifact.output.find((asset) => asset.type === 'chunk').code;
  await writeFile(join(directory, 'runtime.cjs'), code);
  await writeFile(
    join(directory, 'fixture.cjs'),
    `
    const api=require('./runtime.cjs');const assert=require('node:assert/strict');
    assert(process.versions.electron);const origin=process.argv[2],shopId=${JSON.stringify(shopId)};
    const endpoint=origin+'/operations-sync';const headers={authorization:'Bearer fixture-device-token','x-tux-device-id':'fixture-device'};
    let last='';const probe=api.createOperationsRevisionProbe({read:async()=>{const r=await api.readOperationsRevisions(endpoint,shopId,headers); last=r.orders;return r;},refresh:async scopes=>console.log('REFRESH '+last+':'+scopes.join(',')),isVisible:()=>true});
    (async()=>{await probe.tick();api.startPrivateRealtimeHints({shopId,namespace:'operations',expectedOrigin:origin,available:()=>true,readLease:signal=>api.readOperationsRealtimeLease(endpoint,signal,headers),onHint:()=>void probe.wake(),onReconnect:()=>void probe.wake()});setInterval(()=>void probe.tick(),5000);})();
  `,
  );
  child = spawn(electron, [join(directory, 'fixture.cjs'), origin], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '',
    errors = '';
  child.stdout.on('data', (x) => (log += x));
  child.stderr.on('data', (x) => (errors += x));
  const until = async (fn, ms) => {
    const end = Date.now() + ms;
    while (!fn()) {
      if (child.exitCode !== null) throw Error('Electron exited ' + errors);
      if (Date.now() > end) throw Error('Timed out ' + log + ' ' + errors);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  await until(() => joined !== null && reads === 2, 5000);
  revision = '2';
  const started = Date.now();
  frame(joined.socket, [
    joined.joinRef,
    null,
    joined.channel,
    'broadcast',
    { event: 'invalidate', type: 'broadcast', payload: { kind: 'invalidate' } },
  ]);
  await until(() => log.includes('REFRESH 2:orders'), 2000);
  assert.equal(reads, 3);
  console.log('Electron main process private hint -> changed scope', Date.now() - started, 'ms');
  joined.socket.destroy();
  revision = '3';
  await until(() => log.includes('REFRESH 3:orders'), 6500);
  assert.equal(reads, 4);
  console.log('PASS Electron real socket + device-authenticated HTTP + fallback');
} finally {
  child?.kill();
  for (const socket of sockets) socket.destroy();
  server.close();
  await rm(directory, { recursive: true, force: true });
}
