import { subscribeCanonicalRefresh } from './canonicalRefresh';
import {
  type OperationsSessionState,
  type OrdersCustomerPrefill,
  type OrdersBoardSnapshot,
  type WhatsAppCustomerOrderContext,
} from '@tux/application';
import {
  businessDayRequiresRecovery,
  parseSystemAccentColor,
  type OrderId,
  type SystemAccentColor,
} from '@tux/domain';
import {
  type FormEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { PurchasesWorkspace } from './PurchasesWorkspace';
import { BulkStockWorkspace } from './BulkStockWorkspace';
import { EndDayFlow } from './EndDayFlow';
import { ExpensesWorkspace } from './ExpensesWorkspace';
import { OrdersBoardWorkspace } from './OrdersBoardWorkspace';
import { useOnlineOrderInboxController } from './OnlineOrderInboxPanel';
import { OrdersWorkspace } from './OrdersWorkspace';
import { WhatsAppWorkspace } from './WhatsAppWorkspace';
import {
  createBrowserWhatsAppInboxEnvironment,
  WhatsAppInboxController,
} from './whatsappInboxController';
import {
  createBrowserWhatsAppMediaComposerEnvironment,
  WhatsAppMediaComposer,
} from './whatsappMediaComposer';
import { formatUnreadBadge } from './whatsappView';
import {
  createOperationsBulkStockClient,
  createOperationsPurchasesClient,
  createOperationsEndDayClient,
  createOperationsExpensesClient,
  createOperationsOrdersBoardClient,
  createOperationsOrdersClient,
  createOperationsSessionClient,
  createOperationsWhatsAppClient,
  createWorkerUiPreferencesClient,
  type OperationsBulkStockClient,
  type OperationsPurchasesClient,
  type OperationsEndDayClient,
  type OperationsExpensesClient,
  type OperationsOrdersBoardClient,
  type OperationsOrdersClient,
} from './sessionClient';
import { connectDesktopSyncStatus, syncStatusStore } from './syncStatus';
import { UserIcon, MessageIcon, OrdersNavIcon, BoardNavIcon, MoreNavIcon } from './icons';
import { SyncStatusIndicator } from './SyncStatusIndicator';
import { StockAlertsIndicator } from './StockAlertsIndicator';
import { SystemColorPickerDialog } from './SystemColorPickerDialog';
import {
  applySystemAccentPalette,
  clearSystemAccentPalette,
  deriveSystemAccentPalette,
  type EffectiveTheme,
} from './systemAccentTheme';
import { decideProtectedTransition, type MenuLayoutExitController } from './unsavedChangesGuard';
import { chooseWelcomeCopy, greetingForLocalHour, type WelcomeCopy } from './welcomeCopy';

type ActiveSession = Extract<OperationsSessionState, { status: 'ACTIVE' }>;

type ScreenState =
  | { readonly kind: 'LOADING' }
  | {
      readonly kind: 'SESSION';
      readonly session: OperationsSessionState;
      readonly openEndDay?: boolean;
    }
  | { readonly kind: 'DAY_CHOICE'; readonly session: ActiveSession }
  | {
      readonly kind: 'GREETING';
      readonly session: ActiveSession;
      readonly copy: WelcomeCopy;
    };

type AppProps = {
  readonly initialAuthenticatedSession?: ActiveSession;
  readonly initialResumedSession?: ActiveSession;
};

type ThemePreference = 'system' | 'light' | 'dark';
type OperationsArea =
  'ORDERS' | 'ORDERS_BOARD' | 'WHATSAPP' | 'EXPENSES' | 'BULK_STOCK' | 'PURCHASES';

interface OrdersPrefillIntent {
  readonly source: 'WHATSAPP_CHAT';
  readonly requestId: string;
  readonly prefill: OrdersCustomerPrefill;
}

interface WhatsAppOpenIntent {
  readonly source: 'ORDER';
  readonly normalizedPhone: string;
  readonly displayPhone: string;
}
const THEME_STORAGE_KEY = 'tux.operations.theme';
const DEFAULT_SYSTEM_ACCENT = parseSystemAccentColor('#1F6B52');
const CLOSED_MENU_LAYOUT_EXIT_CONTROLLER: MenuLayoutExitController = {
  state: { lifecycle: 'CLOSED', dirty: false },
  discard: () => undefined,
};

function initialTheme(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system';
  } catch {
    return 'system';
  }
}

export function Brand() {
  return <img className="tux-brand" src={`${import.meta.env.BASE_URL}favicon.svg`} alt="TUX" />;
}

function PinForm({
  purpose,
  busy,
  error,
  onSubmit,
}: {
  readonly purpose: 'START_DAY' | 'SIGN_IN';
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSubmit: (pin: string) => Promise<void>;
}) {
  const [pin, setPin] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    await onSubmit(pin);
    setPin('');
  }

  const label = purpose === 'START_DAY' ? 'Enter PIN to Start Day' : 'Enter PIN to Sign In';
  return (
    <form className="pin-form" onSubmit={submit}>
      <label htmlFor="worker-pin">{label}</label>
      <input
        id="worker-pin"
        name="worker-pin"
        type="password"
        inputMode="numeric"
        autoComplete="off"
        value={pin}
        onChange={(event) => setPin(event.target.value.replace(/\D/g, ''))}
        disabled={busy}
        autoFocus
        aria-describedby={error === null ? undefined : 'pin-error'}
      />
      {error === null ? null : (
        <p className="form-error" id="pin-error" role="alert">
          {error}
        </p>
      )}
      <button className="primary-action" type="submit" disabled={busy || pin.length === 0}>
        {busy ? 'Checking…' : purpose === 'START_DAY' ? 'Start Day' : 'Sign In'}
      </button>
    </form>
  );
}

