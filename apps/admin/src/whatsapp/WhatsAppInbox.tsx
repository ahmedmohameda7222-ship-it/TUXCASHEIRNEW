import type {
  WhatsAppAdminMessage,
  WhatsAppAdminConversationSummary,
  WhatsAppAdminResponse,
} from '@tux/admin-contracts';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { ChevronRight, RefreshCw, Search } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { detailPath } from '../components/layout/detailRoute';
import { useShopScope } from '../shops/ShopScopeProvider';
import { useWhatsAppConversation, useWhatsAppConversations } from './useWhatsApp';

export const WHATSAPP_CONVERSATIONS = '/whatsapp/conversations';
const formatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Africa/Cairo',
});
function formatTime(value: string | null): string {
  if (!value) return 'No messages yet';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Time unavailable' : formatter.format(date);
}

function displayName(row: WhatsAppAdminConversationSummary) {
  return row.displayName.trim() || 'WhatsApp customer';
}

function initials(name: string) {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => Array.from(part)[0] ?? '')
      .join('')
      .toLocaleUpperCase() || 'W'
  );
}

export function WhatsAppInbox({
  shopId,
  selectedId,
  quickReplies,
}: {
  shopId: string;
  selectedId: string | null;
  quickReplies?: { open: boolean; toggle(): void; content: ReactNode } | undefined;
}) {
  const query = useWhatsAppConversations(shopId);
  const { principal } = useShopScope();
  const client = useQueryClient();
  const namespace = `${principal.businessId}:${principal.employeeId}`;
  // The list contract does not expose a preview. Reuse an already-authorized,
  // explicitly opened conversation only when its latest timestamp matches this
  // summary; do not make extra per-row requests or display stale text.
  const previewFor = (row: WhatsAppAdminConversationSummary) => {
    if (!row.lastMessageAt) return null;
    const expected = Date.parse(row.lastMessageAt);
    if (!Number.isFinite(expected)) return null;
    const data = client.getQueryData<
      InfiniteData<Extract<WhatsAppAdminResponse, { view: 'conversation' }>>
    >(['admin', 'whatsapp', shopId, namespace, 'conversation', row.id]);
    const pages = data?.pages;
    const first = pages?.[0];
    if (!first || !pages || pages.some((page) => page.conversation.id !== row.id)) return null;
    if (
      !first.conversation.lastMessageAt ||
      Date.parse(first.conversation.lastMessageAt) !== expected
    )
      return null;
    const messages = pages.flatMap((page) => page.messages);
    const matching = messages.filter((message) => Date.parse(message.createdAt) === expected);
    // The summary identifies a time, not a message. Equal timestamps, newer
    // cached history, or an unfinished page boundary without an older message
    // are not enough to prove one latest message. Prefer the masked phone.
    if (
      matching.length !== 1 ||
      messages.some((message) => {
        const time = Date.parse(message.createdAt);
        return !Number.isFinite(time) || time > expected;
      })
    )
      return null;
    if (
      pages.at(-1)?.nextCursor &&
      !messages.some((message) => Date.parse(message.createdAt) < expected)
    )
      return null;
    const exact = matching[0]!;
    return exact.text?.trim() || (exact.kind === 'TEXT' ? null : kindLabels[exact.kind]);
  };
  const [search, setSearch] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const rows = useMemo(() => {
    const unique = new Map<string, WhatsAppAdminConversationSummary>();
    for (const page of query.data?.pages ?? [])
      for (const row of page.rows) if (!unique.has(row.id)) unique.set(row.id, row);
    return [...unique.values()];
  }, [query.data]);
  const term = search.trim().toLocaleLowerCase();
  const visible = rows.filter(
    (row) =>
      (!unreadOnly || row.unreadCount > 0) &&
      (!term || `${displayName(row)} ${row.maskedPhone}`.toLocaleLowerCase().includes(term)),
  );
  const filtered = Boolean(term || unreadOnly);

  return (
    <section className="admin-wa-inbox" aria-label="Conversation directory">
      <header className="admin-wa-inbox__header">
        <div>
          <h2>Conversations</h2>
          <p>Workers reply in Operations. This inbox is read-only.</p>
        </div>
        <div className="admin-wa-inbox__actions">
          {quickReplies ? (
            <button
              type="button"
              className="admin-secondary-button"
              aria-expanded={quickReplies.open}
              aria-controls="whatsapp-quick-replies"
              onClick={quickReplies.toggle}
            >
              Quick replies
            </button>
          ) : null}
          <button
            type="button"
            className="admin-icon-button"
            aria-label="Refresh conversations"
            title="Refresh conversations"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw size={18} aria-hidden="true" />
          </button>
        </div>
      </header>
      {quickReplies?.open ? (
        <section
          id="whatsapp-quick-replies"
          className="admin-wa-quick-panel"
          aria-label="Quick replies configuration"
        >
          <p>Saved replies for workers. Messages are never sent automatically.</p>
          {quickReplies.content}
        </section>
      ) : null}
      <div className="admin-wa-inbox__toolbar">
        <label className="admin-wa-search">
          <Search size={18} aria-hidden="true" />
          <input
            type="search"
            aria-label="Search conversations"
            placeholder="Search chats"
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        </label>
        <div role="group" aria-label="Conversation filter" className="admin-wa-filters">
          <button
            type="button"
            className="admin-secondary-button"
            aria-pressed={!unreadOnly}
            onClick={() => setUnreadOnly(false)}
          >
            All
          </button>
          <button
            type="button"
            className="admin-secondary-button"
            aria-pressed={unreadOnly}
            onClick={() => setUnreadOnly(true)}
          >
            Unread
          </button>
        </div>
      </div>
      {query.hasNextPage && filtered ? (
        <p className="admin-wa-muted" role="status">
          Searching loaded conversations. Load more to include older conversations.
        </p>
      ) : null}
      {query.isLoading ? <LoadingState title="Loading conversations" /> : null}
      {query.isError && !query.data ? (
        <ErrorState
          title="Conversations unavailable"
          action={
            <button
              type="button"
              className="admin-secondary-button"
              onClick={() => void query.refetch()}
            >
              Retry
            </button>
          }
        />
      ) : null}
      {query.isError && query.data && !query.isFetchNextPageError ? (
        <p className="admin-wa-muted" role="alert">
          Could not refresh conversations. Showing last confirmed data.
        </p>
      ) : null}
      {query.data && visible.length === 0 ? (
        <EmptyState
          title={
            filtered
              ? query.hasNextPage
                ? 'No matches in loaded conversations'
                : 'No matching conversations'
              : 'No conversations yet'
          }
          description={
            filtered
              ? 'Clear the search or filters to see other conversations.'
              : 'Customer messages appear here once they are received.'
          }
        />
      ) : null}
      {visible.length ? (
        <ul className="admin-wa-conversation-list">
          {visible.map((row) => (
            <li key={row.id}>
              <Link
                href={detailPath(WHATSAPP_CONVERSATIONS, row.id)}
                className="admin-wa-row"
                aria-current={row.id === selectedId ? 'page' : undefined}
                data-conversation-id={row.id}
              >
                <span className="admin-wa-avatar" aria-hidden="true">
                  {initials(displayName(row))}
                </span>
                <div className="admin-wa-row__identity">
                  <strong dir="auto">{displayName(row)}</strong>
                  {previewFor(row) ? (
                    <span className="admin-wa-row__preview" dir="auto">
                      {previewFor(row)}
                    </span>
                  ) : (
                    <span dir="ltr">{row.maskedPhone}</span>
                  )}
                </div>
                <div className="admin-wa-row__meta">
                  <time dateTime={row.lastMessageAt ?? undefined}>
                    {formatTime(row.lastMessageAt)}
                  </time>
                  {row.unreadCount > 0 ? (
                    <span className="admin-wa-unread">{row.unreadCount} unread</span>
                  ) : null}
                </div>
                <ChevronRight className="admin-wa-row__arrow" size={17} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {query.hasNextPage ? (
        <div className="admin-wa-load">
          <button
            type="button"
            className="admin-secondary-button"
            disabled={query.isFetching}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage ? 'Loading…' : 'Load more conversations'}
          </button>
          {query.isFetchNextPageError ? (
            <p role="alert">Couldn't load more conversations. Try again.</p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

const statusLabels: Record<WhatsAppAdminMessage['status'], string> = {
  PENDING: 'Pending',
  SENT: 'Sent',
  DELIVERED: 'Delivered',
  READ: 'Read',
  FAILED: 'Failed',
  UNCERTAIN: 'Uncertain',
};
const kindLabels: Record<WhatsAppAdminMessage['kind'], string> = {
  TEXT: 'Text',
  IMAGE: 'Image',
  DOCUMENT: 'Document',
  AUDIO: 'Audio',
  LOCATION: 'Location',
  SYSTEM: 'System message',
};

export function WhatsAppConversation({ shopId, id }: { shopId: string; id: string }) {
  const { principal } = useShopScope();
  const query = useWhatsAppConversation(shopId, id);
  const candidate = query.data?.pages[0];
  const data = candidate?.conversation.id === id ? candidate : undefined;
  const threadRef = useRef<HTMLDivElement>(null);
  const wasInitialized = useRef(false);
  const followsTail = useRef(true);
  const olderAnchor = useRef<{ height: number; top: number; pages: number } | null>(null);
  const messages = useMemo(() => {
    const unique = new Map<string, WhatsAppAdminMessage>();
    for (const page of [...(query.data?.pages ?? [])].reverse())
      if (page.conversation.id === id)
        for (const message of page.messages) unique.set(message.id, message);
    return [...unique.values()];
  }, [query.data, id]);

  useLayoutEffect(() => {
    const node = threadRef.current;
    if (!node || !query.data) return;
    const anchor = olderAnchor.current;
    if (anchor && query.data.pages.length > anchor.pages) {
      node.scrollTop = anchor.top + node.scrollHeight - anchor.height;
      olderAnchor.current = null;
    } else if (!wasInitialized.current || (followsTail.current && !anchor)) {
      node.scrollTop = node.scrollHeight;
    }
    wasInitialized.current = true;
  }, [query.data]);

  function loadOlder() {
    const node = threadRef.current;
    if (node)
      olderAnchor.current = {
        height: node.scrollHeight,
        top: node.scrollTop,
        pages: query.data?.pages.length ?? 0,
      };
    void query.fetchNextPage().then((result) => {
      if (result.isError) olderAnchor.current = null;
    });
  }

  if (query.isLoading) return <LoadingState title="Loading message history" />;
  if (!data)
    return (
      <ErrorState
        title="Conversation unavailable"
        description="This conversation may be outside the selected shop."
        action={
          <button
            type="button"
            className="admin-secondary-button"
            onClick={() => void query.refetch()}
          >
            Retry
          </button>
        }
      />
    );
  const name = displayName(data.conversation);
  const showCustomer = Boolean(data.customerId && principal.permissions.includes('customers.view'));
  const showOrders = data.orderIds.length > 0 && principal.permissions.includes('orders.view');

  return (
    <section className="admin-wa-detail" aria-label="Read-only conversation">
      <header className="admin-wa-detail__header">
        <span className="admin-wa-avatar" aria-hidden="true">
          {initials(name)}
        </span>
        <div>
          <h2 dir="auto">{name}</h2>
          <p dir="ltr">{data.conversation.maskedPhone}</p>
        </div>
      </header>
      {showCustomer || showOrders ? (
        <nav className="admin-wa-related" aria-label="Linked records">
          {showCustomer ? (
            <Link href={detailPath('/customers', data.customerId!)}>Customer profile</Link>
          ) : null}
          {showOrders && data.orderIds.length === 1 ? (
            <Link href={detailPath('/orders', data.orderIds[0]!)}>View order</Link>
          ) : null}
          {showOrders && data.orderIds.length > 1 ? (
            <details>
              <summary>Linked orders ({data.orderIds.length})</summary>
              <ul>
                {data.orderIds.map((orderId) => (
                  <li key={orderId}>
                    <Link href={detailPath('/orders', orderId)}>Order · {orderId.slice(-8)}</Link>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </nav>
      ) : null}
      <div className="admin-wa-detail__meta">
        <span>Read-only · Replies in Operations</span>
        <button
          type="button"
          className="admin-icon-button"
          aria-label="Refresh conversation"
          title="Refresh conversation"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw size={17} aria-hidden="true" />
        </button>
      </div>
      {query.isError && !query.isFetchNextPageError ? (
        <p className="admin-wa-muted" role="alert">
          Could not refresh messages. Showing last confirmed history.
        </p>
      ) : null}
      {query.hasNextPage ? (
        <div className="admin-wa-load">
          <button
            type="button"
            className="admin-secondary-button"
            disabled={query.isFetching}
            onClick={loadOlder}
          >
            {query.isFetchingNextPage ? 'Loading…' : 'Load older messages'}
          </button>
          {query.isFetchNextPageError ? (
            <p role="alert">Couldn't load older messages. Try again.</p>
          ) : null}
        </div>
      ) : null}
      <div
        ref={threadRef}
        className="admin-wa-thread"
        role="region"
        aria-label="Message history"
        tabIndex={0}
        onScroll={(event) => {
          const node = event.currentTarget;
          followsTail.current = node.scrollHeight - node.clientHeight - node.scrollTop < 50;
        }}
      >
        {messages.length === 0 ? <EmptyState title="No messages in this conversation" /> : null}
        {messages.map((message) => (
          <article key={message.id} className="admin-wa-message" data-direction={message.direction}>
            <header>
              <strong dir="auto">{message.author}</strong>
              <time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>
            </header>
            {message.kind !== 'TEXT' ? (
              <span className="admin-wa-message__kind">{kindLabels[message.kind]}</span>
            ) : null}
            {message.text ? (
              <p dir="auto">{message.text}</p>
            ) : message.kind === 'TEXT' ? (
              <p>Message text unavailable</p>
            ) : null}
            {message.direction === 'OUTBOUND' ? (
              <footer>
                <span data-message-status={message.status}>{statusLabels[message.status]}</span>
                {message.failureCode ? <span>Failure: {message.failureCode}</span> : null}
              </footer>
            ) : null}
          </article>
        ))}
      </div>
    </section>
  );
}
