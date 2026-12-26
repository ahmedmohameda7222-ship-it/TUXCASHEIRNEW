import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
describe('approved Customers-only workspace', () => {
  it('retires old CRM settings and UI owners, not historical order contracts', () => {
    const page = readFileSync(resolve('apps/admin/src/customers/CustomersPage.tsx'), 'utf8');
    expect(page).toContain('view=directory');
    expect(page).toContain('view=profile');
    expect(page).not.toContain('loyalty-program');
    expect(page).not.toContain('PromotionsPage');
    expect(existsSync(resolve('apps/admin/src/customers/LoyaltyPanel.tsx'))).toBe(false);
    expect(existsSync(resolve('apps/admin/src/promotions/PromotionEditor.tsx'))).toBe(false);
  });
});
