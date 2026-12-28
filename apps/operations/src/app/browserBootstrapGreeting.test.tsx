import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { OperationsSessionState } from '@tux/application';
import { instant } from '@tux/domain';
import { App } from './App';

const activeSession = {
  status: 'ACTIVE',
  shopId: '10000000-0000-4000-8000-000000000001',
  businessDayId: '20000000-0000-4000-8000-000000000001',
  businessDayStartedAt: '2026-09-02T10:00:00.000Z',
  operator: {
    id: '30000000-0000-4000-8000-000000000001',
    displayName: 'Fresh Browser Worker',
  },
} as unknown as Extract<OperationsSessionState, { status: 'ACTIVE' }>;

const gateSource = readFileSync(new URL('./BrowserBootstrapGate.tsx', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8');
const previousWindow = globalThis.window;

beforeAll(() => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { tuxDesktop: undefined },
  });
});

afterAll(() => {
  if (previousWindow === undefined) {
    Reflect.deleteProperty(globalThis, 'window');
    return;
  }
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: previousWindow,
  });
});

describe('fresh browser bootstrap greeting handoff', () => {
  it('renders GreetingScreen when App receives a fresh authenticated ACTIVE transition', () => {
    const html = renderToStaticMarkup(
      <App
        initialAuthenticatedSession={{
          ...activeSession,
          businessDayStartedAt: instant(new Date()),
        }}
      />,
    );

    expect(html).toContain('greeting-shell');
    expect(html).toContain('Glad you made it in safely.');
    expect(html).not.toContain('aria-label="Operations"');
  });

  it('requires closure even if an overdue authenticated day lacks the existingDay hint', () => {
    const html = renderToStaticMarkup(<App initialAuthenticatedSession={activeSession} />);
    expect(html).toContain('End previous day &amp; start new day');
    expect(html).not.toContain('greeting-shell');
    expect(html).not.toContain('Continue existing day');
  });

  it('renders the logo relative to the installed file URL rather than the filesystem root', () => {
    vi.stubEnv('BASE_URL', './');
    try {
      const html = renderToStaticMarkup(
        <App
          initialAuthenticatedSession={{
            ...activeSession,
            businessDayStartedAt: instant(new Date()),
          }}
        />,
      );
      expect(html).toContain('src="./favicon.svg"');
      expect(gateSource).not.toContain('src="/favicon.svg"');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('requires BrowserBootstrapGate to preserve the ACTIVE authentication transition for App', () => {
    expect(gateSource).toContain('setFreshSession(result.value)');
    expect(gateSource).toContain('<App initialAuthenticatedSession={freshSession} />');
  });

  it('renders explicit existing-day choice on restart or hydrated authenticated day', () => {
    const resumed = renderToStaticMarkup(<App initialResumedSession={activeSession} />);
    const authenticated = renderToStaticMarkup(
      <App initialAuthenticatedSession={{ ...activeSession, existingDay: true }} />,
    );
    for (const html of [resumed, authenticated]) {
      expect(html).toContain('Previous day is still open');
      expect(html).toContain('End previous day &amp; start new day');
      expect(html).not.toContain('Review existing day');
      expect(html).not.toContain('Continue existing day');
      expect(html).not.toContain('greeting-shell');
    }
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-28T03:59:59Z'));
      const overnight = {
        ...activeSession,
        businessDayStartedAt: '2026-12-28T00:46:03Z',
      } as typeof activeSession;
      const before = renderToStaticMarkup(<App initialResumedSession={overnight} />);
      expect(before).toContain('Continue existing day');
      expect(before).toContain('Create new day');
      vi.setSystemTime(new Date('2026-12-28T04:00:00Z'));
      const after = renderToStaticMarkup(<App initialResumedSession={overnight} />);
      expect(after).toContain('End previous day &amp; start new day');
      expect(after).not.toContain('Continue existing day');
      expect(after).not.toContain('Review existing day');
    } finally {
      vi.useRealTimers();
    }
    expect(appSource).toContain("setScreen({ kind: 'GREETING', session: active, copy });");
    expect(appSource).toContain('onSwitch={applyPin}');
  });
});
