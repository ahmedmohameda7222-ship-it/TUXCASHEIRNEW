import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import bidiFactory from 'bidi-js';
import type {
  SalesGroup,
  SimpleInventoryReport,
  SimpleInventoryRow,
  SimpleProductsReport,
  SimpleProfitReport,
  SimpleReportResponse,
  SimpleSalesReport,
} from '@tux/admin-contracts';
import { TUX_REPORT_LOGO_PATH } from './simpleReportLogo.js';
import {
  INTER_REGULAR_COVERAGE,
  INTER_BOLD_COVERAGE,
  ARABIC_COVERAGE,
} from './simpleReportFontCoverage.js';

// Actual licensed fonts used in the approved design. Kept in the server-only function bundle;
// PDFKit subsets embedded fonts to glyphs used in each export.
const regularFont = fileURLToPath(new URL('./assets/Inter-Regular.ttf', import.meta.url));
const boldFont = fileURLToPath(new URL('./assets/Inter-Bold.ttf', import.meta.url));
const arabicFont = fileURLToPath(new URL('./assets/NotoSansArabic-Regular.ttf', import.meta.url));
const bidi = bidiFactory();
const W = 595.28,
  H = 841.89,
  M = 40,
  CW = W - 2 * M;
const INK = '#161B19',
  MUT = '#535F5B',
  GREY = '#DCE4E0',
  PALE = '#F4F7F5',
  ACC = '#11634D',
  ACCP = '#E7F1EC',
  LITE = '#8BA79A',
  RED = '#8B3E30',
  WHITE = '#FFFFFF';
const NA = 'Not available';
const MAX_ROWS = 15000,
  MAX_PAGES = 200,
  MAX_BYTES = 12 * 1024 * 1024;
const num = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 6 });
const moneyNum = new Intl.NumberFormat('en-GB', {
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});
const exactMoneyNum = new Intl.NumberFormat('en-GB', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const labels = {
  sales: ['01', 'Sales', 'Net revenue, order activity and fulfilment performance'],
  products: [
    '02',
    'Product Performance',
    'Product revenue and units sold within the selected period',
  ],
  profit: [
    '03',
    'Profit & Costs',
    'Operating performance using recognized sales and recorded costs',
  ],
  'inventory-consumption': [
    '04',
    'Inventory & Purchasing',
    'Ingredient usage, stock waste and recorded purchase prices',
  ],
} as const;
export type SimpleReportPdfOptions = {
  readonly shopName: string;
  readonly generatedAt: string;
  readonly categoryLabel?: string;
};

type FontName = 'Inter' | 'Inter-Bold' | 'Arabic';
type Align = 'left' | 'right' | 'center';
type TextRun = {
  readonly text: string;
  readonly font: FontName;
  readonly level: number;
  readonly start: number;
  readonly end: number;
};
const unicodeArabic = /\p{Script=Arabic}|[\u200C\u200D]/u;
const arabicMark = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/u;
const bidiFormat = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

/** A UAX #9 visual run order, retaining the logical text inside Arabic runs so fontkit
 * can apply contextual joining and ligatures. Latin and Arabic use their own embedded font. */
export function simplePdfTextRuns(text: string, bold = false): TextRun[] {
  const baseFont = bold ? 'Inter-Bold' : 'Inter';
  if (!unicodeArabic.test(text) && !bidiFormat.test(text)) {
    return text ? [{ text, font: baseFont, level: 0, start: 0, end: text.length }] : [];
  }
  const embedding = bidi.getEmbeddingLevels(text);
  const mirror = bidi.getMirroredCharactersMap(text, embedding.levels);
  const logical: TextRun[] = [];
  let offset = 0;
  for (const char of text) {
    const start = offset;
    offset += char.length;
    if (bidiFormat.test(char)) continue;
    const level = embedding.levels[start] ?? 0;
    const prev = logical.at(-1);
    // Same-font spaces between Arabic words preserve shaping and paragraph ordering.
    const font =
      unicodeArabic.test(char) ||
      arabicMark.test(char) ||
      (char === ' ' && (level & 1) !== 0 && prev?.font === 'Arabic')
        ? 'Arabic'
        : baseFont;
    // Arabic shaping mirrors punctuation automatically when using that font; punctuation in
    // Latin runs is explicitly mirrored by bidi-js if it belongs to an RTL scope.
    const glyphText = font === 'Arabic' ? char : (mirror.get(start) ?? char);
    if (prev && prev.level === level && prev.font === font && prev.end === start) {
      logical[logical.length - 1] = { ...prev, text: prev.text + glyphText, end: offset };
    } else logical.push({ text: glyphText, font, level, start, end: offset });
  }
  const visual = bidi.getReorderedIndices(text, embedding);
  // The leftmost visual character in each run defines visual run order; never reverse the
  // logical Arabic run itself (doing so would break glyph joining).
  const positions = new Map(visual.map((index, pos) => [index, pos]));
  const order = (run: TextRun) => {
    let min = Infinity;
    for (let i = run.start; i < run.end; i++) min = Math.min(min, positions.get(i) ?? Infinity);
    return min;
  };
  return logical
    .sort((a, b) => order(a) - order(b))
    .map((run) => {
      // Fontkit lays Arabic-script runs out RTL, including Arabic-Indic numerals.
      // UAX #9 assigns numeric sequences an even level, so compensate only for
      // numeric Arabic runs (letters retain logical joining order). Neutral Latin
      // odd-level runs are mirrored and reversed for correct punctuation spacing.
      const arabicNumber =
        run.font === 'Arabic' &&
        (run.level & 1) === 0 &&
        /^[\p{Number}\u066B\u066C]+$/u.test(run.text);
      const rtlLatin = run.font !== 'Arabic' && (run.level & 1) !== 0;
      return arabicNumber || rtlLatin
        ? { ...run, text: Array.from(run.text).reverse().join('') }
        : run;
    });
}
function validInteger(value: number): number {
  if (!Number.isSafeInteger(value)) throw new Error('report_export_amount_invalid');
  return value;
}
function amount(value: number | null): string {
  if (value === null) return NA;
  const integer = validInteger(value);
  return (
    (integer < 0 ? '-' : '') +
    (integer % 100 ? exactMoneyNum : moneyNum).format(Math.abs(integer) / 100)
  );
}
function egp(value: number | null, exact = false): string {
  if (value === null) return NA;
  const integer = validInteger(value);
  return `${integer < 0 ? '-' : ''}EGP ${(exact || integer % 100 ? exactMoneyNum : moneyNum).format(Math.abs(integer) / 100)}`;
}
function deduction(value: number | null): string {
  if (value === null) return NA;
  return value < 0 ? `+${amount(-value)}` : value === 0 ? '0' : `(${amount(value)})`;
}
function percentage(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return NA;
  return `${value.toFixed(1)}%`;
}
function quantity(value: number, unit: string): string {
  return `${num.format(validInteger(value) / 1_000_000)} ${unit}`;
}
function rangeLabel(from: string, to: string): string {
  const f = new Date(`${from}T00:00:00Z`),
    t = new Date(`${to}T00:00:00Z`);
  if (!Number.isFinite(f.valueOf()) || !Number.isFinite(t.valueOf()) || f > t)
    throw new Error('report_export_query_failed');
  const date = (d: Date) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })
      .format(d)
      .toUpperCase();
  if (from === to) return date(f);
  if (from.slice(0, 7) === to.slice(0, 7)) return `${f.getUTCDate()}–${date(t)}`;
  return `${date(f)} – ${date(t)}`;
}
function dayLabel(group: SalesGroup): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(group.key)) return group.label;
  const d = new Date(`${group.key}T00:00:00Z`);
  return Number.isFinite(d.valueOf())
    ? new Intl.DateTimeFormat('en-GB', {
        timeZone: 'UTC',
        weekday: 'short',
        day: 'numeric',
      }).format(d)
    : group.label;
}
function validateRows(report: SimpleReportResponse): void {
  const size =
    report.area === 'sales'
      ? report.daily.length +
        report.hourly.length +
        report.fulfillment.length +
        report.sources.length
      : report.area === 'profit'
        ? report.expenseBreakdown.length
        : report.rows.length;
  if (size > MAX_ROWS) throw new Error('report_export_too_large');
}

