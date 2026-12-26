import { describe, expect, it } from 'vitest';
import { inflateSync } from 'node:zlib';
import type { SimpleReportResponse } from '@tux/admin-contracts';
import { renderSimpleReportPdf, simplePdfTextRuns } from './simpleReportPdf.js';

const range = {
  ok: true,
  shopId: 'shop-maadi',
  fromDate: '2026-12-20',
  toDate: '2026-12-26',
} as const;
const options = { shopName: 'Maadi', generatedAt: '2026-12-26T19:00:00Z' };
const sales = {
  ...range,
  area: 'sales',
  netSalesMinor: 190050,
  paidOrderCount: 10,
  totalOrderCount: 12,
  averageOrderMinor: 19005,
  daily: [
    { key: '2026-12-20', label: 'Sunday', netSalesMinor: 200050, paidOrderCount: 10 },
    { key: '2026-12-21', label: 'Monday', netSalesMinor: -10000, paidOrderCount: 0 },
  ],
  hourly: [{ key: '20', label: '20:00', netSalesMinor: 190050, paidOrderCount: 10 }],
  fulfillment: [{ key: 'PICKUP', label: 'Pickup', netSalesMinor: 190050, paidOrderCount: 10 }],
  sources: [{ key: 'POS', label: 'POS', netSalesMinor: 190050, paidOrderCount: 10 }],
} as const satisfies SimpleReportResponse;
const products = {
  ...range,
  area: 'products',
  revenueMinor: 190050,
  unitsSold: 20,
  rows: [
    {
      productId: 'sku-01',
      name: 'Classic (Single)',
      category: 'Burger',
      unitsSold: 20,
      revenueMinor: 190050,
    },
  ],
} as const satisfies SimpleReportResponse;
const profit = {
  ...range,
  area: 'profit',
  netSalesMinor: 190050,
  cogsMinor: null,
  grossProfitMinor: null,
  salariesPaidMinor: 10000,
  wasteCostMinor: null,
  otherExpensesMinor: 5000,
  operatingProfitMinor: null,
  missingCostCount: 4,
  expenseBreakdown: [{ label: 'Cleaning', amountMinor: 5000 }],
} as const satisfies SimpleReportResponse;
const inventory = {
  ...range,
  area: 'inventory-consumption',
  consumedCostMinor: null,
  purchaseValueMinor: 120500,
  wasteCostMinor: null,
  missingCostCount: 1,
  rows: [
    {
      inventoryItemId: 'beef-id',
      name: 'Beef',
      unit: 'kg',
      usedMicros: 1250123,
      consumedCostMinor: null,
      purchasedMicros: 5000000,
      purchaseValueMinor: 120500,
      wasteMicros: 125000,
      wasteCostMinor: null,
      previousPriceMinor: 22000,
      latestPriceMinor: 24100,
    },
  ],
} as const satisfies SimpleReportResponse;
// Inspect PDFKit content streams and logical ActualText strings, without OS tools in CI.
function contentStreams(pdf: Buffer): string[] {
  const file = pdf.toString('latin1');
  return [...file.matchAll(/(?:^|\n)stream\r?\n/g)].map((match) => {
    const start = match.index! + match[0].length;
    const end = file.indexOf('\nendstream', start);
    const bytes = pdf.subarray(start, end);
    try {
      return inflateSync(bytes).toString('latin1');
    } catch {
      return bytes.toString('latin1');
    }
  });
}
function actualTexts(streams: string[]): string[] {
  return streams.flatMap((stream) =>
    [...stream.matchAll(/\/ActualText \(((?:\\[\s\S]|[^\\)])*)\)\s*\n>> BDC/g)].map((match) => {
      const raw = match[1]!.replace(/\\([\s\S])/g, (_m, c: string) =>
        c === 'n' ? '\n' : c === 'r' ? '\r' : c,
      );
      const bytes = Buffer.from(raw, 'latin1');
      return bytes[0] === 0xfe && bytes[1] === 0xff
        ? Buffer.from(bytes.subarray(2)).swap16().toString('utf16le')
        : bytes.toString('latin1');
    }),
  );
}
async function readReport(report: SimpleReportResponse) {
  const pdf = await renderSimpleReportPdf(report, options),
    streams = contentStreams(pdf);
  return { file: pdf.toString('latin1'), streams, texts: actualTexts(streams) };
}