function EntryScreen({
  session,
  busy,
  error,
  onPin,
}: {
  readonly session: Extract<
    OperationsSessionState,
    { status: 'NO_ACTIVE_DAY' | 'SIGN_IN_REQUIRED' }
  >;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onPin: (pin: string) => Promise<void>;
}) {
  const starting = session.status === 'NO_ACTIVE_DAY';
  return (
    <main className="entry-shell">
      <section className="entry-card" aria-labelledby="entry-title">
        <Brand />
        <h1 id="entry-title">TUX Operations</h1>
        <p className="entry-state">
          {starting ? 'No active Business Day' : 'Business Day active — operator sign-in required'}
        </p>
        <PinForm
          purpose={starting ? 'START_DAY' : 'SIGN_IN'}
          busy={busy}
          error={error}
          onSubmit={onPin}
        />
      </section>
    </main>
  );
}

function GreetingScreen({
  session,
  copy,
  onContinue,
}: {
  readonly session: Extract<OperationsSessionState, { status: 'ACTIVE' }>;
  readonly copy: WelcomeCopy;
  readonly onContinue: () => void;
}) {
  return (
    <main className="greeting-shell" aria-live="polite">
      <div className="greeting-content">
        <Brand />
        <h1>{greetingForLocalHour(new Date().getHours(), session.operator.displayName)}</h1>
        <p>Glad you made it in safely.</p>
        <p className="welcome-motivation">{copy.line}</p>
        <button className="primary-action welcome-action" type="button" onClick={onContinue}>
          {copy.button}
        </button>
      </div>
    </main>
  );
}

function formatShiftTime(value: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(
    new Date(value),
  );
}

