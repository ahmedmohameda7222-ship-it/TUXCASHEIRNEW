import { expect, type Page, type TestInfo } from '@playwright/test';
/** Normal browser screenshots, not cropped full-page renders. Synthetic fixture only. */
export async function captureAdminSequence(page: Page, info: TestInfo, scene: string) {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('No viewport');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
  for (const [label, fraction] of [
    ['top', 0],
    ['middle', 0.5],
    ['bottom', 1],
  ] as const) {
    await page.evaluate((f) => {
      const all = Array.from(
        document.querySelectorAll<HTMLElement>(
          'main, main *, .admin-shell__dock, .admin-shell__dock *, dialog, dialog *',
        ),
      ).filter((e) => {
        const r = e.getBoundingClientRect();
        return (
          r.width > 100 &&
          r.height > 100 &&
          e.scrollHeight > e.clientHeight + 20 &&
          /scroll|auto/.test(getComputedStyle(e).overflowY)
        );
      });
      const dialog = document.querySelector('dialog[open]');
      const inside = all.filter((e) => dialog?.contains(e));
      const scroller = (inside.length ? inside : all).sort(
        (a, b) => b.scrollHeight - b.clientHeight - (a.scrollHeight - a.clientHeight),
      )[0];
      if (scroller) scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * f;
      if (!dialog) window.scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * f);
    }, fraction);
    await page.screenshot({
      path: info.outputPath(`${scene}-${viewport.width}x${viewport.height}-${label}.png`),
      animations: 'disabled',
    });
  }
  await page.evaluate(() => window.scrollTo(0, 0));
}
