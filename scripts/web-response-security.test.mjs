import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const readConfig = (app) =>
  JSON.parse(readFileSync(new URL(`../apps/${app}/vercel.json`, import.meta.url), 'utf8'));
const config = Object.fromEntries(
  ['admin', 'operations', 'menu'].map((app) => [app, readConfig(app)]),
);
const normalize = (entries) =>
  Object.fromEntries(entries.map(({ key, value }) => [key.toLowerCase(), value]));
const policy = (app) =>
  app === 'admin'
    ? Object.fromEntries(
        Object.entries(config.admin.routes[0]?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
      )
    : normalize(config[app].headers?.find((rule) => rule.source === '/(.*)')?.headers ?? []);

describe('public web response protection', () => {
  for (const app of ['admin', 'operations', 'menu']) {
    it(`${app} disallows embedding, MIME sniffing, plugins and offsite form posts`, () => {
      const headers = policy(app);
      expect(headers['x-frame-options']).toBe('DENY');
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['referrer-policy']).toBe('no-referrer');
      for (const directive of [
        "frame-ancestors 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "script-src 'self'",
      ]) {
        expect(headers['content-security-policy']?.split(';').map((part) => part.trim())).toContain(
          directive,
        );
      }
      expect(headers['permissions-policy']).toContain('camera=()');
      expect(headers['permissions-policy']).toContain(
        app === 'operations' ? 'microphone=(self)' : 'microphone=()',
      );
      expect(headers['permissions-policy']).toContain(
        app === 'admin' ? 'geolocation=()' : 'geolocation=(self)',
      );
    });
  }
  it('sets headers before filesystem with continue, preserving legacy Admin routing', () => {
    expect(config.admin.headers).toBeUndefined();
    expect(config.admin.routes[0]).toMatchObject({ src: '/(.*)', continue: true });
    expect(config.admin.routes[1]).toEqual({ handle: 'filesystem' });
    expect(config.admin.routes.at(-1)).toEqual({ src: '/(.*)', dest: '/index.html' });
  });
  it('retains the exact Menu callback cache and indexing rules; other pages not no-store', () => {
    expect(config.menu.headers.filter((rule) => rule.source !== '/(.*)')).toEqual(
      ['/account/email-action', '/account/google'].map((source) => ({
        source,
        headers: [
          { key: 'Cache-Control', value: 'no-store' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      })),
    );
    expect(policy('menu')['cache-control']).toBeUndefined();
  });
});
