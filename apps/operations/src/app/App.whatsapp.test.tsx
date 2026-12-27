import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8');
const activeShellStart = source.indexOf('function ActiveShell(');
const appStart = source.indexOf('export function App(');
const activeShellSource = source.slice(activeShellStart, appStart);

function count(text: string, value: string): number {
  return text.split(value).length - 1;
}

function indexOrFail(text: string, value: string): number {
  const index = text.indexOf(value);
  expect(index, `Expected ${value} in App.tsx`).toBeGreaterThanOrEqual(0);
  return index;
}

describe('Operations WhatsApp ACTIVE-shell integration', () => {
  it('adds WHATSAPP to OperationsArea and preserves the exact visual navigation order', () => {
    const declaredArea = source.slice(
      source.indexOf('type OperationsArea ='),
      source.indexOf(';', source.indexOf('type OperationsArea =')),
    );
    expect(declaredArea.match(/'[^']+'/g)).toEqual([
      "'ORDERS'",
      "'ORDERS_BOARD'",
      "'WHATSAPP'",
      "'EXPENSES'",
      "'BULK_STOCK'",
      "'PURCHASES'",
    ]);

    const nav = activeShellSource.slice(
      activeShellSource.indexOf('<nav className="operations-nav"'),
      activeShellSource.indexOf('</nav>'),
    );
    const labels = ['ORDERS', 'ORDERS_BOARD', 'WHATSAPP', 'EXPENSES', 'PURCHASES', 'BULK_STOCK'];
    const positions = labels.map((label) => indexOrFail(nav, `setArea('${label}')`));
    expect(nav).toContain('aria-controls="operations-more-destinations"');
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
  });

  it('routes WhatsApp navigation through the existing protected transition guard', () => {
    const selectionIndex = indexOrFail(activeShellSource, "setArea('WHATSAPP')");
    const surrounding = activeShellSource.slice(
      Math.max(0, selectionIndex - 260),
      selectionIndex + 180,
    );

    expect(surrounding).toContain('requestProtectedTransition');
    expect(surrounding).toContain("setArea('WHATSAPP')");
    expect(source).not.toContain('requestWhatsAppProtectedTransition');
  });

  it('creates exactly one public WhatsApp client and one controller per ACTIVE shell', () => {
    expect(activeShellSource).toContain('createOperationsWhatsAppClient()');
    expect(activeShellSource).toContain('new WhatsAppInboxController(');
    expect(activeShellSource).toContain('createBrowserWhatsAppInboxEnvironment()');
    expect(count(activeShellSource, 'createOperationsWhatsAppClient()')).toBe(1);
    expect(count(activeShellSource, 'new WhatsAppInboxController(')).toBe(1);
    expect(count(activeShellSource, 'createBrowserWhatsAppInboxEnvironment()')).toBe(1);

    const outsideActiveShell = source.slice(0, activeShellStart) + source.slice(appStart);
    expect(outsideActiveShell).not.toContain('createOperationsWhatsAppClient()');
    expect(outsideActiveShell).not.toContain('new WhatsAppInboxController(');
  });

  it('subscribes once, starts for ACTIVE-shell lifetime, and stops on cleanup', () => {
    expect(activeShellSource).toContain('whatsappController.subscribe(setWhatsAppState)');
    expect(activeShellSource).toContain('whatsappController.start()');
    expect(activeShellSource).toContain('whatsappController.stop()');
    expect(count(activeShellSource, 'whatsappController.subscribe(')).toBe(1);
    expect(count(activeShellSource, 'whatsappController.start()')).toBe(1);
    expect(count(activeShellSource, 'whatsappController.stop()')).toBe(1);
  });

  it('calls onAreaSelected from an effect only when WhatsApp becomes selected', () => {
    const effectIndex = indexOrFail(activeShellSource, "if (area === 'WHATSAPP')");
    const effectSource = activeShellSource.slice(Math.max(0, effectIndex - 200), effectIndex + 300);

    expect(effectSource).toContain('useEffect');
    expect(effectSource).toContain('whatsappController.onAreaSelected()');
    expect(count(activeShellSource, 'whatsappController.onAreaSelected()')).toBe(1);
  });

  it('uses shared controller state for the nav unread badge even outside the WhatsApp area', () => {
    expect(activeShellSource).toContain('formatUnreadBadge(whatsappState.totalUnread)');
    expect(activeShellSource).toContain('nav-unread-badge');
    expect(activeShellSource).toContain('whatsappUnreadBadge');
    expect(count(activeShellSource, 'loadInbox(')).toBe(0);
  });

  it('renders WhatsAppWorkspace only for the selected WHATSAPP area', () => {
    expect(activeShellSource).toContain("area === 'WHATSAPP'");
    expect(activeShellSource).toContain('<WhatsAppWorkspace');
    expect(activeShellSource).toContain('controller={whatsappController}');
    expect(activeShellSource).toContain('state={whatsappState}');
  });

  it('keeps WhatsApp entirely inside ACTIVE shell and leaves non-active session rendering independent', () => {
    expect(activeShellStart).toBeGreaterThanOrEqual(0);
    expect(appStart).toBeGreaterThan(activeShellStart);

    const outerAppSource = source.slice(appStart);
    expect(outerAppSource).not.toContain('<WhatsAppWorkspace');
    expect(outerAppSource).not.toContain('WhatsAppInboxController');
    expect(outerAppSource).toContain("screen.session.status === 'CONFIGURATION_REQUIRED'");
    expect(outerAppSource).toContain("screen.session.status === 'NO_ACTIVE_DAY'");
    expect(outerAppSource).toContain("screen.session.status === 'SIGN_IN_REQUIRED'");
    expect(outerAppSource).toContain('<ActiveShell');
  });
});

describe('Task 8E typed internal WhatsApp/Orders navigation', () => {
  it('defines app-owned typed intents and wires WhatsApp context actions through protected transitions', () => {
    expect(source).toContain('interface OrdersPrefillIntent');
    expect(source).toContain("readonly source: 'WHATSAPP_CHAT'");
    expect(source).toContain('interface WhatsAppOpenIntent');
    expect(source).toContain("readonly source: 'ORDER'");
    expect(activeShellSource).toContain('pendingOrdersPrefillIntent');
    expect(activeShellSource).toContain('pendingWhatsAppOpenIntent');
    expect(activeShellSource).toContain('onCreateOrderFromChat');
    expect(activeShellSource).toContain('onViewOrder');
    expect(activeShellSource).toContain('onWhatsAppCustomer');
    expect(activeShellSource).toContain('requestProtectedTransition');
  });

  it('never routes Task 8E messaging through external WhatsApp surfaces', () => {
    expect(source).not.toContain('wa.me');
    expect(source).not.toContain('web.whatsapp.com');
    expect(source).not.toContain('WhatsApp Desktop');
    expect(source).not.toContain('window.open(');
  });
});

describe('Task 9D media composer composition', () => {
  it('injects exactly one browser media composer into the ACTIVE-shell WhatsApp controller', () => {
    expect(source).toContain('WhatsAppMediaComposer');
    expect(source).toContain('createBrowserWhatsAppMediaComposerEnvironment');
    expect(activeShellSource).toContain(
      'new WhatsAppMediaComposer(createBrowserWhatsAppMediaComposerEnvironment())',
    );
    expect(count(activeShellSource, 'new WhatsAppMediaComposer(')).toBe(1);
    expect(count(activeShellSource, 'createBrowserWhatsAppMediaComposerEnvironment()')).toBe(1);
  });
});
