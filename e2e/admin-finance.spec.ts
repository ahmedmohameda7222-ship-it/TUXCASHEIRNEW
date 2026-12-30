import { captureAdminSequence } from './adminViewportSequence';
import { capturePremiumScreenshot, premiumVisualViewports } from './premiumVisualEvidence';
import { expect, test, type Page } from '@playwright/test';
import { contrast, resolvedColor } from './worker-system-color-assertions';
import type { DailyCloseLateAdjustmentState } from '@tux/admin-contracts';

const fixtureDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());
const shopId = '11111111-1111-4111-8111-111111111111';
const businessDayId = '22222222-2222-4222-8222-222222222222';
const cashAccountId = '33333333-3333-4333-8333-333333333333';
const cashierWorkerId = '77777777-7777-4777-8777-777777777777';
const bankAccountId = '44444444-4444-4444-8444-444444444444';
const csrfToken = 'f'.repeat(64);
const session = {
  principal: {
    employeeId: '55555555-5555-4555-8555-555555555555',
    businessId: '66666666-6666-4666-8666-666666666666',
    role: 'OWNER',
    permissions: [
      'finance.view',
      'finance.adjust',
      'finance.reconcile',
      'finance.manage_accounts',
      'reports.view',
      'settings.manage',
    ],
    shopIds: [shopId],
    shopSummaries: [{ id: shopId, name: 'TUX Maadi', active: true, temporaryClosed: false }],
  },
  csrfToken,
};

const workspace = {
  setupState: 'READY',
  accounts: [
    {
      id: cashAccountId,
      name: 'Till cash',
      accountType: 'CASH',
      shopId,
      active: true,
      openingBalanceMinor: 0,
      balanceMinor: 72000,
      version: 1,
    },
    {
      id: bankAccountId,
      name: 'InstaPay',
      accountType: 'BANK',
      shopId,
      active: true,
      openingBalanceMinor: 0,
      balanceMinor: 300000,
      version: 1,
    },
  ],
  paymentMethods: [
    {
      id: cashAccountId,
      displayName: 'Cash',
      financeAccountId: cashAccountId,
      mappingVersion: 1,
      logicType: 'CASH',
    },
    {
      id: bankAccountId,
      displayName: 'InstaPay',
      financeAccountId: bankAccountId,
      mappingVersion: 1,
      logicType: 'DIGITAL',
    },
  ],
  moneyPosition: {
    totalTrackedMoneyMinor: 372000,
    cashMinor: 72000,
    bankMinor: 300000,
    walletMinor: 0,
    pendingSettlementMinor: 0,
  },
  profitSummary: {
    netSalesMinor: 500000,
    cogsMinor: 110000,
    expensesMinor: 24000,
    estimatedOperatingProfitMinor: 366000,
  },
  unmappedPaymentMethodCount: 0,
};

