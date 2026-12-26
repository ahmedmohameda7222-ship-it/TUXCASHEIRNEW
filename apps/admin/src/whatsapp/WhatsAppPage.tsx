import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { EmptyState } from '../components/feedback/AdminStates';
import { PageScaffold } from '../components/layout/PageScaffold';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import { detailIdFromPath } from '../components/layout/detailRoute';
import { useShopScope } from '../shops/ShopScopeProvider';
import { QuickReplyManager } from './QuickReplyManager';
import { WhatsAppConnection } from './WhatsAppConnection';
import { WhatsAppConversation, WhatsAppInbox, WHATSAPP_CONVERSATIONS } from './WhatsAppInbox';
import './whatsapp.css';

function WhatsAppWorkspace({
  shopId,
  selectedId,
  canManage,
}: {
  shopId: string;
  selectedId: string | null;
  canManage: boolean;
}) {
  const [, navigate] = useLocation();
  const [quickRepliesOpen, setQuickRepliesOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const previousSelection = useRef<string | null>(selectedId);
  useEffect(() => {
    if (!selectedId && previousSelection.current) {
      const previous = previousSelection.current;
      Array.from(
        listRef.current?.querySelectorAll<HTMLAnchorElement>('[data-conversation-id]') ?? [],
      )
        .find((element) => element.dataset['conversationId'] === previous)
        ?.focus({ preventScroll: true });
    }
    previousSelection.current = selectedId;
  }, [selectedId]);

  return (
    <ResponsiveMasterDetail
      className="admin-whatsapp-master-detail"
      listLabel="Conversations"
      detailLabel="Conversation"
      detailActive={selectedId !== null}
      activeTabId={selectedId}
      backHref="/whatsapp"
      onClosePanel={() => navigate('/whatsapp')}
      list={
        <div ref={listRef} className="admin-wa-workspace">
          <WhatsAppConnection shopId={shopId} canManage={canManage} />
          <WhatsAppInbox shopId={shopId} selectedId={selectedId} />
          {canManage ? (
            <section className="admin-wa-quick-panel" aria-label="Reply shortcuts">
              <button
                type="button"
                className="admin-secondary-button"
                onClick={() => setQuickRepliesOpen(!quickRepliesOpen)}
                aria-expanded={quickRepliesOpen}
                aria-controls="whatsapp-quick-replies"
              >
                Quick replies
              </button>
              <span>Optional saved text for workers.</span>
              {quickRepliesOpen ? (
                <div id="whatsapp-quick-replies" className="admin-wa-quick-panel__content">
                  <QuickReplyManager shopId={shopId} />
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      }
      detail={
        selectedId ? (
          <WhatsAppConversation key={selectedId} shopId={shopId} id={selectedId} />
        ) : null
      }
    />
  );
}

export function WhatsAppPage() {
  const { scope, principal } = useShopScope();
  const [location, navigate] = useLocation();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const key = `${principal.businessId}:${principal.employeeId}:${shopId ?? 'no-shop'}`;
  const previousScope = useRef(key);
  const changedScope = previousScope.current !== key;
  const routeId = detailIdFromPath(location, WHATSAPP_CONVERSATIONS);
  const selectedId = changedScope ? null : routeId;
  const canManage = principal.role === 'OWNER' && principal.permissions.includes('whatsapp.manage');

  useEffect(() => {
    if (previousScope.current !== key) {
      previousScope.current = key;
      if (routeId) navigate('/whatsapp', { replace: true });
    }
  }, [key, routeId, navigate]);

  return (
    <PageScaffold title="WhatsApp" className="admin-whatsapp-page">
      {shopId ? (
        <WhatsAppWorkspace
          key={key}
          shopId={shopId}
          selectedId={selectedId}
          canManage={canManage}
        />
      ) : (
        <EmptyState title="Select a shop" description="Choose a shop to see its WhatsApp inbox." />
      )}
    </PageScaffold>
  );
}
