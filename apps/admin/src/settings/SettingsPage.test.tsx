import type { AdminSettingsWorkspace } from '@tux/admin-contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  settingsLocationForSection,
  settingsSectionForLocation,
  SettingsWorkspaceView,
  type SettingsSection,
} from './SettingsPage';
import { ReceiptsPage } from './ReceiptsPage';
import { ShopsPage, shopOperationalStateDisabled } from './ShopsPage';
import { ReasonCodesPage } from './ReasonCodesPage';

const workspace: AdminSettingsWorkspace = {
  shop: {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'TUX Maadi',
    lifecycleState: 'ACTIVE',
    active: true,
    address: 'Road 9, Maadi',
    contactPhone: '+201000000000',
    latitude: 29.9602,
    longitude: 31.2569,
    timezone: 'Africa/Cairo',
    temporaryClosed: false,
    onlineOrdersPaused: false,
  },
  settingsVersion: 7,
  businessDefaults: [
    { key: 'checkout.minimumOrderMinor', value: 3000, version: 1 },
    { key: 'checkout.serviceChargeBps', value: 500, version: 1 },
    { key: 'checkout.taxBps', value: 1400, version: 1 },
    { key: 'checkout.requireCustomerPhone', value: false, version: 1 },
    { key: 'checkout.allowScheduledOrders', value: false, version: 1 },
    { key: 'checkout.allowDiscountStacking', value: true, version: 1 },
    { key: 'receipt.footer', value: 'Thank you', version: 2 },
    { key: 'receipt.orderPrefix', value: 'TUX-', version: 1 },
    { key: 'receipt.sequenceStart', value: 1, version: 1 },
    { key: 'receipt.sequenceResetPolicy', value: 'BUSINESS_DAY', version: 1 },
  ],
  shopOverrides: [{ key: 'receipt.orderPrefix', value: 'MD-', version: 4 }],
  orderTypes: [
    {
      id: 'ot-1',
      name: 'Take Away',
      behavior: 'TAKE_AWAY',
      active: true,
      sortOrder: 10,
      editVersion: 3,
    },
    {
      id: 'ot-2',
      name: 'Delivery',
      behavior: 'DELIVERY',
      active: true,
      sortOrder: 20,
      editVersion: 4,
    },
  ],
  paymentMethods: [
    {
      id: 'pm-1',
      displayName: 'Cash',
      logicType: 'CASH',
      requiresReconciliation: true,
      active: true,
      sortOrder: 10,
      channel: 'BOTH',
      requiresReference: false,
      manualConfirmationRequired: false,
      refundAllowed: true,
      integrationReference: null,
      editVersion: 5,
    },
    {
      id: 'pm-2',
      displayName: 'POS Card',
      logicType: 'CARD',
      requiresReconciliation: true,
      active: true,
      sortOrder: 20,
      channel: 'POS',
      requiresReference: true,
      manualConfirmationRequired: true,
      refundAllowed: true,
      integrationReference: 'terminal-1',
      editVersion: 6,
    },
  ],
  deliveryZones: [{ id: 'dz-1', name: 'Maadi', feeMinor: 3000, active: true, sortOrder: 10 }],
  reasonCodes: [
    {
      id: 'reason-1',
      scope: 'SHOP',
      key: 'CUSTOMER_CHANGED_MIND',
      family: 'CANCELLATION',
      label: 'Customer changed mind',
      active: true,
      version: 4,
    },
  ],
  weeklyHours: [
    {
      id: 'hours-1',
      serviceKind: 'OPEN',
      dayOfWeek: 1,
      timezone: 'Africa/Cairo',
      opensLocal: '10:00',
      closesLocal: '23:00',
      active: true,
    },
  ],
  specialHours: [],
};

const noop = vi.fn();

function renderSection(section: SettingsSection, canManageShopLifecycle = true): string {
  return renderToStaticMarkup(
    <SettingsWorkspaceView
      workspace={workspace}
      section={section}
      canManageShopLifecycle={canManageShopLifecycle}
      onSectionChange={noop}
      onPublish={noop}
      publishing={false}
      onDeleteOrArchiveShop={noop}
      deletingOrArchivingShop={false}
      onUpdateOperationalState={noop}
      operationalStateUpdating={false}
      onUpdateShopIdentity={noop}
      onUpsertWeeklyHours={noop}
      onUpsertSpecialHours={noop}
      shopManagementUpdating={false}
      onUpdateSettingOverride={noop}
      settingOverrideUpdating={false}
      onUpsertReasonCode={noop}
      reasonCodeUpdating={false}
      onCreateOrderType={noop}
      onUpdateOrderType={noop}
      orderTypeUpdating={false}
      onCreatePaymentMethod={noop}
      onUpdatePaymentMethod={noop}
      paymentMethodUpdating={false}
    />,
  );
}

