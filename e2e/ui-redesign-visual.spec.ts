import {
  test,
  expect,
  type Browser,
  type Page,
  type Locator,
  type TestInfo,
} from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  blockExternal,
  setupAdmin,
  setupMenu,
  setupOperations,
} from './ui-redesign-visual-fixtures';

type Surface = 'admin' | 'operations' | 'menu';
const base = Number(process.env['TUX_VISUAL_PORT_BASE'] ?? 4251);
const origin = (surface: Surface) =>
  `http://127.0.0.1:${base + ['admin', 'operations', 'menu'].indexOf(surface)}`;
const widths = [320, 360, 375, 390, 430, 768, 1024, 1280, 1440];
const themes = ['light', 'dark'] as const;
const height = (width: number) =>
  width <= 360 ? 640 : width === 375 ? 812 : width <= 430 ? 844 : width === 768 ? 1024 : 960;
const setups = { admin: setupAdmin, operations: setupOperations, menu: setupMenu };
function scope(surface: Surface) {
  return surface === 'operations'
    ? '[aria-label="Current order"]'
    : surface === 'menu'
      ? 'dialog[open]'
      : 'body';
}
function anchorWidth(surface: Surface) {
  return surface === 'operations' ? 375 : 390;
}

/** Capture the actual viewport and geometric candidates. Partially visible
 * rows in a scroll container are normal; center hit tests are diagnostic, not
 * a blanket WCAG or interaction certification. */