async function mockFinance(
  page: Page,
  dayStatus: 'OPEN' | 'CLOSED' = 'OPEN',
  options: {
    pendingSnapshot?: boolean;
    pendingWithdrawal?: boolean;
    pendingCashier?: boolean;
    physicalCount?: boolean;
    pendingMoney?: boolean;
    retryTransfer?: boolean;
    cashVarianceMinor?: number;
    digitalVarianceMinor?: number;
    lateAdjustmentState?: DailyCloseLateAdjustmentState;
    canReviewOrders?: boolean;
    largeBalance?: boolean;
    unresolvedFinanceEffects?: {
      paymentCount: number;
      paymentMinor: number | null;
      refundCount: number;
      refundMinor: number | null;
    };
  } = {},
) {
  const postedCommands: Array<Record<string, unknown>> = [];
  const owners = [
    { employeeId: session.principal.employeeId, displayName: 'Ahmed' },
    { employeeId: cashierWorkerId, displayName: 'Karim' },
    { employeeId: '88888888-8888-4888-8888-888888888888', displayName: 'Omar' },
    { employeeId: '99999999-9999-4999-8999-999999999999', displayName: 'Hazem' },
    { employeeId: 'aaaaaaa1-aaaa-4aaa-8aaa-aaaaaaaaaaaa', displayName: 'Ahmed M.' },
  ];
  await page.route('**/api/admin/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        options.canReviewOrders
          ? {
              ...session,
              principal: {
                ...session.principal,
                permissions: [...session.principal.permissions, 'orders.view'],
              },
            }
          : session,
      ),
    });
  });
  await page.route('**/api/admin/reauth', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    });
  });
  await page.route('**/api/admin/finance**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const view = url.searchParams.get('view');
    if (request.method() === 'POST') {
      expect(request.headers()['x-tux-admin-csrf']).toBe(csrfToken);
      const command = request.postDataJSON() as Record<string, unknown>;
      postedCommands.push(command);
      if (
        options.retryTransfer &&
        command.type === 'finance.transfer' &&
        postedCommands.length === 1
      ) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        await route.fulfill({
          status: 429,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'rate_limited' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          (options.pendingSnapshot && command.type === 'finance.snapshot.adjust') ||
            (options.pendingWithdrawal && command.type === 'finance.owner-withdrawal') ||
            (options.pendingCashier && command.type === 'finance.cashier.reconcile')
            ? {
                ok: true,
                state: 'PENDING_APPROVAL',
                approvalRequestId: 'f0000000-0000-4000-8000-000000000004',
              }
            : { ok: true, replayed: false, commandId: command.commandId },
        ),
      });
      return;
    }
    expect(url.searchParams.get('shopId')).toBe(shopId);
    let data: unknown = {
      ...workspace,
      ...(options.largeBalance
        ? { moneyPosition: { ...workspace.moneyPosition, availableMinor: 9007199254740991 } }
        : {}),
      ...(options.unresolvedFinanceEffects !== undefined
        ? { unresolvedFinanceEffects: options.unresolvedFinanceEffects }
        : {}),
      ...(options.pendingMoney
        ? {
            moneyPosition: {
              ...workspace.moneyPosition,
              totalTrackedMoneyMinor: 445000,
              pendingSettlementMinor: 73000,
            },
          }
        : {}),
      profitSummary: { ...workspace.profitSummary, businessDayId, businessDayStatus: dayStatus },
    };
    if (view === 'days') {
      data = {
        days: [
          {
            id: businessDayId,
            shop_id: shopId,
            status: dayStatus,
            started_at: fixtureDate + 'T06:00:00.000Z',
            ended_at: dayStatus === 'CLOSED' ? fixtureDate + 'T16:00:00.000Z' : null,
          },
        ],
      };
    } else if (view === 'day') {
      expect(url.searchParams.get('businessDayId')).toBe(businessDayId);
      data = {
        ok: true,
        shopId,
        businessDayId,
        businessDayStatus: dayStatus,
        startedAt: fixtureDate + 'T06:00:00.000Z',
        endedAt: dayStatus === 'CLOSED' ? fixtureDate + 'T16:00:00.000Z' : null,
        orderCount: 3,
        netSalesMinor: 120000,
        postedRefundsMinor: 1000,
        cashSalesNetMinor: 73000,
        totalExpensesMinor: 14000,
        cogsMinor: 36000,
        estimatedOperatingProfitMinor: 70000,
        missingInventoryCostCount: 0,
        unattributedPaymentCount: 0,
        missingCashierReconciliationCount: 0,
        paymentBreakdown: { Cash: 74000, Card: 47000 },
        cashierReconciliations: [],
        operationsReconciliation: options.physicalCount
          ? {
              countedAt: fixtureDate + 'T16:00:00Z',
              lines: [
                {
                  paymentMethodId: cashAccountId,
                  label: 'Cash',
                  logicType: 'CASH',
                  expectedMinor: 73000,
                  actualMinor: 72500,
                  varianceMinor: -500,
                  reason: 'Cash short',
                },
                {
                  paymentMethodId: bankAccountId,
                  label: 'Card',
                  logicType: 'CARD',
                  expectedMinor: 47000,
                  actualMinor: 47500,
                  varianceMinor: 500,
                  reason: 'Card over',
                },
              ],
            }
          : null,
        financialFinalized: false,
      };
    } else if (view === 'day-history') {
      data = options.pendingSnapshot
        ? {
            snapshots: [
              {
                id: 'e0000000-0000-4000-8000-000000000001',
                business_day_id: businessDayId,
                finalized_at: fixtureDate + 'T16:00:00Z',
                snapshot: {
                  startedAt: fixtureDate + 'T06:00:00Z',
                  netSalesMinor: 120000,
                  estimatedOperatingProfitMinor: 70000,
                },
              },
            ],
            adjustments: [],
          }
        : { snapshots: [], adjustments: [] };
    } else if (view === 'cashiers') {
      data = options.pendingCashier
        ? {
            workers: [{ id: cashierWorkerId, display_name: 'Cashier #1' }],
            cashiers: [
              {
                cashierWorkerId,
                displayName: 'Cashier #1',
                expectedMinor: 2000,
                cashSalesExpectationMinor: 2000,
                recordedCashMovementMinor: 0,
                openingFloatRecorded: true,
              },
            ],
            reconciliations: [],
          }
        : { workers: [], cashiers: [], reconciliations: [] };
    } else if (view === 'owner-summary') {
      data = { summaries: [] };
    } else if (view === 'daily-close') {
      const cashDelta = dayStatus === 'CLOSED' ? (options.cashVarianceMinor ?? -500) : 0;
      const digitalDelta = dayStatus === 'CLOSED' ? (options.digitalVarianceMinor ?? 0) : 0;
      const variance = {
        count: dayStatus === 'CLOSED' ? 1 : 0,
        shortfallMinor: Math.max(-cashDelta, 0) + Math.max(-digitalDelta, 0),
        surplusMinor: Math.max(cashDelta, 0) + Math.max(digitalDelta, 0),
        signedMinor: cashDelta + digitalDelta,
      };
      const cashVariance = {
        count: variance.count,
        shortfallMinor: Math.max(-cashDelta, 0),
        surplusMinor: Math.max(cashDelta, 0),
        signedMinor: cashDelta,
      };
      data = {
        ok: true,
        days: [
          {
            businessDayId,
            businessDayStatus: dayStatus,
            startedAt: fixtureDate + 'T06:00:00Z',
            endedAt: dayStatus === 'CLOSED' ? fixtureDate + 'T16:00:00Z' : null,
            localDate: fixtureDate,
            orderCount: 3,
            paidOrderCount: 3,
            grossPaymentsMinor: 121000,
            postedRefundsMinor: 1000,
            netSalesMinor: 120000,
            paymentMethods: [
              {
                id: cashAccountId,
                label: 'Cash',
                logicType: 'CASH',
                orderCount: 2,
                allocatedMinor: 74000,
                refundMinor: 1000,
                netMinor: 73000,
              },
              {
                id: bankAccountId,
                label: 'InstaPay',
                logicType: 'DIGITAL',
                orderCount: 2,
                allocatedMinor: 47000,
                refundMinor: 0,
                netMinor: 47000,
              },
            ],
            cashExpectedMinor: dayStatus === 'CLOSED' ? 73000 : null,
            cashActualMinor: dayStatus === 'CLOSED' ? 73000 + cashDelta : null,
            cashVarianceMinor: dayStatus === 'CLOSED' ? cashDelta : null,
            reconciliation:
              dayStatus === 'CLOSED'
                ? {
                    countedAt: fixtureDate + 'T16:00:00Z',
                    lines: [
                      {
                        paymentMethodId: cashAccountId,
                        label: 'Cash',
                        logicType: 'CASH',
                        expectedMinor: 73000,
                        actualMinor: 73000 + cashDelta,
                        varianceMinor: cashDelta,
                        reason: cashDelta ? 'Physical count difference' : null,
                      },
                      {
                        paymentMethodId: bankAccountId,
                        label: 'InstaPay',
                        logicType: 'DIGITAL',
                        expectedMinor: 47000,
                        actualMinor: 47000 + digitalDelta,
                        varianceMinor: digitalDelta,
                        reason: digitalDelta ? 'Transfer count difference' : null,
                      },
                    ],
                  }
                : null,
            financialFinalized: false,
            ...(dayStatus === 'CLOSED'
              ? {
                  lateOfflineAdjustments: options.lateAdjustmentState ?? {
                    status: 'available',
                    totalMinor: 0,
                    adjustments: [],
                  },
                }
              : {}),
          },
        ],
        variance: { lifetime: variance, selectedRange: variance, today: variance, week: variance },
        cashVariance: {
          lifetime: cashVariance,
          selectedRange: cashVariance,
          today: cashVariance,
          week: cashVariance,
        },
      };
    } else if (view === 'daily-close-orders') {
      expect(url.searchParams.get('businessDayId')).toBe(businessDayId);
      const method = url.searchParams.get('paymentMethodId');
      const items = [
        {
          orderNo: 42,
          id: 'e0000000-0000-4000-8000-000000000001',
          cash: 34000,
          digital: 20000,
          refund: 1000,
        },
        {
          orderNo: 43,
          id: 'e0000000-0000-4000-8000-000000000002',
          cash: 40000,
          digital: 0,
          refund: 0,
        },
        {
          orderNo: 44,
          id: 'e0000000-0000-4000-8000-000000000003',
          cash: 0,
          digital: 27000,
          refund: 0,
        },
      ];
      const orders = items
        .map((o) => {
          const allocatedMinor =
            method === cashAccountId
              ? o.cash
              : method === bankAccountId
                ? o.digital
                : o.cash + o.digital;
          const refundMinor = method === bankAccountId ? 0 : o.refund;
          return {
            orderId: o.id,
            orderNo: o.orderNo,
            status: 'COMPLETED',
            createdAt: fixtureDate + 'T11:00:00Z',
            allocatedMinor,
            refundMinor,
            netMinor: allocatedMinor - refundMinor,
          };
        })
        .filter((o) => o.allocatedMinor > 0);
      data = { ok: true, orders, totalCount: orders.length };
    } else if (view === 'account-history') {
      data = {
        accountId: url.searchParams.get('accountId'),
        movements: [
          {
            id: 'movement',
            label: 'Sale',
            amountMinor: 40000,
            occurredAt: fixtureDate + 'T11:00:00Z',
          },
        ],
      };
    } else if (view === 'distributions') {
      data = {
        owners,
        distributions: postedCommands
          .filter((c) => c.type === 'finance.distribution.record')
          .map((c, i) => {
            const allocations = (
              c.allocations as Array<{ employeeId: string; amountMinor: number }>
            ).map((a) => ({
              ...a,
              displayName:
                owners.find((o) => o.employeeId === a.employeeId)?.displayName ?? 'Owner',
            }));
            return {
              batchId: 'distribution-' + i,
              accountId: c.accountId,
              accountName: workspace.accounts.find((a) => a.id === c.accountId)?.name,
              date: fixtureDate,
              totalMinor: allocations.reduce((sum, a) => sum + a.amountMinor, 0),
              allocations,
            };
          }),
      };
    } else if (view === 'expenses') {
      data = {
        paidMinor: 220000,
        trackedPaidMinor: 220000,
        manualMinor: 0,
        salaryMinor: 150000,
        purchaseMinor: 70000,
        truncated: false,
        expenses: [
          {
            id: 'salary',
            description: 'Employee salary',
            source: 'EMPLOYEE_SALARY',
            amount_minor: 150000,
            created_at: fixtureDate + 'T06:00:00Z',
            payment_date: fixtureDate,
            finance_account_id: cashAccountId,
            paid_from: 'CASH',
          },
          {
            id: 'purchase',
            description: 'Beef',
            source: 'PURCHASE_PAYMENT',
            amount_minor: 70000,
            created_at: fixtureDate + 'T06:00:00Z',
            payment_date: fixtureDate,
            finance_account_id: cashAccountId,
            paid_from: 'CASH',
          },
        ],
      };
    } else if (view === 'categories') {
      data = { categories: [] };
    } else if (view === 'recurring') {
      data = { rules: [], due: [] };
    } else if (view === 'settlements') {
      data = { settlements: [] };
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(data),
    });
  });
  return postedCommands;
}

