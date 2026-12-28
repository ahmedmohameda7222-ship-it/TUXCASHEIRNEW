import { describe, expect, it } from 'vitest';

import { clientFingerprint, type AdminRequest } from './http';
import { AdminRateLimitError, claimAdminPinAttempt, deriveAdminRateKey } from './loginRateLimit';

describe('Admin login rate limiting', () => {
  it('derives a privacy-safe HMAC client key instead of persisting raw client metadata', async () => {
    const input = { ip: '203.0.113.9', userAgent: 'TUX Admin Test Browser' };
    const key = await deriveAdminRateKey(input, 'server-rate-limit-secret');

    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain(input.ip);
    expect(key).not.toContain(input.userAgent);
    expect(await deriveAdminRateKey(input, 'server-rate-limit-secret')).toBe(key);
  });

  it('shares one rate-limit budget across User-Agent changes', async () => {
    const secret = 'server-rate-limit-secret';
    const ip = '203.0.113.9';
    expect(await deriveAdminRateKey({ ip, userAgent: 'First' }, secret)).toBe(
      await deriveAdminRateKey({ ip, userAgent: 'Second' }, secret),
    );
    expect(await deriveAdminRateKey({ ip: '203.0.113.10', userAgent: 'First' }, secret)).not.toBe(
      await deriveAdminRateKey({ ip, userAgent: 'First' }, secret),
    );
  });

  it('uses the trusted deployment header instead of arbitrary forwarding data', () => {
    const request = (headers: Record<string, string>) =>
      ({ headers, socket: { remoteAddress: '127.0.0.1' } }) as AdminRequest;
    const header = (ip: string) => ({ 'x-vercel-forwarded-for': ip });
    expect(
      clientFingerprint(request({ ...header('203.0.113.9'), 'x-forwarded-for': '203.0.113.10' }))
        .ip,
    ).toBe('203.0.113.9');
    expect(clientFingerprint(request({ 'x-forwarded-for': '203.0.113.9' })).ip).toBe(
      'unresolved-vercel-client',
    );
    expect(clientFingerprint(request(header('not-an-ip'))).ip).toBe('unresolved-vercel-client');
    expect(clientFingerprint(request(header('2001:0DB8:0:0:0:0:0:1'))).ip).toBe('2001:db8::1');
    expect(clientFingerprint(request(header('::ffff:203.0.113.9'))).ip).toBe('203.0.113.9');
  });

  it('shares one /64 budget across real IPv6 interface addresses, preserving separate networks', async () => {
    const secret = 'fixture-rate-limit-secret';
    const fingerprint = (ip: string) =>
      clientFingerprint({ headers: { 'x-vercel-forwarded-for': ip } } as unknown as AdminRequest);
    const key = await deriveAdminRateKey(fingerprint('2001:db8:abcd:1234::1'), secret);
    expect(await deriveAdminRateKey(fingerprint('2001:0DB8:ABCD:1234:FFFF:0:0:2'), secret)).toBe(
      key,
    );
    expect(await deriveAdminRateKey(fingerprint('2001:db8:abcd:1235::1'), secret)).not.toBe(key);
  });

  it('puts IPv4-mapped IPv6 in the exact existing IPv4 bucket', async () => {
    const secret = 'fixture-rate-limit-secret';
    const key = await deriveAdminRateKey({ ip: '203.0.113.9', userAgent: '' }, secret);
    expect(await deriveAdminRateKey({ ip: '::ffff:cb00:7109', userAgent: '' }, secret)).toBe(key);
    expect(await deriveAdminRateKey({ ip: '::ffff:203.0.113.9', userAgent: '' }, secret)).toBe(key);
  });

  it('shares one fallback bucket for malformed direct fingerprint input', async () => {
    const secret = 'fixture-rate-limit-secret';
    const key = await deriveAdminRateKey({ ip: 'unresolved-vercel-client', userAgent: '' }, secret);
    expect(await deriveAdminRateKey({ ip: 'malformed-client', userAgent: '' }, secret)).toBe(key);
  });

  it('surfaces a stable 429-compatible error and retry-after when the DB budget is exhausted', async () => {
    const rpc = {
      claim: async () => ({ allowed: false, retryAfterSeconds: 217 }),
    };

    await expect(claimAdminPinAttempt('a'.repeat(64), rpc)).rejects.toMatchObject({
      code: 'too_many_pin_attempts',
      retryAfterSeconds: 217,
    });
  });

  it('accepts an allowed database claim', async () => {
    const rpc = {
      claim: async () => ({ allowed: true, retryAfterSeconds: 0 }),
    };

    await expect(claimAdminPinAttempt('b'.repeat(64), rpc)).resolves.toBeUndefined();
  });

  it('uses a typed rate-limit error', () => {
    const error = new AdminRateLimitError(42);
    expect(error.code).toBe('too_many_pin_attempts');
    expect(error.retryAfterSeconds).toBe(42);
  });
});
