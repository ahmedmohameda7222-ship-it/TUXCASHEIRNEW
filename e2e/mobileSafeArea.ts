import { expect, type Page } from '@playwright/test';

/** Real Chromium env(safe-area-inset-*) emulation, not an injected layout rule. */
export async function emulateSafeArea(page: Page, top: number, bottom = 34) {
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', {
    insets: { top, right: 0, bottom, left: 0 },
  });
  return async () => {
    const actual = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.paddingTop = 'env(safe-area-inset-top)';
      document.body.append(probe);
      const value = parseFloat(getComputedStyle(probe).paddingTop);
      probe.remove();
      return value;
    });
    expect(actual).toBe(top);
  };
}

export async function expectSafeSurface(page: Page, inset: number) {
  const surface = await page.evaluate(() => {
    const style = getComputedStyle(document.body, '::before');
    const expected = getComputedStyle(document.documentElement)
      .getPropertyValue('--tux-surface-panel')
      .trim();
    const sample = document.createElement('span');
    sample.style.backgroundColor = expected;
    document.body.append(sample);
    const color = getComputedStyle(sample).backgroundColor;
    sample.remove();
    return {
      position: style.position,
      height: parseFloat(style.height),
      color: style.backgroundColor,
      expected: color,
      pointerEvents: style.pointerEvents,
    };
  });
  expect(surface).toEqual({
    position: 'fixed',
    height: inset + Math.min(inset, 8),
    color: surface.expected,
    expected: surface.expected,
    pointerEvents: 'none',
  });
}