class DocumentLayout {
  readonly doc: PDFKit.PDFDocument;
  readonly unknownLabels = new Map<string, string>();
  private readonly widths = new Map<string, number>();
  pageCount = 0;
  currentY = 0;
  constructor(
    readonly report: SimpleReportResponse,
    readonly options: SimpleReportPdfOptions,
  ) {
    // No implicit pages or line-wrapping-induced blank pages, footers are written after layout.
    this.doc = new PDFDocument({
      size: [W, H],
      margin: 0,
      autoFirstPage: false,
      bufferPages: true,
      pdfVersion: '1.4',
      compress: true,
      font: regularFont,
      info: {
        Title: 'TUX | ' + labels[report.area][1],
        Author: 'TUX',
        Subject: 'Owner report',
        CreationDate: new Date(options.generatedAt),
      },
    });
    this.doc.registerFont('Inter', regularFont);
    this.doc.registerFont('Inter-Bold', boldFont);
    this.doc.registerFont('Arabic', arabicFont);
  }
  private runWidth(run: TextRun, fs: number): number {
    const key = `${run.font}:${fs}:${run.text}`;
    const cached = this.widths.get(key);
    if (cached !== undefined) return cached;
    const result = this.doc
      .font(run.font)
      .fontSize(fs)
      .widthOfString(run.text, run.font === 'Arabic' ? { features: [] } : {});
    if (this.widths.size < 30000) this.widths.set(key, result);
    return result;
  }
  private rawWidth(s: string, fs: number, bold = false): number {
    return simplePdfTextRuns(s, bold).reduce((sum, run) => sum + this.runWidth(run, fs), 0);
  }
  /** Keep emoji/unsupported scripts explicit instead of rendering .notdef glyphs. The Arabic
   * and Latin scripts use their embedded fonts and actual visible glyphs; other names are
   * registered with exact original codepoints on a continuation page. */
  safeLabel(value: string): string {
    const s =
      Array.from(value)
        .map((char) => {
          const code = char.codePointAt(0)!;
          return code < 32 || code === 127 ? ' ' : char;
        })
        .join('')
        .trim() || '(Unnamed)';
    // Inter supports Latin, Greek and Cyrillic. Arabic gets Noto; any unknown script or
    // emoji is intentionally registered rather than silently substituted.
    const supported = Array.from(s).every(
      (char) =>
        /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Arabic}\p{Number}\p{Mark}\p{Punctuation}\p{Separator}+×÷=<>%$€£°·•→−–—]$/u.test(
          char,
        ) ||
        unicodeArabic.test(char) ||
        bidiFormat.test(char),
    );
    const covers = (ranges: readonly (readonly [number, number])[], code: number) =>
      ranges.some(([from, to]) => code >= from && code <= to);
    const supportedGlyphs = simplePdfTextRuns(s).every((run) =>
      Array.from(run.text).every((char) => {
        const code = char.codePointAt(0)!;
        if (char === '\u200C' || char === '\u200D') return true;
        return run.font === 'Arabic'
          ? covers(ARABIC_COVERAGE, code)
          : covers(INTER_REGULAR_COVERAGE, code) && covers(INTER_BOLD_COVERAGE, code);
      }),
    );
    if (supported && supportedGlyphs) return s;
    const existing = this.unknownLabels.get(s);
    if (existing) return existing;
    const key = `Unicode label ${String(this.unknownLabels.size + 1).padStart(3, '0')}`;
    this.unknownLabels.set(s, key);
    return key;
  }
  width(s: string, fs = 10, bold = false): number {
    return this.rawWidth(s, fs, bold);
  }
  txt(
    x: number,
    y: number,
    text: string,
    fs = 10,
    bold = false,
    color = INK,
    align: Align = 'left',
    maxWidth?: number,
  ): void {
    let str = text;
    // User data enters through safeLabel; our own labels can include typographic symbols.
    let size = fs;
    let width = this.rawWidth(str, size, bold);
    if (maxWidth !== undefined && width > maxWidth) {
      size = Math.max(6, (fs * maxWidth) / width);
      width = this.rawWidth(str, size, bold);
    }
    if (maxWidth !== undefined && width > maxWidth) {
      // Callers displaying complete rows use wrap(). Only compact headings/preview cells
      // may shorten text; full data remains in the tabular detail pages.
      const chars = Array.from(str);
      while (chars.length > 1 && this.rawWidth(chars.join('') + '…', size, bold) > maxWidth)
        chars.pop();
      str = chars.join('') + '…';
      width = this.rawWidth(str, size, bold);
    }
    let at = align === 'right' ? x - width : align === 'center' ? x - width / 2 : x;
    // ActualText describes the logical source for accessibility/text extraction; the visible
    // content is laid out in visual run order with joined Arabic glyphs.
    this.doc.markContent('Span', { actual: str });
    for (const run of simplePdfTextRuns(str, bold)) {
      this.doc.font(run.font).fontSize(size).fillColor(color);
      this.doc.text(run.text, at, y + size * 0.76, {
        lineBreak: false,
        baseline: 'alphabetic',
        ...(run.font === 'Arabic' ? { features: [] } : {}),
      });
      at += this.runWidth(run, size);
    }
    this.doc.endMarkedContent();
  }
  wrap(value: string, w: number, fs = 9, bold = false): string[] {
    const words = value.split(/\s+/u);
    const lines: string[] = [];
    let current = '';
    const flush = () => {
      if (current) {
        lines.push(current);
        current = '';
      }
    };
    for (const word of words) {
      if (this.width((current ? current + ' ' : '') + word, fs, bold) <= w) {
        current += (current ? ' ' : '') + word;
        continue;
      }
      flush();
      if (this.width(word, fs, bold) <= w) {
        current = word;
        continue;
      }
      for (const char of Array.from(word)) {
        if (current && this.width(current + char, fs, bold) > w) flush();
        current += char;
      }
    }
    flush();
    return lines.length ? lines : [''];
  }
  line(x: number, y: number, x2: number, y2: number, color = GREY, width = 0.7): void {
    this.doc
      .save()
      .strokeColor(color)
      .lineWidth(width)
      .moveTo(x, y)
      .lineTo(x2, y2)
      .stroke()
      .restore();
  }
  rect(x: number, y: number, w: number, h: number, fill = WHITE, stroke = GREY, r = 7): void {
    this.doc.save().lineWidth(0.7).roundedRect(x, y, w, h, r).fillAndStroke(fill, stroke).restore();
  }
  fillRect(x: number, y: number, w: number, h: number, fill: string, r = 0): void {
    if (w <= 0 || h <= 0) return;
    this.doc.save();
    if (r) this.doc.roundedRect(x, y, w, h, Math.min(r, w / 2, h / 2));
    else this.doc.rect(x, y, w, h);
    this.doc.fill(fill).restore();
  }
  title(x: number, y: number, s: string, caption?: string): void {
    this.txt(x, y, s, 12, true);
    if (caption) this.txt(x, y + 18, caption, 8.5, false, MUT, 'left', CW - (x - M) - 10);
  }
  page(continued?: string): void {
    if (++this.pageCount > MAX_PAGES) throw new Error('report_export_too_large');
    this.doc.addPage({ size: [W, H], margin: 0 });
    // Original vector from the menu brand artwork, drawn black on white for print.
    this.doc
      .save()
      .translate(M, 28)
      .scale(52 / 516)
      .path(TUX_REPORT_LOGO_PATH)
      .fill('#000000', 'even-odd')
      .restore();
    this.txt(M + 36, 31, 'TUX', 17, true);
    this.txt(
      M + 36,
      52,
      `${this.safeLabel(this.options.shopName)} | Owner reports`,
      9,
      false,
      MUT,
      'left',
      225,
    );
    this.txt(
      W - M,
      30,
      rangeLabel(this.report.fromDate, this.report.toDate),
      10,
      true,
      INK,
      'right',
      CW - 286,
    );
    this.txt(W - M, 46, 'Cairo time  /  EGP', 8.5, false, MUT, 'right');
    this.rect(W - M - 92, 61, 92, 17, PALE, GREY, 4);
    this.txt(W - M - 46, 65, 'OWNER REPORT', 7, true, MUT, 'center');
    this.line(M, 91, W - M, 91);
    const [index, title, subtitle] = labels[this.report.area];
    this.txt(M, 108, `${index} / OWNER REPORT`, 8.5, true, ACC);
    this.txt(M, 128, title, continued ? 25 : 27, true, INK, 'left', CW);
    const scopeSubtitle =
      this.report.area === 'products' && this.options.categoryLabel !== undefined
        ? `Category: ${this.safeLabel(this.options.categoryLabel)} | Net merchandise performance`
        : subtitle;
    this.txt(
      M,
      166,
      continued && this.report.area === 'products' && this.options.categoryLabel !== undefined
        ? `${continued} | Category: ${this.safeLabel(this.options.categoryLabel)}`
        : (continued ?? scopeSubtitle),
      10,
      false,
      MUT,
      'left',
      CW,
    );
    this.currentY = 195;
  }
  metrics(items: readonly [string, string, string][], y = 195): void {
    const w = (CW - 22) / 3;
    items.forEach(([label, value, detail], i) => {
      const x = M + i * (w + 11);
      this.rect(x, y, w, 77, i === 0 ? PALE : WHITE);
      this.txt(x + 13, y + 13, label, 8.5, true, MUT, 'left', w - 26);
      this.txt(x + 13, y + 31, value, 18, true, i === 0 ? ACC : INK, 'left', w - 26);
      this.txt(x + 13, y + 58, detail, 8, false, MUT, 'left', w - 26);
    });
  }
  note(y: number, heading: string, message: string): void {
    this.rect(M, y, CW, 43, PALE, PALE, 5);
    this.txt(M + 12, y + 9, heading, 8, true, ACC, 'left', CW - 24);
    this.txt(M + 12, y + 23, message, 8.2, false, MUT, 'left', CW - 24);
  }
  tableHeader(y: number, cols: readonly Column[]): number {
    this.rect(M, y, CW, 27, PALE, PALE, 4);
    let x = M;
    for (const c of cols) {
      this.txt(
        c.align === 'right' ? x + c.width - 10 : x + 10,
        y + 9,
        c.label,
        8,
        true,
        MUT,
        c.align,
        c.width - 20,
      );
      x += c.width;
    }
    return y + 27;
  }
  tableRow(
    y: number,
    cols: readonly Column[],
    values: readonly string[],
    lastY: number,
    minHeight = 25,
  ): number | null {
    const cells = cols.map((c, i) => this.wrap(values[i] ?? '', c.width - 20, 9, i === 0));
    const rowHeight = Math.max(minHeight, Math.max(...cells.map((x) => x.length)) * 12 + 12);
    if (y + rowHeight > lastY) return null;
    let x = M;
    cells.forEach((lines, i) => {
      const c = cols[i]!;
      lines.forEach((s, j) =>
        this.txt(
          c.align === 'right' ? x + c.width - 10 : x + 10,
          y + 9 + j * 12,
          s,
          9,
          i === 0,
          INK,
          c.align,
          c.width - 20,
        ),
      );
      x += c.width;
    });
    this.line(M, y + rowHeight, W - M, y + rowHeight);
    return y + rowHeight;
  }
  continuation(
    heading: string,
    cols: readonly Column[],
    rows: readonly (readonly string[])[],
  ): void {
    let index = 0;
    while (index < rows.length) {
      this.page(heading);
      this.title(M, 195, heading);
      let y = this.tableHeader(221, cols);
      const start = index;
      while (index < rows.length) {
        const next = this.tableRow(y, cols, rows[index]!, 779);
        if (next === null) break;
        y = next;
        index++;
      }
      if (index === start) throw new Error('report_export_too_large');
    }
  }
  finish(): void {
    // Unsupported scripts only: register original codepoints visibly. Arabic itself
    // never uses this fallback for standard Arabic text.
    if (this.unknownLabels.size) {
      const rows = [...this.unknownLabels.entries()].map(([original, key]) => [
        key,
        Array.from(original)
          .map((c) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`)
          .join(' '),
      ]);
      this.continuation(
        'Unicode label register',
        [
          { label: 'LABEL KEY', width: 135, align: 'left' },
          { label: 'EXACT ORIGINAL CODEPOINTS', width: CW - 135, align: 'left' },
        ],
        rows,
      );
    }
    const date = new Date(this.options.generatedAt);
    if (!Number.isFinite(date.valueOf())) throw new Error('report_export_query_failed');
    const generated = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Cairo',
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date);
    const { start, count } = this.doc.bufferedPageRange();
    for (let i = 0; i < count; i++) {
      this.doc.switchToPage(start + i);
      this.line(M, 795, W - M, 795);
      this.txt(M, 806, `TUX | ${this.safeLabel(this.options.shopName)}`, 8, true, MUT, 'left', 133);
      this.txt(W / 2, 806, `Generated ${generated} (Cairo)`, 8, false, MUT, 'center', 255);
      this.txt(W - M, 806, `${i + 1} / ${count}`, 8, true, MUT, 'right');
    }
  }
}
type Column = { label: string; width: number; align: 'left' | 'right' };
const groupColumns: readonly Column[] = [
  { label: 'GROUP', width: CW - 215, align: 'left' },
  { label: 'PAID ORDERS', width: 100, align: 'right' },
  { label: 'NET SALES (EGP)', width: 115, align: 'right' },
];
const groupRows = (d: DocumentLayout, groups: readonly SalesGroup[]) =>
  groups.map((g) => [
    d.safeLabel(g.label),
    num.format(validInteger(g.paidOrderCount)),
    amount(g.netSalesMinor),
  ]);

function renderSales(d: DocumentLayout, r: SimpleSalesReport): void {
  d.page();
  d.metrics([
    ['NET SALES', egp(r.netSalesMinor), 'Paid sales, net of refunds'],
    [
      'PAID ORDERS',
      num.format(validInteger(r.paidOrderCount)),
      `${num.format(validInteger(r.totalOrderCount))} total orders`,
    ],
    ['AVERAGE ORDER', egp(r.averageOrderMinor, true), 'Net sales / paid orders'],
  ]);
  d.rect(M, 294, CW, 233);
  const daily = [...r.daily].sort((a, b) => a.key.localeCompare(b.key));
  const groupSize = Math.max(1, Math.ceil(daily.length / 12));
  const chart: { label: string; value: number }[] = [];
  for (let i = 0; i < daily.length; i += groupSize) {
    const chunk = daily.slice(i, i + groupSize);
    chart.push({
      label:
        groupSize === 1
          ? dayLabel(chunk[0]!)
          : `${chunk[0]!.key.slice(5)}–${chunk.at(-1)!.key.slice(5)}`,
      value: validInteger(chunk.reduce((sum, g) => sum + validInteger(g.netSalesMinor), 0)) / 100,
    });
  }
  d.title(
    M + 15,
    309,
    groupSize === 1 ? 'Daily net sales' : 'Net sales by date group',
    groupSize === 1
      ? 'EGP by Cairo calendar date'
      : 'Adjacent calendar dates grouped; complete daily values on following pages',
  );
  if (!chart.length)
    d.txt(W / 2, 414, 'No sales activity recorded in this period', 10, false, MUT, 'center');
  else {
    const left = M + 55,
      w = CW - 73,
      top = 353,
      bottom = 493,
      h = bottom - top;
    const max = Math.max(0, ...chart.map((p) => p.value)),
      min = Math.min(0, ...chart.map((p) => p.value));
    const span = max - min || 1;
    const rawStep = span / 4;
    const magnitude = 10 ** Math.floor(Math.log10(rawStep));
    const ratio = rawStep / magnitude;
    const step = (ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 5 ? 5 : 10) * magnitude;
    const topValue = max > 0 ? Math.ceil(max / step) * step : min === 0 ? step : 0,
      bottomValue = min < 0 ? Math.floor(min / step) * step : 0;
    const plotBottom = min < 0 ? bottom - 12 : bottom;
    const plotHeight = h - (bottom - plotBottom);
    const project = (v: number) =>
      plotBottom - ((v - bottomValue) / (topValue - bottomValue)) * plotHeight;
    const ticks: number[] = [];
    for (let tick = bottomValue; tick <= topValue + step / 10; tick += step) ticks.push(tick);
    for (const value of ticks) {
      const yy = project(value);
      d.line(left, yy, left + w, yy, GREY, 0.6);
      d.txt(
        left - 8,
        yy - 5,
        Math.abs(value) >= 1000 ? `${moneyNum.format(value / 1000)}k` : moneyNum.format(value),
        7,
        false,
        MUT,
        'right',
        43,
      );
    }
    const slot = w / chart.length,
      bw = Math.min(34, slot * 0.62),
      zero = project(0);
    chart.forEach((p, i) => {
      const x = left + i * slot + (slot - bw) / 2,
        yy = project(p.value),
        barH = Math.abs(zero - yy);
      d.fillRect(
        x,
        Math.min(yy, zero),
        bw,
        barH,
        p.value < 0 ? RED : i === chart.length - 1 ? ACC : LITE,
        3,
      );
      d.txt(
        x + bw / 2,
        p.value >= 0 ? yy - 12 : yy + 3,
        amount(Math.round(p.value * 100)),
        7.3,
        true,
        INK,
        'center',
        slot - 2,
      );
      d.txt(x + bw / 2, bottom + 9, d.safeLabel(p.label), 7.2, false, MUT, 'center', slot - 2);
    });
  }
  const w = (CW - 12) / 2;
  for (const [idx, data] of [r.fulfillment, r.sources].entries()) {
    const x = M + idx * (w + 12);
    d.rect(x, 546, w, 163);
    d.title(x + 13, 561, idx === 0 ? 'Fulfilment' : 'Order source');
    d.txt(x + w - 13, 564, 'SALES (EGP)', 7.3, true, MUT, 'right');
    const preview = data.slice(0, 2);
    const scale = Math.max(
      1,
      Math.abs(r.netSalesMinor),
      ...data.map((g) => Math.abs(g.netSalesMinor)),
    );
    if (!preview.length) d.txt(x + 13, 604, 'No recorded activity', 8.5, false, MUT);
    preview.forEach((g, j) => {
      const y = 592 + j * 49;
      d.txt(x + 13, y, d.safeLabel(g.label), 9, true, INK, 'left', w - 113);
      d.txt(x + w - 13, y, amount(g.netSalesMinor), 9, true, INK, 'right', 91);
      d.txt(
        x + 13,
        y + 15,
        `${num.format(validInteger(g.paidOrderCount))} orders`,
        8,
        false,
        MUT,
        'left',
        75,
      );
      const bw = w - 101;
      d.fillRect(x + 88, y + 17, bw, 5, PALE, 2.4);
      d.fillRect(
        x + 88,
        y + 17,
        (bw * Math.abs(g.netSalesMinor)) / scale,
        5,
        g.netSalesMinor < 0 ? RED : ACC,
        2.4,
      );
    });
    if (data.length > 2)
      d.txt(x + 13, 691, `${data.length - 2} more groups in the breakdown`, 7.6, false, MUT);
  }
  const best = daily.reduce<SalesGroup | null>(
    (b, g) => (g.paidOrderCount > 0 && (!b || g.netSalesMinor > b.netSalesMinor) ? g : b),
    null,
  );
  const peak = r.hourly.reduce<SalesGroup | null>(
    (b, g) => (g.paidOrderCount > 0 && (!b || g.paidOrderCount > b.paidOrderCount) ? g : b),
    null,
  );
  d.note(
    727,
    best ? `BEST DAY / ${d.safeLabel(best.label).toUpperCase()}` : 'BEST DAY',
    best
      ? `${egp(best.netSalesMinor)} across ${num.format(best.paidOrderCount)} paid orders.${peak ? ` Peak hour: ${d.safeLabel(peak.label)}.` : ''}`
      : 'No paid orders in this period.',
  );
  if (groupSize > 1) d.continuation('Daily sales breakdown', groupColumns, groupRows(d, daily));
  const hourlySummary = r.hourly
    .map(
      (g) =>
        `${d.safeLabel(g.label)}: ${amount(g.netSalesMinor)} (${num.format(g.paidOrderCount)} orders)`,
    )
    .join('  •  ');
  const compactHourly = `Hourly sales (EGP): ${hourlySummary}`;
  if (r.hourly.length && d.width(compactHourly, 7.2) <= CW)
    d.txt(M, 779, compactHourly, 7.2, false, MUT);
  else if (r.hourly.length)
    d.continuation('Hourly sales breakdown (Cairo)', groupColumns, groupRows(d, r.hourly));
  if (r.fulfillment.length > 2)
    d.continuation('Fulfilment breakdown', groupColumns, groupRows(d, r.fulfillment.slice(2)));
  if (r.sources.length > 2)
    d.continuation('Order source breakdown', groupColumns, groupRows(d, r.sources.slice(2)));
}

function renderProducts(d: DocumentLayout, r: SimpleProductsReport): void {
  d.page();
  const rows = [...r.rows].sort(
    (a, b) => b.revenueMinor - a.revenueMinor || a.name.localeCompare(b.name),
  );
  const top = rows[0];
  d.metrics([
    ['PRODUCT REVENUE', egp(r.revenueMinor), 'Net merchandise revenue'],
    [
      'UNITS SOLD',
      num.format(validInteger(r.unitsSold)),
      `${num.format(rows.length)} product entries`,
    ],
    [
      'TOP REVENUE',
      top ? egp(top.revenueMinor) : NA,
      top ? d.safeLabel(top.name) : 'No sold products',
    ],
  ]);
  d.rect(M, 294, CW, 173);
  d.title(
    M + 15,
    309,
    rows.length ? `Top ${Math.min(4, rows.length)} by revenue` : 'Product revenue',
    'Revenue in EGP • ranked by amount',
  );
  if (!rows.length) d.txt(W / 2, 376, 'No products sold in this period', 10, false, MUT, 'center');
  const max = Math.max(1, ...rows.slice(0, 4).map((row) => Math.abs(row.revenueMinor)));
  rows.slice(0, 4).forEach((row, i) => {
    const y = 347 + i * 27;
    d.txt(M + 15, y, d.safeLabel(row.name), 8.7, true, INK, 'left', 126);
    const bx = M + 151,
      bw = CW - 246;
    d.fillRect(bx, y + 1, bw, 8, PALE, 3.8);
    d.fillRect(
      bx,
      y + 1,
      (bw * Math.abs(row.revenueMinor)) / max,
      8,
      row.revenueMinor < 0 ? RED : i === 0 ? ACC : LITE,
      3.8,
    );
    d.txt(W - M - 15, y, amount(row.revenueMinor), 9, true, INK, 'right', 90);
  });
  d.title(
    M,
    486,
    'Product breakdown',
    'Net merchandise revenue after allocated discounts and linked merchandise returns.',
  );
  const cols: Column[] = [
    { label: 'PRODUCT', width: CW - 274, align: 'left' },
    { label: 'UNITS', width: 75, align: 'right' },
    { label: 'REVENUE (EGP)', width: 118, align: 'right' },
    { label: 'SHARE', width: 81, align: 'right' },
  ];
  const values = rows.map((row) => [
    d.safeLabel(row.name),
    num.format(validInteger(row.unitsSold)),
    amount(row.revenueMinor),
    percentage(r.revenueMinor > 0 ? (row.revenueMinor / r.revenueMinor) * 100 : null),
  ]);
  let y = d.tableHeader(521, cols),
    index = 0;
  while (index < values.length) {
    const next = d.tableRow(y, cols, values[index]!, 748);
    if (next === null) break;
    y = next;
    index++;
  }
  if (index === values.length) {
    d.txt(M + 10, y + 13, 'Total', 10, true);
    d.txt(M + CW - 274 + 75 - 10, y + 13, num.format(r.unitsSold), 10, true, INK, 'right', 55);
    d.txt(M + CW - 81 - 10, y + 13, amount(r.revenueMinor), 10, true, INK, 'right', 98);
    d.txt(
      W - M - 10,
      y + 13,
      percentage(r.revenueMinor > 0 ? 100 : null),
      10,
      true,
      INK,
      'right',
      61,
    );
  } else {
    d.txt(
      M + 10,
      y + 13,
      `Continued: ${values.length - index} remaining product rows`,
      8.5,
      false,
      MUT,
    );
    d.continuation('Product breakdown (continued)', cols, [
      ...values.slice(index),
      [
        'Total',
        num.format(r.unitsSold),
        amount(r.revenueMinor),
        percentage(r.revenueMinor > 0 ? 100 : null),
      ],
    ]);
  }
  // A monetary refund that has no item linkage cannot be attributed to an individual product.
  // The Sales report contains the complete posted refund total; avoid implying these totals match.
  if (index === values.length)
    d.txt(
      M,
      778,
      'Unallocated monetary refunds remain in Sales, not attributed to individual products.',
      7.7,
      false,
      MUT,
      'left',
      CW,
    );
}

function renderProfit(d: DocumentLayout, r: SimpleProfitReport): void {
  d.page();
  d.metrics([
    ['OPERATING PROFIT', egp(r.operatingProfitMinor), 'Estimated, from recorded costs'],
    ['GROSS PROFIT', egp(r.grossProfitMinor), 'Sales less consumed stock'],
    [
      'OPERATING MARGIN',
      percentage(
        r.operatingProfitMinor !== null && r.netSalesMinor > 0
          ? (r.operatingProfitMinor / r.netSalesMinor) * 100
          : null,
      ),
      'Profit / net sales',
    ],
  ]);
  d.rect(M, 294, CW, 166);
  d.title(
    M + 15,
    309,
    'Where the sales revenue goes',
    `Share of net sales • ${egp(r.netSalesMinor)}`,
  );
  const expenses =
    r.wasteCostMinor === null
      ? null
      : validInteger(r.salariesPaidMinor + r.wasteCostMinor + r.otherExpensesMinor);
  const amounts = [r.cogsMinor, expenses, r.operatingProfitMinor] as const;
  const canChart =
    r.netSalesMinor > 0 &&
    amounts.every((v) => v !== null && v >= 0) &&
    amounts.reduce<number>((sum, v) => sum + (v ?? 0), 0) === r.netSalesMinor;
  if (canChart) {
    const colors = [LITE, '#C6D1CC', ACC],
      names = ['Ingredient cost', 'Operating expenses', 'Operating profit'];
    let x = M + 15;
    const w = CW - 30;
    amounts.forEach((v, i) => {
      const part = (v ?? 0) / r.netSalesMinor,
        wi = w * part;
      d.fillRect(x, 353, wi, 31, colors[i]!);
      if (wi >= 36)
        d.txt(
          x + wi / 2,
          364,
          percentage(part * 100),
          10,
          true,
          i === 2 ? WHITE : INK,
          'center',
          wi - 4,
        );
      x += wi;
    });
    amounts.forEach((v, i) => {
      const x = M + 15 + (i * w) / 3;
      d.fillRect(x, 400, 8, 8, colors[i]!, 1.5);
      d.txt(x + 13, 400, names[i]!, 8, false, MUT, 'left', w / 3 - 14);
      d.txt(x + 13, 418, egp(v), 10, true, INK, 'left', w / 3 - 14);
    });
  } else {
    d.txt(
      M + 15,
      357,
      r.missingCostCount > 0
        ? 'Cost coverage is incomplete. Profit share is not available.'
        : 'Revenue share is not meaningful for these recorded amounts.',
      10,
      true,
      MUT,
      'left',
      CW - 30,
    );
    d.txt(
      M + 15,
      380,
      `${num.format(validInteger(r.missingCostCount))} missing cost records. Exact available values are in the statement below.`,
      8.5,
      false,
      MUT,
      'left',
      CW - 30,
    );
  }
  d.title(
    M,
    480,
    'Operating statement',
    'Costs shown as deductions; all figures exclude owner distributions.',
  );
  const cols: Column[] = [
    { label: 'DESCRIPTION', width: CW - 128, align: 'left' },
    { label: 'AMOUNT (EGP)', width: 128, align: 'right' },
  ];
  const values = [
    ['Net sales', amount(r.netSalesMinor)],
    ['Ingredients consumed (COGS)', deduction(r.cogsMinor)],
    ['Gross profit', amount(r.grossProfitMinor)],
    ['Staff salaries paid', deduction(r.salariesPaidMinor)],
    ['Stock waste', deduction(r.wasteCostMinor)],
    ['Other operating expenses', deduction(r.otherExpensesMinor)],
  ];
  let y = d.tableHeader(515, cols);
  for (const row of values) y = d.tableRow(y, cols, row, 720, 26)!;
  d.rect(M, y + 10, CW, 41, ACCP, ACCP, 6);
  d.txt(M + 12, y + 23, 'Estimated operating profit', 11, true, ACC);
  d.txt(W - M - 12, y + 21, egp(r.operatingProfitMinor), 15, true, ACC, 'right', 200);
  const expenseSummary = r.expenseBreakdown
    .map((row) => `${d.safeLabel(row.label)} ${amount(row.amountMinor)}`)
    .join('  +  ');
  const compactExpenses = `Other expenses (EGP): ${expenseSummary}`;
  const hasCompact = r.expenseBreakdown.length > 0 && d.width(compactExpenses, 7.9) <= CW;
  if (hasCompact) d.txt(M, 754, compactExpenses, 7.9, false, MUT);
  d.txt(
    M,
    hasCompact ? 768 : 754,
    r.missingCostCount > 0
      ? 'Cost coverage is incomplete; unavailable figures are never treated as zero.'
      : 'Event-based estimate, not accrual accounting. Purchases are not double-counted.',
    7.9,
    false,
    MUT,
    'left',
    CW,
  );
  if (r.expenseBreakdown.length && !hasCompact)
    d.continuation(
      'Other operating expense breakdown',
      cols,
      r.expenseBreakdown.map((row) => [d.safeLabel(row.label), amount(row.amountMinor)]),
    );
}

function inventoryValues(d: DocumentLayout, row: SimpleInventoryRow): string[] {
  return [
    d.safeLabel(row.name),
    quantity(row.usedMicros, d.safeLabel(row.unit)),
    amount(row.consumedCostMinor),
    quantity(row.purchasedMicros, d.safeLabel(row.unit)),
    amount(row.purchaseValueMinor),
  ];
}
function renderInventory(d: DocumentLayout, r: SimpleInventoryReport): void {
  d.page();
  d.metrics([
    ['CONSUMED STOCK COST', egp(r.consumedCostMinor), 'Recorded consumption cost'],
    ['PURCHASE VALUE', egp(r.purchaseValueMinor), 'Recorded received items'],
    ['STOCK WASTE COST', egp(r.wasteCostMinor), 'Separate operating cost'],
  ]);
  d.title(M, 295, 'Usage and purchases', 'Amounts are normalized to each ingredient’s stock unit');
  const cols: Column[] = [
    { label: 'INGREDIENT', width: 113, align: 'left' },
    { label: 'USED', width: 87, align: 'right' },
    { label: 'COST (EGP)', width: 100, align: 'right' },
    { label: 'PURCHASED', width: 92, align: 'right' },
    { label: 'VALUE (EGP)', width: CW - 392, align: 'right' },
  ];
  const values = r.rows.map((row) => inventoryValues(d, row));
  let y = d.tableHeader(330, cols),
    index = 0;
  while (index < values.length) {
    const next = d.tableRow(y, cols, values[index]!, 558);
    if (next === null) break;
    y = next;
    index++;
  }
  if (index === values.length) {
    d.txt(M + 10, y + 12, 'Total cost / value', 9, true);
    d.txt(M + 290, y + 12, amount(r.consumedCostMinor), 9, true, INK, 'right', 90);
    d.txt(W - M - 10, y + 12, amount(r.purchaseValueMinor), 9, true, INK, 'right', CW - 412);
  } else
    d.txt(
      M + 10,
      y + 12,
      `Continued: ${values.length - index} remaining ingredient rows`,
      8.5,
      false,
      MUT,
    );
  if (r.missingCostCount > 0)
    d.txt(
      M,
      577,
      `Cost coverage: ${num.format(validInteger(r.missingCostCount))} missing records. Unavailable costs are not estimated.`,
      7.7,
      false,
      MUT,
      'left',
      CW,
    );
  const waste = r.rows.filter(
    (row) => row.wasteMicros !== 0 || (row.wasteCostMinor !== 0 && row.wasteCostMinor !== null),
  );
  const prices = r.rows.filter(
    (row) => row.previousPriceMinor !== null || row.latestPriceMinor !== null,
  );
  const w = (CW - 12) / 2;
  let x = M;
  const py = 590;
  d.rect(x, py, w, 169);
  d.title(x + 13, py + 13, 'Recorded waste');
  d.txt(x + w - 13, py + 16, 'EGP', 8, true, MUT, 'right');
  if (!waste.length) d.txt(x + 13, py + 43, 'No recorded stock waste', 8.5, false, MUT);
  waste.slice(0, 4).forEach((row, i) => {
    const yy = py + 43 + i * 25;
    d.txt(
      x + 13,
      yy,
      `${d.safeLabel(row.name)} · ${quantity(row.wasteMicros, d.safeLabel(row.unit))}`,
      8.9,
      false,
      INK,
      'left',
      w - 98,
    );
    d.txt(x + w - 13, yy, amount(row.wasteCostMinor), 9, true, INK, 'right', 82);
    if (i < 3) d.line(x + 13, yy + 18, x + w - 13, yy + 18);
  });
  if (waste.length > 4)
    d.txt(x + 13, py + 150, `${waste.length - 4} more rows in the breakdown`, 7.7, false, MUT);
  x = M + w + 12;
  d.rect(x, py, w, 169);
  d.title(x + 13, py + 13, 'Purchase price movement');
  d.txt(x + 13, py + 29, 'Previous → latest price per unit (EGP)', 7.6, false, MUT, 'left', w - 26);
  if (!prices.length) d.txt(x + 13, py + 51, 'No recorded purchase prices', 8.5, false, MUT);
  const change = (row: SimpleInventoryRow) =>
    row.previousPriceMinor !== null && row.previousPriceMinor > 0 && row.latestPriceMinor !== null
      ? ((row.latestPriceMinor - row.previousPriceMinor) / row.previousPriceMinor) * 100
      : null;
  const movement = (row: SimpleInventoryRow) =>
    `${amount(row.previousPriceMinor)} → ${amount(row.latestPriceMinor)}/${d.safeLabel(row.unit)}`;
  prices.slice(0, 4).forEach((row, i) => {
    const yy = py + 51 + i * 25,
      p = change(row);
    d.txt(x + 13, yy, d.safeLabel(row.name), 8.5, true, INK, 'left', 55);
    d.txt(x + 73, yy, movement(row), 8, false, MUT, 'left', w - 136);
    d.txt(
      x + w - 13,
      yy,
      p === null ? NA : `${p > 0 ? '+' : ''}${percentage(p)}`,
      8.5,
      true,
      p === null ? MUT : p > 0 ? RED : ACC,
      'right',
      55,
    );
    if (i < 3) d.line(x + 13, yy + 17, x + w - 13, yy + 17);
  });
  if (prices.length > 4)
    d.txt(x + 13, py + 151, `${prices.length - 4} more rows in the breakdown`, 7.7, false, MUT);
  if (index < values.length)
    d.continuation('Usage and purchases (continued)', cols, [
      ...values.slice(index),
      ['Total cost / value', '', amount(r.consumedCostMinor), '', amount(r.purchaseValueMinor)],
    ]);
  if (waste.length > 4)
    d.continuation(
      'Recorded waste (continued)',
      [
        { label: 'INGREDIENT', width: CW - 220, align: 'left' },
        { label: 'WASTE', width: 100, align: 'right' },
        { label: 'COST (EGP)', width: 120, align: 'right' },
      ],
      waste
        .slice(4)
        .map((row) => [
          d.safeLabel(row.name),
          quantity(row.wasteMicros, d.safeLabel(row.unit)),
          amount(row.wasteCostMinor),
        ]),
    );
  if (prices.length > 4)
    d.continuation(
      'Purchase price movement (continued)',
      [
        { label: 'INGREDIENT', width: CW - 310, align: 'left' },
        { label: 'PREVIOUS (EGP)', width: 110, align: 'right' },
        { label: 'LATEST (EGP)', width: 110, align: 'right' },
        { label: 'CHANGE', width: 90, align: 'right' },
      ],
      prices
        .slice(4)
        .map((row) => [
          `${d.safeLabel(row.name)} / ${d.safeLabel(row.unit)}`,
          amount(row.previousPriceMinor),
          amount(row.latestPriceMinor),
          percentage(change(row)),
        ]),
    );
}

/** Render the selected, authorized report only. The BFF awaits the completed stream before
 * returning a download; bounded output and page size are enforced before sending headers. */
export async function renderSimpleReportPdf(
  report: SimpleReportResponse,
  options: SimpleReportPdfOptions,
): Promise<Buffer> {
  validateRows(report);
  const layout = new DocumentLayout(report, options),
    chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    let size = 0;
    layout.doc.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BYTES) {
        reject(new Error('report_export_too_large'));
        layout.doc.destroy();
        return;
      }
      chunks.push(chunk);
    });
    layout.doc.once('error', reject);
    layout.doc.once('end', () => resolve(Buffer.concat(chunks)));
  });
  try {
    switch (report.area) {
      case 'sales':
        renderSales(layout, report);
        break;
      case 'products':
        renderProducts(layout, report);
        break;
      case 'profit':
        renderProfit(layout, report);
        break;
      case 'inventory-consumption':
        renderInventory(layout, report);
        break;
    }
    layout.finish();
    layout.doc.end();
  } catch (error) {
    layout.doc.destroy(error instanceof Error ? error : new Error('report_export_query_failed'));
    await result.catch(() => undefined);
    throw error;
  }
  return result;
}