test('overview shows actual account balance, docked history, and transfer uses authenticated command', async ({
  page,
}) => {
  const posts = await mockFinance(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/finance');
  await expect(page.getByText('Available money')).toBeVisible();
  await expect(page.getByText('EGP 3,720.00')).toBeVisible();
  await page.getByRole('button', { name: /Till cash/ }).click();
  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await expect(page.getByText('Sale', { exact: true })).toBeVisible();
  await capturePremiumScreenshot(page, 'finance-account-detail');
  await page.getByRole('button', { name: 'Move money' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('From account').selectOption(cashAccountId);
  await dialog.getByLabel('To account').selectOption(bankAccountId);
  await dialog.getByLabel('Amount (EGP)').fill('12.50');
  await dialog.getByLabel('Note').fill('Bank transfer');
  await dialog.getByRole('button', { name: 'Record movement' }).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({
    type: 'finance.transfer',
    amountMinor: 1250,
    fromAccountId: cashAccountId,
    toAccountId: bankAccountId,
  });
});
test('owner distribution allocates manually, no repeated PIN, and posts exact total allocations', async ({
  page,
}) => {
  const posts = await mockFinance(page);
  await page.setViewportSize({ width: 430, height: 932 });
  await page.goto('/finance');
  await page.getByRole('button', { name: 'Profit distribution', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Source account').selectOption(cashAccountId);
  await dialog.getByLabel('Ahmed', { exact: true }).fill('10');
  await dialog.getByLabel('Karim').fill('12.50');
  await expect(dialog.getByText('EGP 22.50')).toBeVisible();
  await expect(dialog.locator('input[type=password]')).toHaveCount(0);
  await expect(dialog.getByLabel('Omar')).toHaveValue('');
  await capturePremiumScreenshot(page, 'finance-distribution-form');
  await dialog.getByRole('button', { name: 'Record distribution' }).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({
    type: 'finance.distribution.record',
    accountId: cashAccountId,
    allocations: [
      { employeeId: session.principal.employeeId, amountMinor: 1000 },
      { employeeId: cashierWorkerId, amountMinor: 1250 },
    ],
  });
  await expect(dialog).toBeHidden();
  await expect(page.getByText('EGP 22.50')).toBeVisible();
  await expect(page.getByRole('article').getByText('Karim', { exact: true })).toBeVisible();
  await page.getByText('Profit distributions', { exact: true }).scrollIntoViewIfNeeded();
  await capturePremiumScreenshot(page, 'finance-distribution-history');
});
test('payment method creation uses one atomic command', async ({ page }) => {
  const posts = await mockFinance(page);
  await page.goto('/finance');
  await page.getByRole('button', { name: 'Add payment method' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('Vodafone Cash');
  await dialog.getByLabel('Account type').selectOption('WALLET');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({
    type: 'finance.payment-method.create',
    displayName: 'Vodafone Cash',
    accountType: 'WALLET',
    logicType: 'DIGITAL',
    financeAccountId: null,
  });
});
test('Daily Close uses exact split-payment method counts, opens linked orders, never closes day', async ({
  page,
}) => {
  const posts = await mockFinance(page, 'CLOSED');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/finance/reconciliation');
  await expect(
    page.getByRole('navigation', { name: 'Finance sections' }).getByRole('link'),
  ).toHaveCount(3);
  await expect(page.getByText('EGP 1,200.00')).toBeVisible();
  await page.getByRole('button', { name: /InstaPay 2 orders/ }).click();
  await expect(page.getByRole('link', { name: /Order #42/ })).toHaveAttribute(
    'href',
    '/orders/e0000000-0000-4000-8000-000000000001',
  );
  await expect(page.getByRole('navigation', { name: 'Finance sections' })).toBeHidden();
  await expect(page.locator('.admin-mobile-tabs')).toBeHidden();
  await expect(page.getByText('Counted cash')).toBeVisible();
  await expect(page.getByText('EGP 725.00').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close Business Day' })).toHaveCount(0);
  expect(posts).toHaveLength(0);
});
for (const theme of ['light', 'dark'] as const) {
  test(`Daily Close signed variance colors and labels ${theme}`, async ({ page }) => {
    const viewport = theme === 'light' ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await mockFinance(page, 'CLOSED', { cashVarianceMinor: 500, digitalVarianceMinor: -500 });
    await page.goto('/finance/reconciliation');
    const grid = page.getByLabel('All payment method variances');
    const negative = grid.locator('[data-variance="negative"]');
    const positive = grid.locator('[data-variance="positive"]');
    await expect(negative).toHaveText('EGP -5.00');
    await expect(positive).toHaveText('EGP +5.00');
    await expect(grid.locator('[data-variance="neutral"]')).toHaveCount(1);
    await expect(
      page.getByRole('button', { name: /Lifetime variance/ }).locator('[data-variance="neutral"]'),
    ).toHaveCount(1);
    await expect(negative).toHaveCSS(
      'color',
      theme === 'light' ? 'rgb(180, 35, 24)' : 'rgb(240, 107, 97)',
    );
    await expect(positive).toHaveCSS(
      'color',
      theme === 'light' ? 'rgb(29, 104, 69)' : 'rgb(131, 208, 166)',
    );
    await expect(grid.locator('[data-variance="neutral"]').first()).toHaveCSS(
      'color',
      theme === 'light' ? 'rgb(23, 34, 42)' : 'rgb(244, 247, 245)',
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const surface = await resolvedColor(page, 'var(--tux-surface-panel)');
    for (const locator of [negative, positive, grid.locator('[data-variance="neutral"]').first()]) {
      const color = await locator.evaluate((node) => getComputedStyle(node).color);
      expect(contrast(color, surface)).toBeGreaterThanOrEqual(4.5);
    }
    await capturePremiumScreenshot(page, `finance-variance-${theme}`);
    await page.screenshot({ path: `test-results/finance-variance-${theme}.png`, fullPage: true });
    await page.getByRole('button', { name: /InstaPay 2 orders/ }).click();
    if (theme === 'light') {
      const back = page.getByRole('link', { name: 'Back to daily close' });
      await expect(back).toBeInViewport();
    } else {
      const metricColumns = await grid.evaluate(
        (node) => getComputedStyle(node).gridTemplateColumns.split(' ').length,
      );
      expect(metricColumns).toBeGreaterThanOrEqual(2);
      expect(metricColumns).toBeLessThanOrEqual(3);
    }
    const facts = page.locator('.tux-finance-cash-detail');
    await expect(facts.locator('[data-variance="positive"]').first()).toHaveText('EGP +5.00');
    await expect(facts.locator('[data-variance="negative"]')).toHaveText('EGP -5.00');
    await expect(page.locator('.admin-detail-panel__content')).toHaveCSS('animation-name', 'none');
    await capturePremiumScreenshot(page, `finance-variance-detail-${theme}`);
    await page.screenshot({
      path: `test-results/finance-variance-detail-${theme}.png`,
      fullPage: true,
    });
  });
}
test('Daily Close remains signed and distinguishable in forced colors', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await mockFinance(page, 'CLOSED', { cashVarianceMinor: 500, digitalVarianceMinor: -500 });
  await page.goto('/finance/reconciliation');
  const grid = page.getByLabel('All payment method variances');
  await expect(grid.locator('[data-variance="negative"]')).toHaveText('EGP -5.00');
  await expect(grid.locator('[data-variance="positive"]')).toHaveText('EGP +5.00');
  await expect(grid.locator('[data-variance="neutral"]')).toHaveCount(1);
  await expect(
    page.getByRole('button', { name: /Lifetime variance/ }).locator('[data-variance="neutral"]'),
  ).toHaveCount(1);
});
test('expense history includes linked purchases and salaries without reposting', async ({
  page,
}) => {
  const posts = await mockFinance(page);
  await page.goto('/finance/expenses');
  await expect(page.getByText('Employee salary')).toBeVisible();
  await expect(page.getByText('Beef')).toBeVisible();
  await page.getByLabel('Expense source').selectOption('EMPLOYEE_SALARY');
  await expect(page.getByText('Beef')).toBeHidden();
  await page.getByRole('button', { name: 'Record expense' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Amount (EGP)').fill('27.50');
  await dialog.getByLabel('Note').fill('Cleaning supplies');
  await dialog.getByLabel('Account').selectOption(cashAccountId);
  await dialog.getByRole('button', { name: 'Record expense' }).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({
    type: 'finance.expense.post',
    amountMinor: 2750,
    accountId: cashAccountId,
    description: 'Cleaning supplies',
    reason: 'Cleaning supplies',
  });
});
for (const vp of premiumVisualViewports([
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
])) {
  test(`Finance visual ${vp.width}x${vp.height}`, async ({ page }) => {
    await page.setViewportSize(vp);
    await mockFinance(page, 'OPEN');
    for (const [route, title, scene] of [
      ['/finance', 'Available money', 'finance'],
      ['/finance/expenses', 'Expense history', 'finance-expenses'],
      ['/finance/reconciliation', 'Daily Close', 'finance-daily-close'],
    ] as const) {
      await page.goto(route);
      await expect(page.getByRole('heading', { name: 'Finance', exact: true })).toBeVisible();
      await expect(page.getByText(title, { exact: true }).last()).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await capturePremiumScreenshot(page, scene);
    }
  });
}
test('Finance 430px mobile native-style views and details', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 932 });
  await mockFinance(page);
  await page.goto('/finance');
  await expect(page.getByText('Available money')).toBeVisible();
  await capturePremiumScreenshot(page, 'finance');
  await page.getByRole('button', { name: /Till cash/ }).click();
  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add account', exact: true })).toBeHidden();
  await expect(page.locator('.admin-mobile-tabs')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await capturePremiumScreenshot(page, 'finance-account-detail');
  await page.goto('/finance/expenses');
  await expect(page.getByText('Employee salary')).toBeVisible();
  await capturePremiumScreenshot(page, 'finance-expenses');
  await page.goto('/finance/reconciliation');
  await expect(page.getByText('EGP 1,200.00')).toBeVisible();
  await capturePremiumScreenshot(page, 'finance-daily-close');
  await page.getByRole('button', { name: /Cash 2 orders/ }).click();
  await expect(page.getByRole('link', { name: /Order #42/ })).toBeVisible();
  await capturePremiumScreenshot(page, 'finance-daily-close-detail');
});
test('uncertain transfer failure retains command id and pending disables posting', async ({
  page,
}) => {
  const posts = await mockFinance(page, 'OPEN', { retryTransfer: true });
  await page.goto('/finance');
  await page.getByRole('button', { name: 'Move money' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('From account').selectOption(cashAccountId);
  await dialog.getByLabel('To account').selectOption(bankAccountId);
  await dialog.getByLabel('Amount (EGP)').fill('10');
  await dialog.getByLabel('Note').fill('Retry transfer');
  await dialog.getByRole('button', { name: 'Record movement' }).click();
  await expect(dialog.getByRole('button', { name: 'Posting…' })).toBeDisabled();
  await expect(dialog.getByRole('alert')).toBeVisible();
  expect(posts).toHaveLength(1);
  await dialog.getByRole('button', { name: 'Record movement' }).click();
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[1]?.commandId).toBe(posts[0]?.commandId);
  await expect(dialog).toBeHidden();
});

test('Home deep link selects exact business date and payment even across month boundary', async ({
  page,
}) => {
  await mockFinance(page, 'OPEN');
  const read = page.waitForRequest(
    (request) => new URL(request.url()).searchParams.get('view') === 'daily-close',
  );
  await page.goto(
    `/finance/reconciliation?businessDayId=${businessDayId}&date=2026-11-30&paymentMethodId=${bankAccountId}`,
  );
  const url = new URL((await read).url());
  expect(url.searchParams.get('startDate')).toBe('2026-11-30');
  expect(url.searchParams.get('endDate')).toBe('2026-11-30');
  await expect(page.getByRole('link', { name: /Order #42/ })).toBeVisible();
});

const lateAdjustmentFixture: DailyCloseLateAdjustmentState = {
  status: 'available',
  totalMinor: 27000,
  adjustments: [
    {
      conflictId: 'b0000000-0000-4000-8000-000000000001',
      orderId: 'e0000000-0000-4000-8000-000000000003',
      orderNo: 44,
      totalMinor: 27000,
      recordedAt: new Date(Date.parse(fixtureDate + 'T20:00:00Z') + 86400000).toISOString(),
      ownerEmployeeId: session.principal.employeeId,
      ownerDisplayName: 'Ahmed',
    },
  ],
};
for (const width of [390, 1440]) {
  test(`Daily Close shows read-only late offline adjustment without double-counting at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    const posts = await mockFinance(page, 'CLOSED', { lateAdjustmentState: lateAdjustmentFixture });
    await page.goto('/finance/reconciliation');
    const card = page.locator('.tux-finance-day');
    await expect(card.getByText('Current net sales', { exact: true })).toBeVisible();
    await expect(card.getByText('EGP 1,200.00', { exact: true })).toBeVisible();
    const adjustmentLink = card.getByRole('button', { name: /Late offline adjustments/ });
    await expect(adjustmentLink).toContainText('EGP 270.00');
    await expect(adjustmentLink).toContainText('already included');
    await expect(card.getByText('EGP 1,470.00', { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await adjustmentLink.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    const adjustmentBox = await adjustmentLink.boundingBox();
    expect(adjustmentBox).not.toBeNull();
    if (width === 390) {
      const nav = await page.locator('.admin-mobile-tabs').boundingBox();
      if (nav) expect(adjustmentBox!.y + adjustmentBox!.height).toBeLessThanOrEqual(nav.y);
    }
    await page.screenshot({
      path: info.outputPath(`late-adjustment-list-${width}.png`),
      animations: 'disabled',
    });
    await adjustmentLink.click();
    const region = page.getByRole('region', { name: 'Late offline adjustments' });
    await expect(region).toBeVisible();
    await expect(region).toContainText('already reflected in current sales totals');
    await expect(region).toContainText('Recorded by Ahmed');
    await expect(region).toContainText('Cairo');
    await expect(region.getByRole('link', { name: /Original order #44/ })).toHaveAttribute(
      'href',
      '/orders/e0000000-0000-4000-8000-000000000003',
    );
    const facts = page.locator('.tux-finance-cash-detail');
    await expect(facts.getByText('EGP 730.00', { exact: true }).first()).toBeVisible();
    await expect(facts.getByText('EGP 725.00', { exact: true }).first()).toBeVisible();
    await expect(facts.locator('[data-variance="negative"]').first()).toHaveText('EGP -5.00');
    await expect(page.getByRole('button', { name: 'Close Business Day' })).toHaveCount(0);
    expect(posts).toHaveLength(0);
    await region.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: info.outputPath(`late-adjustment-detail-${width}.png`),
      animations: 'disabled',
    });
  });
}

test('Daily Close unavailable late adjustments remains explicit and recovers on read retry', async ({
  page,
}) => {
  const options: { lateAdjustmentState: DailyCloseLateAdjustmentState } = {
    lateAdjustmentState: { status: 'unavailable' },
  };
  const posts = await mockFinance(page, 'CLOSED', options);
  await page.goto('/finance/reconciliation');
  const card = page.locator('.tux-finance-day');
  const adjustmentLink = card.getByRole('button', { name: /Late offline adjustments/ });
  await expect(adjustmentLink).toContainText('Unavailable');
  await expect(adjustmentLink).not.toContainText('EGP 0.00');
  await adjustmentLink.click();
  const region = page.getByRole('region', { name: 'Late offline adjustments' });
  await expect(region).toContainText('This does not mean no adjustments were recorded');
  options.lateAdjustmentState = { status: 'available', totalMinor: 0, adjustments: [] };
  await region.getByRole('button', { name: 'Retry adjustment details' }).click();
  await expect(region).toContainText('No late offline adjustments recorded.');
  expect(posts).toHaveLength(0);
});

for (const width of [390, 1440]) {
  test(`Finance unresolved historical account attribution warns without inflating tracked balances at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    const posts = await mockFinance(page, 'CLOSED', {
      unresolvedFinanceEffects: {
        paymentCount: 1,
        paymentMinor: 10000,
        refundCount: 1,
        refundMinor: 2000,
      },
    });
    await page.goto('/finance');
    const warning = page.getByRole('status').filter({ hasText: 'Unresolved account attribution' });
    await expect(warning).toBeVisible();
    await expect(warning.getByText('1 payment', { exact: true })).toBeVisible();
    await expect(warning.getByText('EGP 100.00', { exact: true })).toBeVisible();
    await expect(warning.getByText('1 refund', { exact: true })).toBeVisible();
    await expect(warning.getByText('EGP 20.00', { exact: true })).toBeVisible();
    await expect(warning).toContainText('Account effects are not verified');
    const available = page
      .locator('.tux-finance-balance')
      .filter({ hasText: 'Recorded available money' });
    expect((await warning.boundingBox())!.y).toBeLessThan((await available.boundingBox())!.y);
    await expect(available.getByText('EGP 3,720.00', { exact: true })).toBeVisible();
    const accounts = page.getByRole('region', { name: 'Financial accounts' });
    await expect(accounts.getByRole('button', { name: /Till cash/ })).toContainText('EGP 720.00');
    await expect(accounts.getByRole('button', { name: /InstaPay/ })).toContainText('EGP 3,000.00');
    await expect(available).not.toContainText('EGP 3,800.00');
    await expect(available).not.toContainText('EGP 3,820.00');
    await expect(accounts).not.toContainText('EGP 100.00');
    await expect(accounts).not.toContainText('EGP 20.00');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await warning.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    await page.screenshot({
      path: info.outputPath(`finance-unresolved-history-${width}.png`),
      animations: 'disabled',
    });
    expect(posts).toHaveLength(0);
  });
}
for (const mode of ['zero', 'old-server'] as const) {
  test(`Finance has no unresolved historical account warning when ${mode}`, async ({ page }) => {
    const posts = await mockFinance(
      page,
      'CLOSED',
      mode === 'zero'
        ? {
            unresolvedFinanceEffects: {
              paymentCount: 0,
              paymentMinor: 0,
              refundCount: 0,
              refundMinor: 0,
            },
          }
        : {},
    );
    await page.goto('/finance');
    await expect(page.getByText('EGP 3,720.00', { exact: true })).toBeVisible();
    await expect(page.getByText('Unresolved account attribution', { exact: true })).toHaveCount(0);
    expect(posts).toHaveLength(0);
  });
}

// Focused design evidence: synthetic data, native viewport screenshot (not full-page stitching).
test('visual redesign audit 390x844', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockFinance(page, 'CLOSED', {
    unresolvedFinanceEffects: {
      paymentCount: 1,
      paymentMinor: 10000,
      refundCount: 1,
      refundMinor: 2000,
    },
  });
  await page.goto('/finance');
  await expect(page.getByText('Unresolved account attribution')).toBeVisible();
  await captureAdminSequence(page, info, 'finance');
  await page.goto('/finance/reconciliation');
  await expect(page.getByText('EGP 1,200.00').first()).toBeVisible();
  await captureAdminSequence(page, info, 'finance-daily-close');
});

test('Finance attribution separates unknown amounts, counted facts and permitted review', async ({
  page,
}) => {
  await mockFinance(page, 'CLOSED', {
    unresolvedFinanceEffects: {
      paymentCount: 2,
      paymentMinor: null,
      refundCount: 0,
      refundMinor: 0,
    },
  });
  await page.goto('/finance');
  const warning = page.getByRole('status').filter({ hasText: 'Unresolved account attribution' });
  await expect(warning.getByText('2 payments', { exact: true })).toBeVisible();
  await expect(warning.getByText('Amount unavailable', { exact: true })).toBeVisible();
  await expect(warning.getByText('0 refunds', { exact: true })).toBeVisible();
  await expect(warning.getByText('EGP 0.00', { exact: true })).toBeVisible();
  await expect(warning.getByRole('link', { name: 'Review records' })).toHaveCount(0);
});
test('Daily Close presents selected-period variance and lifetime separately', async ({ page }) => {
  await mockFinance(page, 'CLOSED');
  await page.goto('/finance/reconciliation');
  const period = page.getByRole('region', { name: 'Selected period variance' });
  await expect(period).toContainText('Shortfall');
  await expect(period).toContainText('Surplus');
  await expect(period).toContainText('Net variance');
  await expect(period.getByText('Lifetime variance', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Lifetime variance/ })).toBeVisible();
});

test('Finance attribution review link only appears for orders.view', async ({ page }) => {
  await mockFinance(page, 'CLOSED', {
    canReviewOrders: true,
    unresolvedFinanceEffects: {
      paymentCount: 1,
      paymentMinor: 10000,
      refundCount: 1,
      refundMinor: 2000,
    },
  });
  await page.goto('/finance');
  const review = page.getByRole('link', { name: 'Review records' });
  await expect(review).toHaveAttribute('href', '/orders?period=all');
  await review.click();
  await expect(page).toHaveURL(/\/orders\?period=all$/);
});

for (const [width, height] of [
  [320, 640],
  [360, 740],
  [375, 812],
  [390, 844],
  [430, 932],
  [768, 1024],
  [1024, 768],
  [1280, 800],
  [1440, 900],
] as const) {
  test('refinement Finance matrix ' + width, async ({ page }, info) => {
    const theme = width % 3 === 0 ? 'dark' : 'light';
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await mockFinance(page, 'CLOSED', {
      canReviewOrders: true,
      unresolvedFinanceEffects: {
        paymentCount: 1,
        paymentMinor: 10000,
        refundCount: 2,
        refundMinor: null,
      },
    });
    await page.goto('/finance');
    const warning = page.getByRole('status').filter({ hasText: 'Unresolved account attribution' });
    await expect(warning.getByText('Amount unavailable')).toBeVisible();
    await expect(warning.getByRole('link', { name: 'Review records' })).toBeVisible();
    await captureAdminSequence(page, info, 'finance-' + theme);
    await page.goto('/finance/reconciliation');
    await expect(page.getByRole('region', { name: 'Selected period variance' })).toBeVisible();
    await captureAdminSequence(page, info, 'daily-close-' + theme);
    await page.getByRole('button', { name: /Lifetime variance/ }).click();
    await expect(page.getByRole('region', { name: 'Lifetime variance' })).toBeVisible();
    await expect(page.getByLabel('Period')).toHaveValue('lifetime');
  });
}
test('refinement Finance long amount and accessible large text preserve digits', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await mockFinance(page, 'CLOSED', {
    largeBalance: true,
    unresolvedFinanceEffects: {
      paymentCount: 1,
      paymentMinor: 9007199254740991,
      refundCount: 1,
      refundMinor: null,
    },
  });
  await page.goto('/finance');
  await page.evaluate(() => (document.documentElement.style.fontSize = '125%'));
  const balance = page.locator('.tux-finance-balance>strong').first();
  await expect(balance).toHaveText('EGP 90,071,992,547,409.91');
  const amountLines = await balance.evaluate((node) => {
    const text = node.firstChild!;
    const range = new Range();
    range.setStart(text, 4);
    range.setEnd(text, text.textContent!.length);
    return range.getClientRects().length;
  });
  expect(amountLines).toBe(1);
  await captureAdminSequence(page, info, 'finance-large-text-dark');
});
for (const theme of ['light', 'dark'] as const) {
  test(
    'Finance 320px 200% root text tabs and date controls reflow ' + theme,
    async ({ page }, info) => {
      await page.setViewportSize({ width: 320, height: 640 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await mockFinance(page, 'CLOSED', {
        canReviewOrders: true,
        unresolvedFinanceEffects: {
          paymentCount: 1,
          paymentMinor: 10000,
          refundCount: 2,
          refundMinor: null,
        },
      });
      for (const path of ['/finance', '/finance/reconciliation']) {
        await page.goto(path);
        await expect(page.getByRole('navigation', { name: 'Finance sections' })).toBeVisible();
        if (path.endsWith('reconciliation'))
          await expect(
            page.getByRole('region', { name: 'Selected period variance' }),
          ).toBeVisible();
        else
          await expect(
            page.getByRole('status').filter({ hasText: 'Unresolved account attribution' }),
          ).toBeVisible();
        await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
        const metrics = await page.evaluate(() => {
          const nav = [...document.querySelectorAll('.tux-finance-section-nav a')];
          return {
            overflow: document.documentElement.scrollWidth - innerWidth,
            clipped: nav
              .filter((node) => {
                const box = node.getBoundingClientRect(),
                  r = new Range();
                r.selectNodeContents(node);
                return [...r.getClientRects()].some(
                  (t) =>
                    t.left < box.left - 1 ||
                    t.right > box.right + 1 ||
                    t.top < box.top - 1 ||
                    t.bottom > box.bottom + 1,
                );
              })
              .map((node) => node.textContent),
          };
        });
        console.log(path, theme, JSON.stringify(metrics));
        await page.screenshot({
          path: info.outputPath(
            path.endsWith('reconciliation') ? 'daily-close-200.png' : 'finance-200.png',
          ),
        });
        expect(metrics.overflow).toBeLessThanOrEqual(1);
        expect(metrics.clipped).toEqual([]);
      }
    },
  );
}

test('visual recovery: selected Finance section has persistent neutral fill', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 360, height: 844 });
  await page.emulateMedia({ colorScheme: 'light' });
  await mockFinance(page);
  await page.goto('/finance');
  const nav = page.getByRole('navigation', { name: 'Finance sections' });
  const selected = nav.locator('[aria-current=page]');
  await expect(selected).toBeVisible();
  const colors = await selected.evaluate((el) => ({
    own: getComputedStyle(el).backgroundColor,
    parent: getComputedStyle(el.parentElement!).backgroundColor,
  }));
  expect(colors.own).not.toBe(colors.parent);
  await page.screenshot({ path: info.outputPath('finance-selected.png') });
});

test('modern ON receipt is named ON across Finance payment drilldown, not internal #83', async ({
  page,
}, info) => {
  const posts = await mockFinance(page, 'CLOSED', { canReviewOrders: true });
  let release = () => {};
  const pending = new Promise<void>((r) => {
    release = r;
  });
  let cashStarted = false;
  const id = 'e0000000-0000-4000-8000-000000000001';
  await page.route('**/api/admin/finance**', async (route) => {
    const p = new URL(route.request().url()).searchParams;
    if (p.get('view') !== 'daily-close-orders') return route.fallback();
    const cash = p.get('paymentMethodId') === cashAccountId;
    if (cash) {
      cashStarted = true;
      await pending;
    }
    const orders = [
      {
        orderId: cash ? 'e0000000-0000-4000-8000-000000000002' : id,
        orderNo: 83,
        displayOrderLabel: cash ? 'POS-8' : 'ON-7',
        status: 'DONE',
        createdAt: fixtureDate + 'T10:00:00Z',
        allocatedMinor: cash ? 40001 : 53999,
        refundMinor: 0,
        netMinor: cash ? 40001 : 53999,
      },
    ];
    try {
      await route.fulfill({ json: { ok: true, totalCount: 1, orders } });
    } catch {
      /* canceled older query */
    }
  });
  await page.goto('/finance/reconciliation');
  await page.getByRole('button', { name: /Cash 2 orders/ }).click();
  await expect.poll(() => cashStarted).toBe(true);
  try {
    await page.getByRole('button', { name: 'InstaPay', exact: true }).click();
    await expect(page.getByRole('link', { name: /Order ON-7/ })).toHaveAttribute(
      'href',
      '/orders/' + id,
      { timeout: 3000 },
    );
  } finally {
    release();
  }
  await expect(page.getByRole('link', { name: /Order ON-7/ })).toContainText('EGP 539.99');
  await expect(page.getByRole('link', { name: /Order POS-8|Order #83/ })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('finance-identity.png') });
  expect(posts).toHaveLength(0);
});

test('visual polish keeps expense filters together on desktop and responsive on mobile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockFinance(page, 'OPEN');
  await page.goto('/finance/expenses');
  const source = page.getByLabel('Expense source');
  const period = page.locator('.tux-finance-date-controls select').last();
  const date = page.locator('.tux-finance-date-controls input[type=date]');
  await expect(date).toBeVisible();
  const boxes = await Promise.all([source.boundingBox(), period.boundingBox(), date.boundingBox()]);
  expect(Math.max(...boxes.map((r) => r!.y)) - Math.min(...boxes.map((r) => r!.y))).toBeLessThan(3);
  expect(boxes[1]!.x - boxes[0]!.x - boxes[0]!.width).toBeLessThanOrEqual(24);
  expect(boxes[2]!.x - boxes[1]!.x - boxes[1]!.width).toBeLessThanOrEqual(24);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.addStyleTag({ content: 'html { font-size: 150% !important; }' });
  for (const control of [source, period, date]) {
    const box = (await control.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
