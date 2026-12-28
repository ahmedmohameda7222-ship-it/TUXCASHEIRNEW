import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@tux/ui/tokens.css';
import '../../../packages/ui/src/workspace-typography.css';
import './styles/global.css';
import './styles/orders.css';
import './styles/orders-board.css';
import './styles/expenses.css';
import './styles/bulk-stock.css';
import './styles/end-day.css';
import './styles/premium.css';
import './styles/brand.css';
import './styles/responsive-safe-area.css';
import './styles/menu-layout-editor.css';
import './styles/final-pos-corrections.css';
import './styles/menu-edit-stability.css';
import './styles/system-color-picker.css';
import './styles/acceptance-shell.css';
import './styles/managed-operations-stage.css';
import '../../../packages/ui/src/mobile-safe-area.css';
import { BrowserBootstrapGate } from './app/BrowserBootstrapGate';
import { ManagedOperationsStage, managedStageAllowed } from './app/ManagedOperationsStage';

const rootElement = document.getElementById('root');

if (rootElement === null) {
  throw new Error('TUX Operations root element was not found.');
}

createRoot(rootElement).render(
  <StrictMode>
    {managedStageAllowed(
      import.meta.env.MODE,
      window.location.hostname,
      import.meta.env.VITE_TUX_MANAGED_OPERATIONS_STAGE,
    ) ? (
      <ManagedOperationsStage />
    ) : (
      <BrowserBootstrapGate />
    )}
  </StrictMode>,
);
