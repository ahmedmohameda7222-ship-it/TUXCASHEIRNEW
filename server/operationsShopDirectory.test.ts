import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import device from '../apps/operations/api/device.js';
import type { GatewayRequest, GatewayResponse } from './supabaseGateway.js';
test('retired branch directory is absent from the Operations deployment and consolidated route', async () => {
  const config = JSON.parse(readFileSync('apps/operations/vercel.json', 'utf8')) as {
    rewrites: { source: string }[];
  };
  expect(config.rewrites.some((r) => r.source === '/api/operations-shops')).toBe(false);
  let code = 0;
  let body = '';
  const res = {
    setHeader() {},
    end(s: string) {
      body = s;
    },
    set statusCode(v: number) {
      code = v;
    },
  } as unknown as GatewayResponse;
  await device(
    { method: 'GET', url: '/api/device?route=operations-shops', headers: {} } as GatewayRequest,
    res,
  );
  expect(code).toBe(404);
  expect(JSON.parse(body)).toEqual({ error: 'route_not_found' });
});