async function geometry(page: Page, selector: string) {
  return page.evaluate((selector) => {
    const doc = document.documentElement;
    const w = window.innerWidth,
      h = window.innerHeight;
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return (
        r.width > 0 &&
        r.height > 0 &&
        s.display !== 'none' &&
        s.visibility !== 'hidden' &&
        Number(s.opacity) > 0
      );
    };
    const active = [...document.querySelectorAll(selector)].filter(visible).at(-1) ?? document.body;
    const name = (el: Element) =>
      (
        el.getAttribute('aria-label') ??
        el.getAttribute('title') ??
        el.textContent ??
        el.getAttribute('placeholder') ??
        el.tagName
      )
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 100);
    const controls = [
      ...active.querySelectorAll(
        'button,a[href],input,select,textarea,[role="button"],[role="tab"]',
      ),
    ]
      .filter(visible)
      .filter((el) => !el.matches(':disabled,[aria-disabled="true"],input[type="hidden"]'));
    const small: {
      name: string;
      width: number;
      height: number;
      hitWidth: number | null;
      hitHeight: number | null;
      fullyVisible: boolean;
    }[] = [];
    const clipped: { name: string; edge: string }[] = [];
    const blocked: { name: string; by: string }[] = [];
    const hits = (el: Element, x: number, y: number) => {
      const hit = document.elementFromPoint(x, y);
      return !!hit && el.contains(hit);
    };
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      if (r.bottom <= 0 || r.top >= h || r.right <= 0 || r.left >= w) continue;
      const cx = r.x + r.width / 2,
        cy = r.y + r.height / 2;
      const fullyVisible = r.top >= 0 && r.bottom <= h && r.left >= 0 && r.right <= w;
      const center = hits(el, cx, cy);
      // Probe the actual clickable hit region along both axes, including a CSS
      // pseudo-element expansion. Only count a fully visible, uncovered target.
      if (r.width < 43.5 || r.height < 43.5) {
        let hitWidth: number | null = null,
          hitHeight: number | null = null;
        if (fullyVisible && center) {
          const span = (horizontal: boolean) => {
            const max = Math.min(100, Math.ceil((horizontal ? r.width : r.height) / 2) + 24);
            let negative = 0,
              positive = 0;
            for (let d = 1; d <= max; d++) {
              if (!hits(el, cx - (horizontal ? d : 0), cy - (horizontal ? 0 : d))) break;
              negative = d;
            }
            for (let d = 1; d <= max; d++) {
              if (!hits(el, cx + (horizontal ? d : 0), cy + (horizontal ? 0 : d))) break;
              positive = d;
            }
            return negative + positive + 1;
          };
          hitWidth = span(true);
          hitHeight = span(false);
        }
        small.push({
          name: name(el),
          width: Math.round(r.width * 10) / 10,
          height: Math.round(r.height * 10) / 10,
          hitWidth,
          hitHeight,
          fullyVisible,
        });
      }
      if (r.left < -1 || r.right > w + 1) clipped.push({ name: name(el), edge: 'viewport-x' });
      if (fullyVisible && !center) {
        const hit = document.elementFromPoint(cx, cy);
        if (hit && !hit.contains(el)) blocked.push({ name: name(el), by: name(hit) });
      }
    }
    const candidates = [document.scrollingElement, ...active.querySelectorAll('*')]
      .filter((el): el is Element => el !== null)
      .filter(
        (el) =>
          visible(el) &&
          el.scrollHeight - el.clientHeight > 2 &&
          (el === document.scrollingElement ||
            ['auto', 'scroll'].includes(getComputedStyle(el).overflowY)),
      );
    // Count complete, unoccluded purchase rows in the normal viewport.
    const completeRows = [...document.querySelectorAll('.direct-purchase-row')].filter((el) => {
      const r = el.getBoundingClientRect();
      if (r.top < 0 || r.bottom > h || r.left < 0 || r.right > w) return false;
      const hit = document.elementFromPoint(r.x + r.width / 2, Math.max(r.y + 2, r.bottom - 3));
      return !!hit && (el.contains(hit) || hit.contains(el));
    }).length;
    const scrolls = candidates.map((el) => ({
      className: typeof el.className === 'string' ? el.className.slice(0, 90) : el.tagName,
      offset: Math.round(el.scrollTop),
      max: Math.round(el.scrollHeight - el.clientHeight),
    }));
    return {
      viewport: { width: w, height: h },
      documentOverflow: Math.max(0, doc.scrollWidth - doc.clientWidth),
      bodyOverflow: Math.max(0, document.body.scrollWidth - doc.clientWidth),
      small,
      clipped,
      blocked,
      completeRows,
      scrolls,
      theme: {
        root: doc.dataset['theme'] ?? null,
        systemDark: matchMedia('(prefers-color-scheme: dark)').matches,
      },
      fontRoot: getComputedStyle(doc).fontSize,
    };
  }, selector);
}
async function moveScroll(page: Page, selector: string, fraction: number) {
  await page.evaluate(
    ({ selector, fraction }) => {
      const active =
        [...document.querySelectorAll(selector)]
          .filter((el) => el.getBoundingClientRect().width > 0)
          .at(-1) ?? document.body;
      // For Review & Pay/Cart scroll the active panel, not the locked background document.
      const candidates = [
        ...(selector === 'body' ? [document.scrollingElement] : []),
        active,
        ...active.querySelectorAll('*'),
      ]
        .filter((el): el is Element => el !== null)
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return (
            r.width > 0 &&
            r.height > 0 &&
            el.scrollHeight - el.clientHeight > 2 &&
            (el === document.scrollingElement ||
              ['auto', 'scroll'].includes(getComputedStyle(el).overflowY))
          );
        });
      candidates.sort((a, b) => {
        const ar = a.getBoundingClientRect(),
          br = b.getBoundingClientRect();
        return (
          Math.min(br.width, innerWidth) * Math.min(br.height, innerHeight) -
          Math.min(ar.width, innerWidth) * Math.min(ar.height, innerHeight)
        );
      });
      for (const el of candidates.slice(0, 1))
        el.scrollTop = (el.scrollHeight - el.clientHeight) * fraction;
    },
    { selector, fraction },
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}
async function capture(
  page: Page,
  info: TestInfo,
  surface: Surface,
  label: string,
  fraction = 0,
  explicitSelector?: string,
) {
  const selector = explicitSelector ?? scope(surface);
  await moveScroll(page, selector, fraction);
  const metrics = await geometry(page, selector);
  const file = info.outputPath(label + '.png');
  await mkdir(dirname(file), { recursive: true });
  await page.screenshot({ path: file, fullPage: false, animations: 'disabled', caret: 'hide' });
  return { label, ...metrics };
}
async function offset(page: Page) {
  return page.evaluate(() => {
    let sum = 0;
    for (const el of [document.scrollingElement, ...document.querySelectorAll('*')])
      if (el && el.scrollTop > 0) sum += el.scrollTop;
    return sum;
  });
}
async function taskStep(
  page: Page,
  locator: Locator,
  steps: { name: string; scrollDelta: number }[],
  name: string,
) {
  const before = await offset(page);
  await locator.click();
  steps.push({ name, scrollDelta: Math.round(Math.abs((await offset(page)) - before)) });
}

