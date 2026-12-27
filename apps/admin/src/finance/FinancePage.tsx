import type { FinanceAccountType } from '@tux/admin-contracts';
import { useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { ArrowDownLeft, ArrowUpRight, ChevronRight, Landmark, Wallet } from 'lucide-react';
import {
  EmptyState,
  ErrorState,
  InlineError,
  LoadingState,
} from '../components/feedback/AdminStates';
import { PageScaffold } from '../components/layout/PageScaffold';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import { useRecordPanelTabs } from '../components/layout/recordPanelTabs';
import { detailIdFromPath, detailPath } from '../components/layout/detailRoute';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { useShopScope } from '../shops/ShopScopeProvider';
import { formatEgp, parseEgpMinor } from './money';
import { useFinance } from './useFinance';
import { MoneyMovementSheet } from './MoneyMovementSheet';
import { ProfitDistribution } from './ProfitDistribution';
import { FinanceSectionNav } from './FinanceSectionNav';
import './finance.css';

const accountTypes: Record<FinanceAccountType, string> = {
  CASH: 'Cash',
  BANK: 'Bank',
  WALLET: 'Wallet',
  PENDING_SETTLEMENT: 'Pending settlement',
};

export function FinancePage() {
  const { scope, principal } = useShopScope();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const [location, navigate] = useLocation();
  const movementId = new URLSearchParams(useSearch()).get('movementId');
  const accountId = detailIdFromPath(location, '/finance');
  const finance = useFinance(shopId, accountId, movementId);
  const workspace = finance.workspaceQuery.data;
  const accounts = workspace?.accounts ?? [];
  const unresolved = workspace?.unresolvedFinanceEffects;
  const account = accounts.find((a) => a.id === accountId);
  const panel = useRecordPanelTabs(shopId, accountId, account?.name ?? null, (id) =>
    navigate(id ? detailPath('/finance', id) : '/finance'),
  );
  const canManage = principal.permissions.includes('finance.manage_accounts');
  const canAdjust = principal.permissions.includes('finance.adjust');
  const [add, setAdd] = useState(false);
  const [movement, setMovement] = useState(false);
  const [distribution, setDistribution] = useState(false);
  const canDistribute = canAdjust && principal.role === 'OWNER';
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'account' | 'method'>('method');
  const [accountType, setAccountType] = useState<FinanceAccountType>('BANK');
  const [logicType, setLogicType] = useState<'CASH' | 'CARD' | 'DIGITAL' | 'OTHER'>('DIGITAL');
  const [existing, setExisting] = useState('');
  const [opening, setOpening] = useState('');
  const [validation, setValidation] = useState<string | null>(null);
  const [mappingId, setMappingId] = useState<string | null>(null);
  const [mappingAccount, setMappingAccount] = useState('');
  function openAdd() {
    setValidation(null);
    finance.command.reset();
    setAdd(true);
  }
  function submit() {
    if (!shopId) return;
    try {
      if (!name.trim()) throw new Error('Enter a name.');
      setValidation(null);
      finance.command.mutate(
        kind === 'method'
          ? {
              type: 'finance.payment-method.create',
              shopId,
              displayName: name.trim(),
              logicType,
              accountType,
              financeAccountId: existing || null,
            }
          : {
              type: 'finance.account.create',
              shopId,
              name: name.trim(),
              accountType,
              scope: 'SHOP',
              openingBalanceMinor: parseEgpMinor(opening || '0'),
            },
        {
          onSuccess: () => {
            setAdd(false);
            setName('');
            setExisting('');
            setOpening('');
          },
        },
      );
    } catch (error) {
      setValidation(error instanceof Error ? error.message : 'Unable to add account.');
    }
  }
  const position = workspace?.moneyPosition;
  const available = position
    ? position.availableMinor !== undefined
      ? BigInt(position.availableMinor)
      : BigInt(position.cashMinor) + BigInt(position.bankMinor) + BigInt(position.walletMinor)
    : null;
  return (
    <PageScaffold
      title="Finance"
      className="tux-finance-page"
      primaryAction={
        shopId && (canManage || canAdjust) ? (
          <div className="tux-finance-toolbar">
            {canManage ? (
              <button
                className="admin-primary-button"
                onClick={() => {
                  setKind('account');
                  openAdd();
                }}
              >
                Add account
              </button>
            ) : null}
            {canAdjust ? (
              <button className="admin-secondary-button" onClick={() => setMovement(true)}>
                Move money
              </button>
            ) : null}
          </div>
        ) : undefined
      }
    >
      <FinanceSectionNav active="accounts" />
      {!shopId ? (
        <EmptyState title="Restaurant unavailable" />
      ) : (
        <ResponsiveMasterDetail
          {...panel}
          className="admin-finance-master-detail"
          listLabel="Accounts"
          detailLabel="Account activity"
          detailActive={!!accountId}
          backHref="/finance"
          list={
            <div className="tux-finance-flow">
              {finance.workspaceQuery.isLoading ? <LoadingState title="Loading finance" /> : null}
              {finance.workspaceQuery.isError ? (
                <ErrorState
                  title="Finance unavailable"
                  action={
                    <button
                      className="admin-secondary-button"
                      onClick={() => void finance.workspaceQuery.refetch()}
                    >
                      Retry
                    </button>
                  }
                />
              ) : null}
              {workspace ? (
                <>
                  <section className="tux-finance-balance">
                    <span>Available money</span>
                    <strong>{available === null ? 'Unavailable' : formatEgp(available)}</strong>
                    {position && position.pendingSettlementMinor !== 0 ? (
                      <small>
                        {formatEgp(position.pendingSettlementMinor)} pending settlement, not
                        available
                      </small>
                    ) : null}
                  </section>
                  <section className="tux-finance-flow" aria-label="Financial accounts">
                    <h2>Accounts</h2>
                    {accounts.length === 0 ? (
                      <EmptyState
                        title="No accounts yet"
                        action={
                          canManage ? (
                            <button className="admin-primary-button" onClick={openAdd}>
                              Add account
                            </button>
                          ) : undefined
                        }
                      />
                    ) : (
                      <div className="tux-finance-account-grid">
                        {accounts.map((a) => {
                          const Icon = a.accountType === 'BANK' ? Landmark : Wallet;
                          return (
                            <button
                              key={a.id}
                              onClick={() => navigate(detailPath('/finance', a.id))}
                              className="tux-finance-account-card"
                              aria-current={accountId === a.id ? 'true' : undefined}
                            >
                              <span className="tux-finance-account-icon">
                                <Icon size={21} />
                              </span>
                              <span className="tux-finance-account-card__main">
                                <strong>{a.name}</strong>
                                <small>
                                  {accountTypes[a.accountType]}
                                  {a.active ? '' : ' · Inactive'}
                                </small>
                                <b>{formatEgp(a.balanceMinor)}</b>
                              </span>
                              <ChevronRight size={18} aria-hidden="true" />
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>
                  {workspace.unmappedPaymentMethodCount > 0 ? (
                    <p className="tux-finance-attention">
                      {workspace.unmappedPaymentMethodCount} payment method(s) need an account link.
                    </p>
                  ) : null}
                  {unresolved && unresolved.paymentCount + unresolved.refundCount > 0 ? (
                    <div className="tux-finance-attention" role="status">
                      <strong>Unresolved account attribution</strong>
                      <p>
                        {unresolved.paymentCount > 0
                          ? `${unresolved.paymentCount} payment(s)${unresolved.paymentMinor === null ? '' : ` totaling ${formatEgp(unresolved.paymentMinor)}`}. `
                          : ''}
                        {unresolved.refundCount > 0
                          ? `${unresolved.refundCount} refund(s)${unresolved.refundMinor === null ? '' : ` totaling ${formatEgp(unresolved.refundMinor)}`}.`
                          : ''}
                      </p>
                      <p>
                        These are recorded order facts, but no account effect is verified. Review
                        the original payment records before relying on account balances.
                      </p>
                    </div>
                  ) : null}
                  <section className="tux-finance-flow">
                    <div className="tux-finance-list-heading">
                      <h2>Payment methods</h2>{' '}
                      {canManage ? (
                        <button
                          className="admin-secondary-button"
                          onClick={() => {
                            setKind('method');
                            setAccountType(logicType === 'CASH' ? 'CASH' : 'BANK');
                            setExisting('');
                            openAdd();
                          }}
                        >
                          Add payment method
                        </button>
                      ) : null}
                    </div>
                    <ul className="tux-finance-ledger-list">
                      {workspace.paymentMethods.map((method) => (
                        <li key={method.id}>
                          <div>
                            <strong>{method.displayName}</strong>
                            <small>
                              {accounts.find((a) => a.id === method.financeAccountId)?.name ??
                                'Not linked'}
                            </small>
                          </div>
                          {canManage ? (
                            <button
                              className="admin-secondary-button"
                              onClick={() => {
                                finance.command.reset();
                                setMappingAccount(method.financeAccountId ?? '');
                                setMappingId(method.id);
                              }}
                            >
                              {method.financeAccountId ? 'Change account' : 'Link account'}
                            </button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </section>
                  {canDistribute ? (
                    <ProfitDistribution
                      shopId={shopId}
                      accounts={accounts}
                      onOpen={() => setDistribution(true)}
                      open={distribution}
                      onClose={() => setDistribution(false)}
                      ownerId={principal.employeeId}
                      canRecord={canDistribute}
                    />
                  ) : null}
                </>
              ) : null}
            </div>
          }
          detail={
            account ? (
              <section className="tux-finance-flow">
                <div className="tux-finance-balance">
                  <span>{account.name}</span>
                  <strong>{formatEgp(account.balanceMinor)}</strong>
                  <small>{accountTypes[account.accountType]}</small>
                </div>
                <h2>Transactions</h2>
                {finance.historyQuery.isLoading ? <LoadingState title="Loading activity" /> : null}
                {finance.historyQuery.isError ? (
                  <ErrorState
                    title="Account activity unavailable"
                    action={
                      <button
                        className="admin-secondary-button"
                        onClick={() => void finance.historyQuery.refetch()}
                      >
                        Retry
                      </button>
                    }
                  />
                ) : null}
                {finance.historyQuery.isSuccess && finance.historyQuery.data.length === 0 ? (
                  <EmptyState title="No transactions yet" />
                ) : null}
                <ul className="tux-finance-ledger-list">
                  {finance.historyQuery.data?.map((m) => (
                    <li key={m.id} aria-current={m.id === movementId ? 'true' : undefined}>
                      <span aria-hidden="true">
                        {m.amountMinor < 0 ? (
                          <ArrowUpRight size={18} />
                        ) : (
                          <ArrowDownLeft size={18} />
                        )}
                      </span>
                      <div>
                        <strong>{m.label}</strong>
                        {m.fromAccountLabel || m.toAccountLabel ? (
                          <small>
                            {m.fromAccountLabel ?? '—'} → {m.toAccountLabel ?? '—'}
                          </small>
                        ) : null}
                        <small>
                          {new Date(m.occurredAt).toLocaleString('en-EG', {
                            timeZone: 'Africa/Cairo',
                          })}
                        </small>
                      </div>
                      <strong>{formatEgp(m.amountMinor)}</strong>
                    </li>
                  ))}
                </ul>
              </section>
            ) : (
              <EmptyState title="Choose an account" />
            )
          }
        />
      )}
      {shopId ? (
        <MoneyMovementSheet
          shopId={shopId}
          accounts={accounts}
          canManageCapital={principal.role === 'OWNER' || principal.role === 'ADMIN'}
          open={movement}
          onClose={() => setMovement(false)}
        />
      ) : null}
      <AdminDialog
        open={mappingId !== null}
        onOpenChange={(open) => {
          if (!open) setMappingId(null);
        }}
        title="Payment account"
        variant="sheet"
        footer={
          <>
            <button className="admin-secondary-button" onClick={() => setMappingId(null)}>
              Cancel
            </button>
            <button
              className="admin-primary-button"
              disabled={!mappingAccount || finance.command.isPending}
              onClick={() => {
                const method = workspace?.paymentMethods.find((m) => m.id === mappingId);
                if (method && shopId)
                  finance.command.mutate(
                    {
                      type: 'finance.mapping.set',
                      shopId,
                      paymentMethodId: method.id,
                      financeAccountId: mappingAccount,
                      expectedVersion: method.mappingVersion,
                    },
                    { onSuccess: () => setMappingId(null) },
                  );
              }}
            >
              Save link
            </button>
          </>
        }
      >
        <div className="tux-finance-form">
          <label>
            Account
            <select value={mappingAccount} onChange={(e) => setMappingAccount(e.target.value)}>
              <option value="">Choose account</option>
              {accounts
                .filter(
                  (a) =>
                    a.active &&
                    (workspace?.paymentMethods.find((m) => m.id === mappingId)?.logicType ===
                      'CASH') ===
                      (a.accountType === 'CASH'),
                )
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          </label>
          {finance.command.error ? (
            <InlineError>{finance.command.error.message}</InlineError>
          ) : null}
        </div>
      </AdminDialog>
      <AdminDialog
        open={add}
        onOpenChange={setAdd}
        title="Add account or payment method"
        variant="sheet"
        footer={
          <>
            <button className="admin-secondary-button" onClick={() => setAdd(false)}>
              Cancel
            </button>
            <button
              className="admin-primary-button"
              disabled={finance.command.isPending}
              onClick={submit}
            >
              {finance.command.isPending ? 'Saving…' : 'Save'}
            </button>
          </>
        }
      >
        <div className="tux-finance-form">
          <label>
            Add
            <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="method">Payment method + account</option>
              <option value="account">Account only</option>
            </select>
          </label>
          <label>
            Name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Vodafone Cash"
              maxLength={160}
            />
          </label>
          {kind === 'method' ? (
            <>
              <label>
                Payment type
                <select
                  value={logicType}
                  onChange={(e) => {
                    const next = e.target.value as typeof logicType;
                    setLogicType(next);
                    setExisting('');
                    setAccountType(next === 'CASH' ? 'CASH' : 'BANK');
                  }}
                >
                  <option value="DIGITAL">Digital transfer</option>
                  <option value="CASH">Cash</option>
                  <option value="CARD">Card</option>
                  <option value="OTHER">Other</option>
                </select>
              </label>
              <label>
                Account
                <select value={existing} onChange={(e) => setExisting(e.target.value)}>
                  <option value="">Create new account</option>
                  {accounts
                    .filter(
                      (a) => a.active && (logicType === 'CASH') === (a.accountType === 'CASH'),
                    )
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
              </label>
            </>
          ) : null}
          {kind === 'account' || !existing ? (
            <label>
              Account type
              <select
                value={accountType}
                onChange={(e) => setAccountType(e.target.value as FinanceAccountType)}
              >
                {Object.entries(accountTypes)
                  .filter(([v]) => kind === 'account' || (logicType === 'CASH') === (v === 'CASH'))
                  .map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
              </select>
            </label>
          ) : null}
          {kind === 'account' ? (
            <label>
              Opening balance (EGP)
              <input
                inputMode="decimal"
                value={opening}
                onChange={(e) => setOpening(e.target.value)}
                placeholder="0.00"
              />
            </label>
          ) : null}
          {validation || finance.command.error ? (
            <InlineError>{validation ?? finance.command.error?.message}</InlineError>
          ) : null}
        </div>
      </AdminDialog>
    </PageScaffold>
  );
}