describe('Settings workspace', () => {
  it('maps settings deep links to the matching section and canonical path', () => {
    expect(settingsSectionForLocation('/settings')).toBe('overview');
    expect(settingsSectionForLocation('/settings/checkout')).toBe('checkout');
    expect(settingsSectionForLocation('/settings/reason-codes')).toBe('reason-codes');
    expect(settingsSectionForLocation('/settings/unknown')).toBe('overview');
    expect(settingsLocationForSection('overview')).toBe('/settings');
    expect(settingsLocationForSection('receipts')).toBe('/settings/receipts');
  });

  it('surfaces every Task 5 settings area from one concrete shop workspace', () => {
    const html = renderSection('overview');

    expect(html).toContain('TUX Maadi');
    expect(html).toContain('data-settings-version="7"');
    expect(html).toContain('Shop settings and operational controls');
    expect(html).not.toContain('Live settings version 7');
    for (const label of [
      'Shop',
      'Order types',
      'Payments',
      'Checkout',
      'Receipts',
      'Reason codes',
    ]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('Publish settings');
    expect(html).toContain('Saving a setting updates its draft');
    expect(html).toContain('Emergency shop controls take effect immediately');
  });

  it('hides unused-shop deletion for users without shops.manage', () => {
    const html = renderSection('shop', false);
    expect(html).not.toContain('Delete unused shop');
  });

  it('shows editable receipt settings with business-facing source labels', () => {
    const html = renderToStaticMarkup(
      <ReceiptsPage workspace={workspace} onUpdate={noop} updating={false} />,
    );
    expect(html).toContain('MD-');
    expect(html).toContain('Shop setting');
    expect(html).toContain('Thank you');
    expect(html).toContain('Business setting');
    expect(html).toContain('Sequence start');
    expect(html).toContain('Save Order prefix');
    expect(html).toContain('Save Receipt footer');
    expect(html).toContain('Current configured:');
    expect(html).toContain('Draft only · Publish separately');
  });

  it('shows configured reasons using staff-facing labels', () => {
    const html = renderToStaticMarkup(
      <ReasonCodesPage workspace={workspace} onUpsert={noop} updating={false} />,
    );
    expect(html).toContain('Customer changed mind');
    expect(html).toContain('Order cancellation');
    expect(html).not.toContain('v4');
  });

  it('disables operational intake toggles while a shop is suspended', () => {
    const suspended = {
      ...workspace,
      shop: {
        ...workspace.shop,
        lifecycleState: 'SUSPENDED' as const,
        active: false,
        temporaryClosed: true,
        onlineOrdersPaused: true,
      },
    };
    expect(shopOperationalStateDisabled(suspended.shop, false, true)).toBe(true);
    expect(shopOperationalStateDisabled(workspace.shop, false, true)).toBe(false);
    expect(shopOperationalStateDisabled(workspace.shop, true, true)).toBe(true);
    expect(shopOperationalStateDisabled(workspace.shop, false, false)).toBe(true);
  });

  it('renders real shop, fulfillment, payment and editable checkout configuration', () => {
    const shop = renderSection('shop');
    expect(shop).toContain('+201000000000');
    expect(shop).toContain('Road 9, Maadi');
    expect(shop).toContain('Hours &amp; scheduling');
    expect(shop).toContain('Immediate controls');
    expect(shop).toContain('Danger zone');
    expect(shop).not.toContain('Temporarily close shop');
    expect(shop).not.toContain('Delete unused shop');
    const lifecycleShop = renderToStaticMarkup(
      <ShopsPage
        workspace={{
          ...workspace,
          shop: { ...workspace.shop, lifecycleRevision: 4 },
        }}
        onUpdateOperationalState={noop}
        canManageLifecycle
        onUpdateLifecycle={noop}
        onDeleteOrArchive={noop}
        busy={false}
      />,
    );
    expect(lifecycleShop).toContain('Danger zone');
    expect(lifecycleShop).not.toContain('Archive shop');
    expect(lifecycleShop).not.toContain('Delete unused shop');

    const orderTypes = renderSection('order-types');
    expect(orderTypes).toContain('Take Away');
    expect(orderTypes).not.toContain('TAKE_AWAY');
    expect(orderTypes).toContain('Delivery');
    expect(orderTypes).not.toContain('sort 20');
    expect(orderTypes).toContain('Edit Take Away');
    expect(orderTypes).toContain('Add order type');

    const payments = renderSection('payments');
    expect(payments).toContain('Cash');
    expect(payments).toContain('In-store &amp; Online');
    expect(payments).toContain('POS Card');
    expect(payments).toContain('Reference required');
    expect(payments).toContain('Manual confirmation');
    expect(payments).toContain('Edit Cash');

    const checkout = renderSection('checkout');
    expect(checkout).not.toContain('30.00 EGP');
    expect(checkout).not.toContain('Allow delivery fee override');
    expect(checkout).toContain('Minimum order (EGP)');
    expect(checkout).toContain('Service charge (%)');
    expect(checkout).toContain('Tax / VAT (%)');
    expect(checkout).toContain('14.00');
    expect(checkout).toContain('Save Tax / VAT (%)');
    expect(checkout).toContain('Allow discount stacking');
    expect(checkout).toContain('Save Allow discount stacking');
  });
});