async function exercise(
  surface: Surface,
  page: Page,
  steps: { name: string; scrollDelta: number }[],
  stress: boolean,
) {
  if (surface === 'admin') {
    // List anchor captured first; a real filter/detail/back task follows.
    return;
  }
  if (surface === 'operations') {
    await taskStep(
      page,
      page.getByRole('button', { name: 'Add one Single Smashed Patty' }),
      steps,
      'Add short product',
    );
    if (stress)
      await taskStep(
        page,
        page.getByRole('button', { name: /Add one Double TUX Extra Cheese Family Burger/ }),
        steps,
        'Add long product',
      );
    const mobile = page.getByRole('button', { name: /Review & pay/i });
    if (await mobile.isVisible()) await taskStep(page, mobile, steps, 'Open Review & Pay');
    await expect(
      page.getByRole('complementary', { name: 'Current order' }).filter({ visible: true }),
    ).toBeVisible();
    return;
  }
  await taskStep(
    page,
    page
      .getByRole('heading', { name: 'Double TUX Burger', exact: true })
      .locator('xpath=ancestor::div[@id][1]')
      .getByRole('button', { name: 'Add to Cart' }),
    steps,
    'Add short product',
  );
  if (stress)
    await taskStep(
      page,
      page
        .getByRole('heading', { name: /Double TUX Extra Cheese Family Burger/ })
        .locator('xpath=ancestor::div[@id][1]')
        .getByRole('button', { name: 'Add to Cart' }),
      steps,
      'Add long product',
    );
  await taskStep(
    page,
    page.getByRole('button', { name: 'Cart', exact: true }).filter({ visible: true }),
    steps,
    'Open Cart',
  );
  await expect(page.getByText('Your Cart', { exact: true })).toBeVisible();
}
async function measureTask(
  surface: Surface,
  page: Page,
  steps: { name: string; scrollDelta: number }[],
) {
  if (surface === 'admin') {
    const search = page.getByPlaceholder('Search purchases');
    await taskStep(page, search, steps, 'Focus purchase search');
    await search.fill('PUR-105');
    const row = page.locator('.direct-purchase-row').filter({ hasText: 'PUR-105' });
    await taskStep(page, row, steps, 'Inspect unpaid purchase');
    await expect(page.getByRole('region', { name: 'Purchase detail' })).toBeVisible();
    const back = page.getByRole('link', { name: /back to purchases/i });
    if (await back.isVisible()) {
      await taskStep(page, back, steps, 'Return to purchases');
      await expect(page.locator('.direct-purchase-row').first()).toBeVisible();
      return { searchRetained: (await search.inputValue()) === 'PUR-105' };
    }
    return { searchRetained: null };
  }
  const cash = page.getByRole('button', { name: 'Cash', exact: true }).filter({ visible: true });
  await taskStep(page, cash, steps, 'Select cash');
  return null;
}
async function runCase(
  surface: Surface,
  browser: Browser,
  info: TestInfo,
  width: number,
  theme: (typeof themes)[number],
  mode: 'normal' | 'zoom-proxy' | 'large-text' | 'landscape' = 'normal',
) {
  const actualWidth =
    mode === 'zoom-proxy' ? Math.floor(width / 2) : mode === 'landscape' ? 844 : width;
  const actualHeight = mode === 'zoom-proxy' ? 480 : mode === 'landscape' ? 390 : height(width);
  const context = await browser.newContext({
    viewport: { width: actualWidth, height: actualHeight },
    colorScheme: theme,
    hasTouch: actualWidth <= 430 || mode === 'landscape',
    deviceScaleFactor: mode === 'zoom-proxy' ? 2 : 1,
    reducedMotion: 'reduce',
  });
  await blockExternal(context);
  const page = await context.newPage();
  const steps: { name: string; scrollDelta: number }[] = [];
  const label = `${surface}-${theme}-${width}-${mode}`;
  try {
    const firstUsefulMs = await setups[surface](page, origin(surface));
    if (mode === 'large-text')
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '32px';
      });
    const shell =
      surface === 'admin' ? null : await capture(page, info, surface, label + '-shell', 0, 'body');
    const start = performance.now();
    await exercise(surface, page, steps, true);
    const anchorMs = Math.round(performance.now() - start);
    const captures = [
      ...(shell ? [shell] : []),
      await capture(page, info, surface, label + '-top'),
    ];
    let task: unknown = null;
    if (width === anchorWidth(surface) || width === 320 || mode !== 'normal') {
      captures.push(await capture(page, info, surface, label + '-middle', 0.5));
      captures.push(await capture(page, info, surface, label + '-end', 1));
    }
    if (width === anchorWidth(surface) && mode === 'normal') {
      await moveScroll(page, scope(surface), 0);
      task = await measureTask(surface, page, steps);
      captures.push(await capture(page, info, surface, label + '-task-end'));
    }
    return { surface, theme, width, mode, firstUsefulMs, anchorMs, steps, captures, task };
  } catch (error) {
    await page
      .screenshot({ path: info.outputPath(label + '-error.png'), fullPage: false })
      .catch(() => undefined);
    return { surface, theme, width, mode, error: String(error), steps, captures: [] };
  } finally {
    await context.close();
  }
}
for (const surface of ['admin', 'operations', 'menu'] as const) {
  test(`${surface}: fixture visual matrix, normal viewports and task measurements`, async ({
    browser,
  }, info) => {
    const results = [];
    const chosen = (process.env['TUX_VISUAL_WIDTHS'] ?? '')
      .split(',')
      .map(Number)
      .filter((n) => n > 0);
    for (const theme of themes) {
      for (const width of chosen.length ? chosen : widths)
        results.push(await runCase(surface, browser, info, width, theme));
    }
    if (!chosen.length) {
      for (const mode of ['zoom-proxy', 'large-text', 'landscape'] as const)
        results.push(
          await runCase(
            surface,
            browser,
            info,
            mode === 'zoom-proxy' ? 1440 : anchorWidth(surface),
            'light',
            mode,
          ),
        );
    }
    const out = info.outputPath(`${surface}-metrics.json`);
    await writeFile(
      out,
      JSON.stringify(
        {
          surface,
          browser: info.project.name,
          method:
            'Browser mocks/local fixtures; no production requests. ms from navigation to first actionable control; Ops includes scripted PIN/welcome. steps are scripted click equivalents; scrollDelta is absolute programmatic locator auto-scroll distance. 200% zoom proxy uses half CSS viewport + DPR2, not native browser zoom. Menu retains dark brand in both OS schemes.',
          results,
        },
        null,
        2,
      ),
    );
    console.log(
      `${surface} ${info.project.name}: ${results.length} cases, ${results.filter((r) => 'error' in r).length} setup/interaction errors; ${out}`,
    );
    expect(
      results
        .filter((r) => 'error' in r)
        .map((r) => ({ width: r.width, theme: r.theme, mode: r.mode, error: r.error })),
    ).toEqual([]);
  });
}

