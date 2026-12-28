import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
const directory = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(join(directory, file), 'utf8');
describe('delivery zone presentation', () => {
  it('uses the single shared responsive inspector and removes retired UI owners', () => {
    const page = read('DeliveryPage.tsx');
    expect(page).toContain('<ResponsiveMasterDetail');
    expect(page).not.toContain('role="tablist"');
    for (const file of ['RidersPage.tsx', 'DeliveryOrderPanel.tsx'])
      expect(existsSync(join(directory, file))).toBe(false);
  });
  it('exposes name, fee, availability, geographic coverage and guarded deletion', () => {
    const editor = read('ZoneEditor.tsx');
    for (const text of [
      'Zone name',
      'Delivery fee (EGP)',
      'Available for delivery',
      'Delete zone',
      'Save zone',
    ])
      expect(editor).toContain(text);
    for (const text of ['Minimum order', 'Fallback shop', 'Coverage type', 'Priority'])
      expect(editor).not.toContain(text);
    expect(read('DeliveryPage.tsx')).toContain('<ConfirmationDialog');
  });
});