describe('renderSimpleReportPdf', () => {
  it.each([
    [sales, 'Sales'],
    [products, 'Product Performance'],
    [profit, 'Profit & Costs'],
    [inventory, 'Inventory & Purchasing'],
  ] as const)('renders selected %s with A4 and original TUX vector', async (report, title) => {
    const { file, streams, texts } = await readReport(report);
    expect(file).toMatch(/^%PDF-1\.4/);
    expect(file).toContain('/MediaBox [0 0 595.28 841.89]');
    expect(streams.some((s) => s.includes('180 62.34 m') && s.includes('59 62.4 l'))).toBe(true);
    expect(texts).toContain(title);
    expect(texts).not.toContain('DESIGN PREVIEW');
    expect(texts).not.toContain('Fictional demo data');
    expect(texts).not.toContain('All 22 reports');
    expect(file).toMatch(/%%EOF\n$/);
  });
  it('renders exact cents, true paid orders and signed negative sales values', async () => {
    const { texts } = await readReport(sales);
    expect(texts).toContain('EGP 1,900.50');
    expect(texts).toContain('EGP 190.05');
    expect(texts).toContain('-100');
    expect(texts).toContain('10');
    expect(texts).toContain('12 total orders');
  });
  it('never fabricates zero costs or profits when data is missing', async () => {
    const { texts } = await readReport(profit);
    expect(texts).toContain('Not available');
    expect(texts.join(' ')).toContain('4 missing cost records');
    expect(texts).not.toContain('EGP 0');
    expect(texts.join(' ')).toContain('Cost coverage');
    expect((await readReport(inventory)).texts).toContain('1.250123 kg');
  });
  it('keeps short hourly and expense summaries on the approved single-page layout', async () => {
    const sale = await readReport(sales);
    expect(sale.file.match(/\/Type \/Page\b/g)).toHaveLength(1);
    expect(sale.texts.join(' ')).toContain('Hourly sales (EGP): 20:00: 1,900.50 (10 orders)');
    const costs = await readReport(profit);
    expect(costs.file.match(/\/Type \/Page\b/g)).toHaveLength(1);
    expect(costs.texts.join(' ')).toContain('Other expenses (EGP): Cleaning 50');
  });
  it('paginates all product rows and preserves escaped printable names', async () => {
    const rows = Array.from({ length: 80 }, (_, i) => ({
      productId: `id-${i}`,
      name: `Product ${String(i).padStart(3, '0')}`,
      category: null,
      unitsSold: 1,
      revenueMinor: 100,
    }));
    const result = await readReport({ ...products, unitsSold: 80, revenueMinor: 8000, rows });
    expect(result.file.match(/\/Type \/Page\b/g)!.length).toBeGreaterThan(1);
    for (const row of rows) expect(result.texts).toContain(row.name);
    expect((await readReport(products)).texts).toContain('Classic (Single)');
  }, 20000);
  it('embeds Arabic glyphs with correct visual runs and preserves original Unicode labels', async () => {
    const name = 'Classic برجر (دبل) 42';
    const rows = [{ ...products.rows[0], name, productId: 'arabic-id' }];
    const result = await renderSimpleReportPdf(
      { ...products, rows },
      { ...options, shopName: 'المعادي', categoryLabel: 'برجر' },
    );
    const streams = contentStreams(result),
      texts = actualTexts(streams);
    expect(texts).toContain(name);
    expect(texts).toContain('Category: برجر | Net merchandise performance');
    expect(texts.some((s) => s.includes('Unicode label'))).toBe(false);
    expect(result.toString('latin1')).toContain('NotoSansArabic');
    const runs = simplePdfTextRuns(name, true);
    expect(runs.map((r) => r.font)).toContain('Arabic');
    expect(runs.find((r) => r.text === 'دبل')?.level).toBe(1);
    expect(runs.find((r) => r.text === '42')?.level).toBe(2);
    expect(simplePdfTextRuns('١٢٣')).toMatchObject([{ text: '٣٢١', font: 'Arabic', level: 2 }]);
    expect(simplePdfTextRuns('برجر كلاسيك دبل')).toMatchObject([
      { text: 'برجر كلاسيك دبل', font: 'Arabic', level: 1 },
    ]);
  });
  it('explicitly registers unsupported glyphs rather than drawing a broken character', async () => {
    const result = await readReport({
      ...products,
      rows: [{ ...products.rows[0], name: 'Special 🍔' }],
    });
    expect(result.texts).toContain('Unicode label 001');
    expect(result.texts.join(' ')).toContain('U+1F354');
    expect(result.file.match(/\/Type \/Page\b/g)!.length).toBeGreaterThan(1);
  });
  it('renders an empty and genuine zero-sales chart without invalid PDF commands', async () => {
    const report = {
      ...sales,
      netSalesMinor: 0,
      paidOrderCount: 0,
      totalOrderCount: 0,
      averageOrderMinor: null,
      daily: [{ ...sales.daily[0], netSalesMinor: 0, paidOrderCount: 0 }],
      hourly: [],
      fulfillment: [],
      sources: [],
    };
    expect((await readReport(report)).streams.join(' ')).not.toContain('NaN');
  });
});