function ActiveShell({
  session,
  ordersClient,
  ordersBoardClient,
  expensesClient,
  bulkStockClient,
  purchasesClient,
  endDayClient,
  busy,
  error,
  onSwitch,
  onSignOut,
  onBusinessDayClosed,
  openEndDay = false,
}: {
  readonly session: Extract<OperationsSessionState, { status: 'ACTIVE' }>;
  readonly ordersClient: OperationsOrdersClient;
  readonly ordersBoardClient: OperationsOrdersBoardClient;
  readonly expensesClient: OperationsExpensesClient;
  readonly bulkStockClient: OperationsBulkStockClient;
  readonly purchasesClient: OperationsPurchasesClient;
  readonly endDayClient: OperationsEndDayClient;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSwitch: (pin: string) => Promise<boolean>;
  readonly onSignOut: () => Promise<'END_DAY_REQUIRED' | 'DONE'>;
  readonly onBusinessDayClosed: () => Promise<void>;
  readonly openEndDay?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [endDayOpen, setEndDayOpen] = useState(openEndDay || session.recoveryOnly === true);
  const [recoveryRequired, setRecoveryRequired] = useState(() =>
    businessDayRequiresRecovery(session.businessDayStartedAt, new Date().toISOString()),
  );
  useEffect(() => {
    const refresh = () =>
      setRecoveryRequired(
        businessDayRequiresRecovery(session.businessDayStartedAt, new Date().toISOString()),
      );
    refresh();
    const timer = window.setInterval(refresh, 1000);
    return () => window.clearInterval(timer);
  }, [session.businessDayStartedAt]);
  const [theme, setTheme] = useState<ThemePreference>(initialTheme);
  const [area, setArea] = useState<OperationsArea>('ORDERS');
  // One memory-only snapshot for the current authenticated worker/day/shop.
  // Changing identity retires it immediately; never reuse it on a later login.
  const boardScope = JSON.stringify([session.shopId, session.businessDayId, session.operator.id]);
  const boardCache = useRef<{ scope: string; snapshot: OrdersBoardSnapshot | null }>({
    scope: boardScope,
    snapshot: null,
  });
  if (boardCache.current.scope !== boardScope)
    boardCache.current = { scope: boardScope, snapshot: null };
  useEffect(() => {
    setMoreOpen(false);
  }, [area]);
  useEffect(() => {
    if (!moreOpen) return;
    function close(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setMoreOpen(false);
        document.querySelector<HTMLElement>('.mobile-more-trigger')?.focus();
      }
    }
    function outside(event: PointerEvent) {
      if (
        event.target instanceof Element &&
        !event.target.closest('.operations-nav, .operations-more-back')
      )
        setMoreOpen(false);
    }
    window.addEventListener('keydown', close);
    document.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('keydown', close);
      document.removeEventListener('pointerdown', outside);
    };
  }, [moreOpen]);
  const [pendingOrdersPrefillIntent, setPendingOrdersPrefillIntent] =
    useState<OrdersPrefillIntent | null>(null);
  const [pendingWhatsAppOpenIntent, setPendingWhatsAppOpenIntent] =
    useState<WhatsAppOpenIntent | null>(null);
  const [whatsappFocusConversationId, setWhatsAppFocusConversationId] = useState<string | null>(
    null,
  );
  const [pendingOrdersBoardFocusId, setPendingOrdersBoardFocusId] = useState<OrderId | null>(null);
  const [menuLayoutExitController, setMenuLayoutExitController] =
    useState<MenuLayoutExitController>(CLOSED_MENU_LAYOUT_EXIT_CONTROLLER);
  const [purchaseExitController, setPurchaseExitController] = useState<MenuLayoutExitController>(
    CLOSED_MENU_LAYOUT_EXIT_CONTROLLER,
  );
  const [expenseExitController, setExpenseExitController] = useState<MenuLayoutExitController>(
    CLOSED_MENU_LAYOUT_EXIT_CONTROLLER,
  );
  const [discardMenuChangesOpen, setDiscardMenuChangesOpen] = useState(false);
  const [discardContext, setDiscardContext] = useState<'menu' | 'purchase' | 'expense'>('menu');
  const pendingDiscardRef = useRef<(() => void) | null>(null);
  const pendingProtectedActionRef = useRef<(() => void) | null>(null);
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const preferencesClient = useMemo(() => createWorkerUiPreferencesClient(), []);
  const whatsappController = useMemo(
    () =>
      new WhatsAppInboxController(
        createOperationsWhatsAppClient(),
        createBrowserWhatsAppInboxEnvironment(),
        new WhatsAppMediaComposer(createBrowserWhatsAppMediaComposerEnvironment()),
        { deferInitialConversationSelection: true },
      ),
    [],
  );
  const [whatsappState, setWhatsAppState] = useState(() => whatsappController.getState());
  const whatsappUnreadBadge = formatUnreadBadge(whatsappState.totalUnread);
  const onlineInbox = useOnlineOrderInboxController({ ordersClient, shopId: session.shopId });
  const onlineOrderBadge = formatUnreadBadge(onlineInbox.count ?? 0);
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches,
  );
  const [savedAccentColor, setSavedAccentColor] = useState<SystemAccentColor | null>(null);
  const [previewAccentColor, setPreviewAccentColor] = useState<SystemAccentColor | null>(null);
  const [accentHydrated, setAccentHydrated] = useState(false);
  const [systemColorOpen, setSystemColorOpen] = useState(false);
  const systemColorOpenRef = useRef(false);
  const activeSystemColorWorkerRef = useRef(session.operator.id);
  const [systemColorSaving, setSystemColorSaving] = useState(false);
  const [systemColorSaveError, setSystemColorSaveError] = useState<string | null>(null);

  useEffect(() => {
    setWhatsAppState(whatsappController.getState());
    const unsubscribe = whatsappController.subscribe(setWhatsAppState);
    whatsappController.start();
    const unsubscribeHints = subscribeCanonicalRefresh(session.shopId, 'WHATSAPP', () => {
      if (!document.hidden && navigator.onLine) void whatsappController.refresh();
    });
    return () => {
      unsubscribeHints();
      unsubscribe();
      whatsappController.stop();
    };
  }, [whatsappController, session.shopId]);

  useEffect(() => {
    const update = window.tuxDesktop?.whatsapp.setNotificationViewState({
      focusedConversationId: area === 'WHATSAPP' ? whatsappState.selectedConversationId : null,
    });
    void update?.catch(() => undefined);
  }, [area, whatsappState.selectedConversationId]);

  useEffect(
    () => () => {
      const update = window.tuxDesktop?.whatsapp.setNotificationViewState({
        focusedConversationId: null,
      });
      void update?.catch(() => undefined);
    },
    [],
  );

  useEffect(() => {
    if (theme === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.dataset['theme'] = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Theme preference is non-critical UI state.
    }
  }, [theme]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = (): void => setSystemDark(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (discardMenuChangesOpen) keepEditingRef.current?.focus();
  }, [discardMenuChangesOpen]);

  const effectiveTheme: EffectiveTheme =
    theme === 'dark' || (theme === 'system' && systemDark) ? 'dark' : 'light';

  useEffect(() => {
    activeSystemColorWorkerRef.current = session.operator.id;
    systemColorOpenRef.current = false;
    setSystemColorOpen(false);
    setSystemColorSaving(false);
    setSystemColorSaveError(null);
  }, [session.operator.id]);

  useLayoutEffect(() => {
    let cancelled = false;
    let livePreferenceObserved = false;
    setAccentHydrated(false);
    setSavedAccentColor(null);
    setPreviewAccentColor(null);
    clearSystemAccentPalette(document.documentElement);

    const unsubscribe = preferencesClient.subscribe((preferences) => {
      if (preferences.workerId !== session.operator.id) return;
      livePreferenceObserved = true;
      setSavedAccentColor(preferences.accentColor);
      setAccentHydrated(true);
      if (!systemColorOpenRef.current) {
        setPreviewAccentColor(preferences.accentColor);
      }
    });

    void preferencesClient
      .load()
      .then((preference) => {
        if (cancelled || livePreferenceObserved) return;
        const accentColor = preference?.accentColor ?? null;
        setSavedAccentColor(accentColor);
        setPreviewAccentColor(accentColor);
        setAccentHydrated(true);
      })
      .catch(() => {
        if (cancelled || livePreferenceObserved) return;
        setSavedAccentColor(null);
        setPreviewAccentColor(null);
        setAccentHydrated(true);
      });

    return () => {
      cancelled = true;
      unsubscribe();
      clearSystemAccentPalette(document.documentElement);
    };
  }, [preferencesClient, session.operator.id]);

  useLayoutEffect(() => {
    if (!accentHydrated) return;
    if (previewAccentColor === null) {
      clearSystemAccentPalette(document.documentElement);
      return;
    }
    applySystemAccentPalette(
      document.documentElement,
      deriveSystemAccentPalette(previewAccentColor, effectiveTheme),
    );
  }, [accentHydrated, effectiveTheme, previewAccentColor]);

  async function saveSystemColor(accentColor: SystemAccentColor | null): Promise<void> {
    if (systemColorSaving) return;
    const savingWorkerId = session.operator.id;
    setSystemColorSaving(true);
    setSystemColorSaveError(null);
    try {
      const saved = await preferencesClient.updateAccentColor(accentColor);
      if (activeSystemColorWorkerRef.current !== savingWorkerId) return;
      setSavedAccentColor(saved.accentColor);
      setPreviewAccentColor(saved.accentColor);
      systemColorOpenRef.current = false;
      setSystemColorOpen(false);
    } catch {
      if (activeSystemColorWorkerRef.current !== savingWorkerId) return;
      setSystemColorSaveError('Could not save system color. Try again.');
    } finally {
      if (activeSystemColorWorkerRef.current === savingWorkerId) {
        setSystemColorSaving(false);
      }
    }
  }

  function requestProtectedTransition(action: () => void): void {
    const guard =
      area === 'PURCHASES'
        ? purchaseExitController
        : area === 'EXPENSES'
          ? expenseExitController
          : menuLayoutExitController;
    const decision = decideProtectedTransition(guard.state);
    if (decision === 'RUN') {
      action();
      return;
    }
    if (decision === 'BLOCK') return;
    pendingProtectedActionRef.current = action;
    pendingDiscardRef.current = guard.discard;
    setDiscardContext(area === 'PURCHASES' ? 'purchase' : area === 'EXPENSES' ? 'expense' : 'menu');
    setMenuOpen(false);
    setDiscardMenuChangesOpen(true);
  }

  function keepEditing(): void {
    pendingProtectedActionRef.current = null;
    pendingDiscardRef.current = null;
    setDiscardMenuChangesOpen(false);
  }

  function discardMenuChangesAndContinue(): void {
    const action = pendingProtectedActionRef.current;
    pendingProtectedActionRef.current = null;
    pendingDiscardRef.current?.();
    pendingDiscardRef.current = null;
    setDiscardMenuChangesOpen(false);
    action?.();
  }

  useEffect(() => {
    if (area === 'WHATSAPP') {
      whatsappController.onAreaSelected();
    }
  }, [area, whatsappController]);

  useEffect(() => {
    if (area !== 'WHATSAPP' || pendingWhatsAppOpenIntent === null) return;
    const conversation = whatsappState.snapshot?.conversations.find(
      (candidate) => candidate.normalizedPhone === pendingWhatsAppOpenIntent.normalizedPhone,
    );
    if (conversation === undefined) return;
    void whatsappController.selectConversation(conversation.id);
    setWhatsAppFocusConversationId(conversation.id);
    setPendingWhatsAppOpenIntent(null);
  }, [area, pendingWhatsAppOpenIntent, whatsappController, whatsappState.snapshot]);

  function ordersPrefillFromWhatsApp(context: WhatsAppCustomerOrderContext): OrdersCustomerPrefill {
    return {
      normalizedPhone: context.customer.normalizedPhone,
      displayPhone: context.customer.displayPhone,
      customerName: context.customer.customerName,
      address: context.customer.address,
      zoneId: context.customer.zoneId,
    };
  }

  // Reserve exactly the real bottom navigation height, including reflow under
  // enlarged system text. Hidden checkout navigation does not change the reserve.
  useLayoutEffect(() => {
    if (!accentHydrated) return;
    const nav = navRef.current;
    const shell = shellRef.current;
    if (!nav || !shell) return;
    const measure = () => {
      const height = nav.getBoundingClientRect().height;
      if (height > 0)
        shell.style.setProperty('--ops-measured-nav-height', `${Math.ceil(height)}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    return () => {
      observer.disconnect();
      shell.style.removeProperty('--ops-measured-nav-height');
    };
  }, [accentHydrated]);

  if (!accentHydrated) {
    return (
      <main
        className="operations-accent-loading"
        aria-busy="true"
        aria-label="Loading worker preferences"
      />
    );
  }

  return (
    <div className="operations-shell" data-operations-area={area} ref={shellRef}>
      <header className="operations-header">
        <div className="operations-brand-slot">
          <Brand />
          {['EXPENSES', 'PURCHASES', 'BULK_STOCK'].includes(area) ? (
            <button
              type="button"
              className="operations-more-back"
              aria-label="Back to More"
              aria-expanded={moreOpen}
              aria-controls="operations-more-destinations"
              onClick={() => setMoreOpen((open) => !open)}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="m15 6-6 6 6 6"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>{' '}
              More
            </button>
          ) : null}
        </div>
        <nav className="operations-nav" aria-label="Operations" ref={navRef}>
          <button
            type="button"
            className={area === 'ORDERS' ? 'nav-item nav-item-active' : 'nav-item'}
            aria-current={area === 'ORDERS' ? 'page' : undefined}
            onClick={() => {
              setMoreOpen(false);
              if (area === 'PURCHASES' || area === 'EXPENSES')
                requestProtectedTransition(() => setArea('ORDERS'));
              else setArea('ORDERS');
            }}
          >
            <OrdersNavIcon className="mobile-nav-icon" />
            <span className="operations-nav-label">Orders</span>
          </button>
          <button
            type="button"
            className={area === 'ORDERS_BOARD' ? 'nav-item nav-item-active' : 'nav-item'}
            aria-label="Orders Board"
            aria-description={
              onlineInbox.count && onlineInbox.count > 0
                ? `${onlineInbox.count} incoming online orders waiting${onlineInbox.snapshot.syncState === 'SYNCED' ? '' : ' (saved count)'}`
                : undefined
            }
            aria-current={area === 'ORDERS_BOARD' ? 'page' : undefined}
            onClick={() => {
              setMoreOpen(false);
              requestProtectedTransition(() => setArea('ORDERS_BOARD'));
            }}
          >
            <BoardNavIcon className="mobile-nav-icon" />
            <span className="desktop-board-label">Orders Board</span>
            <span className="mobile-board-label" aria-hidden="true">
              Board
            </span>
            {onlineOrderBadge !== null && (
              <span className="nav-unread-badge" aria-hidden="true">
                {onlineOrderBadge}
              </span>
            )}
          </button>
          <button
            type="button"
            className={area === 'WHATSAPP' ? 'nav-item nav-item-active' : 'nav-item'}
            aria-label="WhatsApp"
            aria-description={
              whatsappUnreadBadge === null
                ? undefined
                : `${whatsappState.totalUnread} unread WhatsApp messages`
            }
            aria-current={area === 'WHATSAPP' ? 'page' : undefined}
            onClick={() =>
              requestProtectedTransition(() => {
                setMoreOpen(false);
                setWhatsAppFocusConversationId(null);
                setArea('WHATSAPP');
              })
            }
          >
            <MessageIcon className="mobile-nav-icon" />
            <span className="operations-nav-label">
              Whats
              <wbr />
              App
            </span>
            {whatsappUnreadBadge === null ? null : (
              <span
                className="nav-unread-badge"
                aria-label={`${whatsappState.totalUnread} unread WhatsApp messages`}
              >
                {whatsappUnreadBadge}
              </span>
            )}
          </button>
          <button
            type="button"
            className={`nav-item mobile-more-trigger${['EXPENSES', 'PURCHASES', 'BULK_STOCK'].includes(area) ? ' mobile-more-selected' : ''}`}
            aria-expanded={moreOpen}
            aria-controls="operations-more-destinations"
            onClick={() => setMoreOpen((open) => !open)}
          >
            <MoreNavIcon className="mobile-nav-icon" />{' '}
            <span className="operations-nav-label">More</span>
          </button>
          <div
            className="operations-secondary-nav"
            id="operations-more-destinations"
            data-open={moreOpen}
          >
            <button
              type="button"
              className={area === 'EXPENSES' ? 'nav-item nav-item-active' : 'nav-item'}
              aria-current={area === 'EXPENSES' ? 'page' : undefined}
              onClick={() => {
                setMoreOpen(false);
                requestProtectedTransition(() => setArea('EXPENSES'));
              }}
            >
              Expenses
            </button>
            <button
              type="button"
              className={area === 'PURCHASES' ? 'nav-item nav-item-active' : 'nav-item'}
              aria-current={area === 'PURCHASES' ? 'page' : undefined}
              onClick={() => {
                setMoreOpen(false);
                requestProtectedTransition(() => setArea('PURCHASES'));
              }}
            >
              Purchases
            </button>
            <button
              type="button"
              className={area === 'BULK_STOCK' ? 'nav-item nav-item-active' : 'nav-item'}
              aria-current={area === 'BULK_STOCK' ? 'page' : undefined}
              onClick={() => {
                setMoreOpen(false);
                requestProtectedTransition(() => setArea('BULK_STOCK'));
              }}
            >
              Bulk Stock
            </button>
            <button
              type="button"
              className="nav-item mobile-more-end-day"
              disabled={busy}
              onClick={() => {
                setMoreOpen(false);
                requestProtectedTransition(() => setEndDayOpen(true));
              }}
            >
              End Day
            </button>
          </div>
        </nav>
        <div className="header-actions">
          <StockAlertsIndicator
            key={`${session.shopId}:${session.operator.id}`}
            shopId={session.shopId}
            client={bulkStockClient}
          />
          <SyncStatusIndicator />
          <div className="operator-menu-wrap">
            <button
              className="operator-trigger"
              type="button"
              aria-expanded={menuOpen}
              disabled={busy}
              aria-haspopup="menu"
              onClick={() => setMenuOpen((open) => !open)}
            >
              <UserIcon className="operator-user-icon" />
              <span className="operator-name" dir="auto" title={session.operator.displayName}>
                {session.operator.displayName}
              </span>
              <span aria-hidden="true">▾</span>
            </button>
            {menuOpen ? (
              <div className="operator-menu" role="menu">
                <div className="operator-menu-summary">
                  <strong>{session.operator.displayName}</strong>
                  <span>Shift started: {formatShiftTime(session.businessDayStartedAt)}</span>
                </div>
                <div className="appearance-section">
                  <span className="appearance-label">Appearance</span>
                  <div className="appearance-options" role="group" aria-label="Appearance">
                    {(['system', 'light', 'dark'] as const).map((option) => (
                      <button
                        key={option}
                        type="button"
                        className={
                          theme === option
                            ? 'appearance-option appearance-option-active'
                            : 'appearance-option'
                        }
                        aria-pressed={theme === option}
                        onClick={() => setTheme(option)}
                      >
                        {option === 'system' ? 'System' : option === 'light' ? 'Light' : 'Dark'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="system-color-profile-section">
                  <span className="appearance-label">System color</span>
                  <button
                    type="button"
                    className="system-color-profile-action"
                    onClick={() => {
                      setSystemColorSaveError(null);
                      setPreviewAccentColor(savedAccentColor);
                      setMenuOpen(false);
                      systemColorOpenRef.current = true;
                      setSystemColorOpen(true);
                    }}
                  >
                    <span
                      className="system-color-profile-swatch"
                      style={{ backgroundColor: savedAccentColor ?? DEFAULT_SYSTEM_ACCENT }}
                      aria-hidden="true"
                    />
                    <span>Choose system color</span>
                  </button>
                </div>
                <div className="menu-divider" />
                <button
                  type="button"
                  role="menuitem"
                  disabled={busy}
                  onClick={() =>
                    requestProtectedTransition(() => {
                      setSwitchOpen(true);
                      setMenuOpen(false);
                    })
                  }
                >
                  Switch / Sign in worker
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={busy}
                  onClick={() =>
                    requestProtectedTransition(() => {
                      void onSignOut().then((action) => {
                        if (action === 'END_DAY_REQUIRED') {
                          setMenuOpen(false);
                          setEndDayOpen(true);
                        }
                      });
                    })
                  }
                >
                  {busy ? 'Signing out…' : 'Sign out'}
                </button>
                <div className="menu-divider" />
                <button
                  type="button"
                  role="menuitem"
                  disabled={busy}
                  onClick={() =>
                    requestProtectedTransition(() => {
                      setMenuOpen(false);
                      setEndDayOpen(true);
                    })
                  }
                >
                  End Day
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </header>
      <SyncStatusIndicator compactReviewOnly />

      {recoveryRequired || session.recoveryOnly ? (
        <section
          className="business-day-recovery"
          role="status"
          aria-label="Previous business day requires closing"
        >
          <div>
            <strong>Previous Business Day is still open</strong>
            <p>Finish existing orders and reconcile before recording new activity.</p>
          </div>
          <button
            type="button"
            className="primary-action"
            onClick={() =>
              requestProtectedTransition(() => {
                setMenuOpen(false);
                setEndDayOpen(true);
              })
            }
          >
            End Day
          </button>
        </section>
      ) : null}

      {area === 'ORDERS' ? (
        <OrdersWorkspace
          session={session}
          client={ordersClient}
          prefillIntent={pendingOrdersPrefillIntent}
          onPrefillIntentHandled={() => setPendingOrdersPrefillIntent(null)}
          onMenuLayoutExitControllerChange={setMenuLayoutExitController}
        />
      ) : area === 'ORDERS_BOARD' ? (
        <OrdersBoardWorkspace
          key={boardScope}
          client={ordersBoardClient}
          shopId={session.shopId}
          businessDayId={session.businessDayId}
          cachedSnapshot={boardCache.current.snapshot}
          onSnapshot={(snapshot) => {
            if (boardCache.current.scope === boardScope) boardCache.current.snapshot = snapshot;
          }}
          ordersClient={ordersClient}
          onlineInbox={onlineInbox}
          focusOrderId={pendingOrdersBoardFocusId}
          onFocusOrderHandled={() => setPendingOrdersBoardFocusId(null)}
          onWhatsAppCustomer={({ normalizedPhone, displayPhone }) =>
            requestProtectedTransition(() => {
              setPendingWhatsAppOpenIntent({ source: 'ORDER', normalizedPhone, displayPhone });
              setArea('WHATSAPP');
            })
          }
        />
      ) : area === 'WHATSAPP' ? (
        <WhatsAppWorkspace
          controller={whatsappController}
          state={whatsappState}
          focusConversationId={whatsappFocusConversationId}
          onCreateOrderFromChat={(context) =>
            requestProtectedTransition(() => {
              setPendingOrdersPrefillIntent({
                source: 'WHATSAPP_CHAT',
                requestId: crypto.randomUUID(),
                prefill: ordersPrefillFromWhatsApp(context),
              });
              setArea('ORDERS');
            })
          }
          onViewOrder={(orderId) =>
            requestProtectedTransition(() => {
              setPendingOrdersBoardFocusId(orderId);
              setArea('ORDERS_BOARD');
            })
          }
        />
      ) : area === 'EXPENSES' ? (
        <ExpensesWorkspace
          client={expensesClient}
          onExitControllerChange={setExpenseExitController}
        />
      ) : area === 'PURCHASES' ? (
        <PurchasesWorkspace
          key={`${session.shopId}:${session.operator.id}`}
          client={purchasesClient}
          shopId={session.shopId}
          workerId={session.operator.id}
          workerName={session.operator.displayName}
          onBack={() => requestProtectedTransition(() => setArea('ORDERS'))}
          onExitControllerChange={setPurchaseExitController}
        />
      ) : (
        <BulkStockWorkspace client={bulkStockClient} shopId={session.shopId} />
      )}

      {error === null ? null : (
        <div className="global-error" role="alert">
          {error}
        </div>
      )}

      {endDayOpen ? (
        <EndDayFlow
          client={endDayClient}
          onCancel={() => setEndDayOpen(false)}
          onReturnToOrders={() => {
            setArea('ORDERS');
            setEndDayOpen(false);
          }}
          onReturnToBoard={() => {
            setArea('ORDERS_BOARD');
            setEndDayOpen(false);
          }}
          onClosed={async () => {
            setEndDayOpen(false);
            await onBusinessDayClosed();
          }}
        />
      ) : null}

      {systemColorOpen ? (
        <SystemColorPickerDialog
          savedAccentColor={savedAccentColor}
          defaultPreviewColor={DEFAULT_SYSTEM_ACCENT}
          saving={systemColorSaving}
          saveError={systemColorSaveError}
          onPreview={setPreviewAccentColor}
          onSave={saveSystemColor}
          onCancel={() => {
            systemColorOpenRef.current = false;
            setSystemColorOpen(false);
          }}
        />
      ) : null}

      {switchOpen ? (
        <div className="modal-backdrop" role="presentation">
          <section
            className="switch-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="switch-title"
          >
            <div className="dialog-heading">
              <div>
                <p className="eyebrow">Current operator</p>
                <h2 id="switch-title">Switch worker</h2>
              </div>
              <button
                type="button"
                className="quiet-action"
                disabled={busy}
                onClick={() => setSwitchOpen(false)}
              >
                Cancel
              </button>
            </div>
            <PinForm
              purpose="SIGN_IN"
              busy={busy}
              error={error}
              onSubmit={async (pin) => {
                const switched = await onSwitch(pin);
                if (switched) setSwitchOpen(false);
              }}
            />
          </section>
        </div>
      ) : null}

      {discardMenuChangesOpen ? (
        <div className="modal-backdrop" role="presentation">
          <section
            className="switch-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="discard-menu-changes-title"
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              keepEditing();
            }}
          >
            <div className="dialog-heading">
              <div>
                <p className="eyebrow">
                  {discardContext === 'purchase'
                    ? 'New purchase'
                    : discardContext === 'expense'
                      ? 'Expense'
                      : 'Menu Edit'}
                </p>
                <h2 id="discard-menu-changes-title">
                  {discardContext === 'purchase'
                    ? 'Discard unsaved purchase?'
                    : discardContext === 'expense'
                      ? 'Discard unsaved expense?'
                      : 'Discard menu changes?'}
                </h2>
              </div>
            </div>
            <p>
              {discardContext === 'purchase'
                ? 'No inventory or payment has been recorded. Your unsaved purchase will be lost.'
                : discardContext === 'expense'
                  ? 'Your unsubmitted expense changes will be lost.'
                  : 'Your unsaved menu layout changes will be lost.'}
            </p>
            <div className="drawer-footer">
              <button
                ref={keepEditingRef}
                type="button"
                className="secondary-action"
                onClick={keepEditing}
              >
                Keep editing
              </button>
              <button
                type="button"
                className="primary-action"
                onClick={discardMenuChangesAndContinue}
              >
                Discard changes
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}

export function App({ initialAuthenticatedSession, initialResumedSession }: AppProps = {}) {
  const client = useMemo(() => createOperationsSessionClient(), []);
  const ordersClient = useMemo(() => createOperationsOrdersClient(), []);
  const ordersBoardClient = useMemo(() => createOperationsOrdersBoardClient(), []);
  const expensesClient = useMemo(() => createOperationsExpensesClient(), []);
  const bulkStockClient = useMemo(() => createOperationsBulkStockClient(), []);
  const purchasesClient = useMemo(() => createOperationsPurchasesClient(), []);
  const endDayClient = useMemo(() => createOperationsEndDayClient(), []);
  const initialGreeting = useMemo(() => {
    if (initialAuthenticatedSession === undefined) return null;
    const copy = chooseWelcomeCopy({ previousLine: null, previousButton: null });
    return { kind: 'GREETING' as const, session: initialAuthenticatedSession, copy };
  }, [initialAuthenticatedSession]);
  const previousWelcomeCopy = useRef<WelcomeCopy | null>(initialGreeting?.copy ?? null);
  const [screen, setScreen] = useState<ScreenState>(
    () =>
      (initialAuthenticatedSession &&
      (initialAuthenticatedSession.existingDay ||
        initialAuthenticatedSession.recoveryOnly ||
        businessDayRequiresRecovery(
          initialAuthenticatedSession.businessDayStartedAt,
          new Date().toISOString(),
        ))
        ? { kind: 'DAY_CHOICE', session: initialAuthenticatedSession }
        : initialGreeting) ??
      (initialResumedSession
        ? { kind: 'DAY_CHOICE', session: initialResumedSession }
        : { kind: 'LOADING' }),
  );
  const [, setDayChoiceClock] = useState(0);
  useEffect(() => {
    if (screen.kind !== 'DAY_CHOICE') return;
    const refresh = () => setDayChoiceClock(Date.now());
    const timer = window.setInterval(refresh, 1000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [screen.kind]);
  const [busy, setBusy] = useState(false);
  const sessionActionInFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const syncSnapshot = useSyncExternalStore(
    syncStatusStore.subscribe,
    syncStatusStore.getSnapshot,
    syncStatusStore.getSnapshot,
  );
  useEffect(() => {
    const conflict = syncSnapshot.lastError;
    if (
      (conflict?.startsWith('Canonical Business Day ') && conflict.includes(' remains OPEN.')) ||
      conflict?.startsWith('End Day financial snapshot changed') ||
      conflict?.startsWith('End Day purchase totals changed')
    ) {
      setError(conflict);
      setScreen({ kind: 'LOADING' });
    }
  }, [syncSnapshot.lastError]);

  useEffect(() => {
    const desktopSync = window.tuxDesktop?.sync;
    if (desktopSync === undefined) return;
    return connectDesktopSyncStatus(desktopSync);
  }, []);

  useEffect(() => {
    if (initialAuthenticatedSession !== undefined || initialResumedSession !== undefined) return;
    let cancelled = false;
    void client.getState().then((result) => {
      if (cancelled) return;
      if (result.ok)
        setScreen(
          result.value.status === 'ACTIVE'
            ? { kind: 'DAY_CHOICE', session: result.value }
            : { kind: 'SESSION', session: result.value },
        );
      else setError(result.error.message);
    });
    return () => {
      cancelled = true;
    };
  }, [client, initialAuthenticatedSession, initialResumedSession]);

  async function applyPin(pin: string): Promise<boolean> {
    if (sessionActionInFlight.current) return false;
    sessionActionInFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await client.submitPin(pin);
      if (!result.ok) {
        setError(result.error.message);
        return false;
      }
      if (result.value.status === 'ACTIVE') {
        const active = result.value;
        if (
          active.recoveryOnly ||
          businessDayRequiresRecovery(active.businessDayStartedAt, new Date().toISOString()) ||
          (active.existingDay && screen.kind === 'SESSION' && screen.session.status !== 'ACTIVE')
        ) {
          setScreen({ kind: 'DAY_CHOICE', session: active });
          return true;
        }
        const copy = chooseWelcomeCopy({
          previousLine: previousWelcomeCopy.current?.line ?? null,
          previousButton: previousWelcomeCopy.current?.button ?? null,
        });
        previousWelcomeCopy.current = copy;
        setScreen({ kind: 'GREETING', session: active, copy });
        return true;
      }
      setScreen({ kind: 'SESSION', session: result.value });
      return true;
    } catch {
      setError('Sign-in is temporarily unavailable. Try again.');
      return false;
    } finally {
      sessionActionInFlight.current = false;
      setBusy(false);
    }
  }

  async function signOut(): Promise<'END_DAY_REQUIRED' | 'DONE'> {
    if (sessionActionInFlight.current) return 'DONE';
    sessionActionInFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      if ((await client.shouldCloseDayOnSignOut?.()) ?? true) return 'END_DAY_REQUIRED';
      const result = await client.signOut();
      if (!result.ok) {
        setError(result.error.message);
        return 'DONE';
      }
      presentSessionExit(result.value);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Worker session status is unavailable.');
    } finally {
      sessionActionInFlight.current = false;
      setBusy(false);
    }
    return 'DONE';
  }

  function presentSessionExit(session: OperationsSessionState): void {
    setScreen({ kind: 'SESSION', session });
  }

  async function refreshAfterEndDay(): Promise<void> {
    setBusy(true);
    setError(null);
    const result = await client.getState();
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    presentSessionExit(result.value);
  }

  if (screen.kind === 'LOADING')
    return error === null ? (
      <main className="loading-shell" aria-label="Loading TUX Operations" />
    ) : (
      <main className="entry-shell">
        <section className="entry-card">
          <Brand />
          <h1>Business Day needs attention</h1>
          <p role="alert" className="form-error">
            {error}
          </p>
          <p>Local orders and pending events have been preserved.</p>
          <button type="button" className="primary-action" onClick={() => window.location.reload()}>
            Retry connection
          </button>
        </section>
      </main>
    );
  if (screen.kind === 'DAY_CHOICE') {
    const active = screen.session;
    const overdue = businessDayRequiresRecovery(
      active.businessDayStartedAt,
      new Date().toISOString(),
    );
    const mustClose = overdue || active.recoveryOnly === true;
    return (
      <main className="entry-shell">
        <section className="entry-card">
          <Brand />
          <h1>
            {overdue
              ? 'Previous day is still open'
              : mustClose
                ? 'Day needs closing'
                : 'Business Day is open'}
          </h1>
          <p>
            Started{' '}
            {new Intl.DateTimeFormat(undefined, {
              timeZone: 'Africa/Cairo',
              dateStyle: 'medium',
              timeStyle: 'short',
            }).format(new Date(active.businessDayStartedAt))}{' '}
            (Cairo)
          </p>
          {mustClose ? (
            <p role="status">
              {active.recoveryOnly
                ? 'Reconcile and close this day before starting a new one. New orders cannot be recorded yet.'
                : 'Finish existing orders and reconcile before starting a new day. New orders cannot be recorded yet.'}
            </p>
          ) : null}
          {!mustClose ? (
            <button
              className="primary-action"
              type="button"
              onClick={() =>
                setScreen({
                  kind: 'SESSION',
                  session: active,
                  openEndDay: businessDayRequiresRecovery(
                    active.businessDayStartedAt,
                    new Date().toISOString(),
                  ),
                })
              }
            >
              Continue existing day
            </button>
          ) : null}
          <button
            className="primary-action"
            type="button"
            onClick={() => setScreen({ kind: 'SESSION', session: active, openEndDay: true })}
          >
            {overdue
              ? 'End previous day & start new day'
              : mustClose
                ? 'End existing day & start new day'
                : 'Create new day'}
          </button>
          {!mustClose ? (
            <p>To create a new day, close and reconcile the existing one first.</p>
          ) : null}
        </section>
      </main>
    );
  }
  if (screen.kind === 'GREETING') {
    const active = screen.session;
    return (
      <GreetingScreen
        session={active}
        copy={screen.copy}
        onContinue={() =>
          setScreen(
            active.recoveryOnly ||
              businessDayRequiresRecovery(active.businessDayStartedAt, new Date().toISOString())
              ? { kind: 'DAY_CHOICE', session: active }
              : { kind: 'SESSION', session: active },
          )
        }
      />
    );
  }
  if (screen.session.status === 'CONFIGURATION_REQUIRED') {
    if (window.tuxDesktop === undefined) {
      return (
        <main className="entry-shell">
          <section className="entry-card" aria-labelledby="browser-sign-in-retry-title">
            <Brand />
            <h1 id="browser-sign-in-retry-title">TUX Operations</h1>
            <p className="entry-state">Sign-in unavailable</p>
            <p className="configuration-note" role="alert">
              Your session could not be loaded. Sign in again.
            </p>
            <button
              className="primary-action"
              type="button"
              onClick={() => window.location.reload()}
            >
              Try Again
            </button>
          </section>
        </main>
      );
    }
    return (
      <main className="entry-shell">
        <section className="entry-card" aria-labelledby="desktop-entry-title">
          <Brand />
          <h1 id="desktop-entry-title">TUX Operations</h1>
          <PinForm
            purpose="SIGN_IN"
            busy={busy}
            error={error}
            onSubmit={async (pin) => {
              await applyPin(pin);
            }}
          />
        </section>
      </main>
    );
  }
  if (screen.session.status === 'NO_ACTIVE_DAY' || screen.session.status === 'SIGN_IN_REQUIRED') {
    return (
      <EntryScreen
        session={screen.session}
        busy={busy}
        error={error}
        onPin={async (pin) => {
          void (await applyPin(pin));
        }}
      />
    );
  }
  return (
    <ActiveShell
      session={screen.session}
      ordersClient={ordersClient}
      ordersBoardClient={ordersBoardClient}
      expensesClient={expensesClient}
      bulkStockClient={bulkStockClient}
      purchasesClient={purchasesClient}
      endDayClient={endDayClient}
      busy={busy}
      error={error}
      onSwitch={applyPin}
      onSignOut={signOut}
      onBusinessDayClosed={refreshAfterEndDay}
      openEndDay={screen.openEndDay ?? false}
    />
  );
}