test('operations: long bilingual line keeps grouped monetary amount intact at phone and doubled text sizes', async ({
  browser,
}, info) => {
  for (const { width, scale } of [
    { width: 320, scale: 1 },
    { width: 375, scale: 1 },
    { width: 320, scale: 2 },
    { width: 375, scale: 2 },
    { width: 1024, scale: 1 },
    { width: 1440, scale: 1 },
  ]) {
    const context = await browser.newContext({
      viewport: { width, height: 812 },
      hasTouch: width < 900,
      colorScheme: 'light',
      reducedMotion: 'reduce',
    });
    await blockExternal(context);
    const page = await context.newPage();
    try {
      await setupOperations(page, origin('operations'));
      if (scale === 2)
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '32px';
        });
      const steps: { name: string; scrollDelta: number }[] = [];
      await exercise('operations', page, steps, true);
      const cart = page
        .getByRole('complementary', { name: 'Current order' })
        .filter({ visible: true });
      const line = cart
        .locator('.cart-line')
        .filter({ hasText: 'Double TUX Extra Cheese Family Burger' });
      await expect(line).toContainText('برجر عائلي جبنة وصوص');
      const amount = line.locator('.cart-line-top > strong');
      await expect(amount).toHaveText('EGP 12,345.67');
      const geometry = await amount.evaluate((element) => {
        const card = element.closest('.cart-line')!;
        const box = card.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(element);
        const fragments = Array.from(range.getClientRects());
        return {
          lines: new Set(fragments.map((r) => Math.round(r.y))).size,
          inside: fragments.every(
            (r) => r.x >= box.x - 1 && r.right <= box.right + 1 && r.right <= innerWidth + 1,
          ),
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          controls: Array.from(card.querySelectorAll('button')).map((button) => ({
            width: button.getBoundingClientRect().width,
            height: button.getBoundingClientRect().height,
          })),
        };
      });
      await page.screenshot({
        path: info.outputPath(`long-amount-${width}-${scale}x.png`),
        fullPage: false,
        animations: 'disabled',
      });
      expect(geometry.lines, `${width}px / ${scale}x amount rendered line count`).toBe(1);
      expect(geometry.inside, `${width}px / ${scale}x amount inside row`).toBe(true);
      expect(geometry.overflow).toBeLessThanOrEqual(1);
      if (width < 900)
        expect(geometry.controls.every((button) => button.width >= 44 && button.height >= 44)).toBe(
          true,
        );
      const submit = cart.getByRole('button', { name: 'Place Order' });
      await expect(submit).toHaveAttribute('aria-description', 'Payable total EGP 12,465.67');
      if (width < 900) await expect(submit).toContainText('EGP 12,465.67');
      else {
        await expect(cart.locator('.grand-total dd')).toHaveText('EGP 12,465.67');
        await expect(submit).toHaveText('Place Order');
      }
    } finally {
      await context.close();
    }
  }
});

