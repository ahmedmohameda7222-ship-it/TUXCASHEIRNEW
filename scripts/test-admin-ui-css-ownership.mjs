// Canonical CSS ownership regression: run with node scripts/test-admin-ui-css-ownership.mjs.
// A lazy-loaded feature stylesheet must never be the only owner of cross-route components.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve('apps/admin/src');
const read = (file) => readFileSync(resolve(root, file), 'utf8');
const shared = read('components/ui/primitives.css');
const main = read('main.tsx');

assert.match(
  main,
  /import ['"]\.\/components\/ui\/primitives\.css['"]/,
  'Shared CSS must load at Admin boot',
);
for (const selector of [
  'admin-secondary-button',
  'admin-field',
  'admin-field__help',
  'admin-record-row',
  'admin-record-list',
  'admin-form-section',
  'admin-card-grid',
  'admin-card',
  'admin-form-grid',
]) {
  assert.ok(shared.includes('.' + selector), selector + ' must be styled by shared UI');
}
for (const [owner, regex] of [
  ['catalog/catalog.css', /\.admin-(?:secondary-button|primary-button|field(?:__help)?)\b/],
  [
    'dashboard/homeDashboard.css',
    /(?:^|\n)\s*\.admin-(?:record-row|record-list|field|secondary-button)\b\s*\{/,
  ],
  ['inventory/inventory.css', /\.admin-record-list\b/],
]) {
  assert.doesNotMatch(read(owner), regex, owner + ' must not duplicate shared CSS ownership');
}
for (const [foreign, forbidden] of [
  ['dashboard/RestaurantControl.tsx', /admin-(?:catalog-editor__|inventory-|settings-)/],
  ['staff/StaffPage.tsx', /admin-inventory-(?:list|row|page-actions)\b/],
  ['purchasing/PurchaseContacts.tsx', /admin-(?:catalog-editor__|inventory-)/],
  ['purchasing/DirectPurchaseForm.tsx', /admin-(?:catalog-editor__|inventory-)/],
]) {
  assert.doesNotMatch(
    read(foreign),
    forbidden,
    foreign + ' depends on an unrelated lazy stylesheet',
  );
}
for (const route of ['FinancePage', 'ExpensesPage', 'FinanceReconciliationPage']) {
  assert.match(
    read('finance/' + route + '.tsx'),
    /import ['"]\.\/finance\.css['"]/,
    route + ' must load its finance style boundary when deep-linked',
  );
}

assert.equal(
  existsSync(resolve(root, 'settings/SettingsPage.tsx')),
  false,
  'Retired Settings page must not return',
);
assert.equal(
  existsSync(resolve(root, 'settings/settings.css')),
  false,
  'Retired Settings stylesheet must not remain',
);
assert.doesNotMatch(
  read('app/routes.tsx'),
  /label:\s*['"]Settings['"]/,
  'Settings must not be a primary destination',
);
assert.match(
  read('app/routes.tsx'),
  /import\(['"]\.\.\/dashboard\/HomeDashboard['"]\)/,
  'Home direct route must own Restaurant controls',
);
assert.match(
  read('dashboard/HomeDashboard.tsx'),
  /import ['"]\.\/homeDashboard\.css['"]/,
  'Home must load its own Restaurant styles',
);
assert.match(
  read('dashboard/homeDashboard.css'),
  /\.tux-restaurant-section\s*\{/,
  'Restaurant styles must be owned by Home',
);
console.log('Admin CSS ownership and direct-route import guard passed.');