test('operations long bilingual worker name stays single-line at 1024 and full name remains in account menu', async ({
  browser,
}, info) => {
  const context = await browser.newContext({
    viewport: { width: 1024, height: 768 },
    colorScheme: 'light',
  });
  try {
    await blockExternal(context);
    const page = await context.newPage();
    const name = 'Ahmed Mohamed – أحمد محمد عبد الرحمن مسؤول التشغيل والمخزون';
    await setupOperations(page, origin('operations'), name);
    const operator = page.locator('.operator-name');
    await expect(operator).toHaveText(name);
    const measures = await operator.evaluate((el) => ({
      whiteSpace: getComputedStyle(el).whiteSpace,
      textOverflow: getComputedStyle(el).textOverflow,
      height: el.getBoundingClientRect().height,
      lineHeight: parseFloat(getComputedStyle(el).lineHeight),
      overflow: document.documentElement.scrollWidth - innerWidth,
    }));
    expect(measures.whiteSpace).toBe('nowrap');
    expect(measures.textOverflow).toBe('ellipsis');
    expect(measures.overflow).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath('operator-long-name-1024.png') });
    await page.locator('.operator-trigger').click();
    await expect(page.locator('.operator-menu-summary strong')).toHaveText(name);
    await page.screenshot({ path: info.outputPath('operator-full-name-menu-1024.png') });
    await page.locator('.operator-trigger').click();
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('button', { name: 'Expenses', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Back to More', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Back to More', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Bulk Stock', exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('operations-secondary-back-more-375.png') });
  } finally {
    await context.close();
  }
});

test('operations 200 percent text keeps header and all four phone navigation labels inside their own hit targets', async ({
  browser,
}, info) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 640 },
    colorScheme: 'dark',
  });
  try {
    await blockExternal(context);
    const page = await context.newPage();
    await setupOperations(page, origin('operations'), 'Ahmed Mohamed – أحمد محمد مسؤول التشغيل');
    await page.getByRole('button', { name: 'Orders Board', exact: true }).click();
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 640 });
      await page.evaluate(() => (document.documentElement.style.fontSize = '32px'));
      const nav = page.getByRole('navigation', { name: 'Operations' });
      await expect(nav).toBeVisible();
      const result = await nav.evaluate((el) =>
        Array.from(el.querySelectorAll(':scope > button')).map((button) => {
          const box = button.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(button);
          const text = Array.from(range.getClientRects());
          return {
            name: button.textContent?.trim(),
            inside: text.every(
              (r) =>
                r.x >= box.x - 1 &&
                r.right <= box.right + 1 &&
                r.y >= box.y - 1 &&
                r.bottom <= box.bottom + 1,
            ),
          };
        }),
      );
      await page.screenshot({ path: info.outputPath(`navigation-200percent-${width}.png`) });
      expect(
        result.every((r) => r.inside),
        JSON.stringify(result),
      ).toBe(true);
      expect(
        await nav.evaluate((el) => Math.round(el.getBoundingClientRect().width)),
      ).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      expect(
        await nav.evaluate(
          (el) =>
            new Set(
              Array.from(el.querySelectorAll(':scope > button')).map((b) =>
                Math.round(b.getBoundingClientRect().y),
              ),
            ).size,
        ),
      ).toBe(2);
    }
  } finally {
    await context.close();
  }
});
