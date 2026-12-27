import { useLayoutEffect, useRef, useState, type Ref } from 'react';
import './WhatsAppWorkspace.css';
import type { WhatsAppCustomerOrderContext } from '@tux/application';
import type { OrderId, WhatsAppConversation, WhatsAppMessage } from '@tux/domain';
import type { WhatsAppInboxController, WhatsAppInboxUiState } from './whatsappInboxController';
import { presentWhatsAppOrderContext } from './whatsappOrderContext';
import {
  lastMessagePreview,
  sortActiveQuickReplies,
  whatsAppConversationDisplayName,
  whatsAppConversationLabel,
  whatsAppMessageKindLabel,
  whatsAppStatusLabel,
  type WhatsAppInboxFilter,
} from './whatsappView';

export type WhatsAppWorkspaceController = Pick<
  WhatsAppInboxController,
  | 'setFilter'
  | 'setSearch'
  | 'selectConversation'
  | 'insertQuickReply'
  | 'insertMenuReply'
  | 'setComposerText'
  | 'sendCurrentText'
  | 'selectMediaFile'
  | 'sendCurrentMedia'
  | 'cancelMedia'
  | 'startVoiceRecording'
  | 'stopVoiceRecording'
  | 'sendStoreLocation'
  | 'sendCurrentLocation'
  | 'retryFailedMessage'
  | 'loadMediaAccess'
  | 'markUnread'
  | 'setArchived'
  | 'setFollowUp'
  | 'linkSelectedOrder'
> &
  Partial<Pick<WhatsAppInboxController, 'acknowledgeVisibleConversation'>>;

interface WhatsAppWorkspaceProps {
  readonly controller: WhatsAppWorkspaceController;
  readonly state: WhatsAppInboxUiState;
  readonly onCreateOrderFromChat?: (context: WhatsAppCustomerOrderContext) => void;
  readonly onViewOrder?: (orderId: OrderId) => void;
  readonly focusConversationId?: string | null;
}

const FILTERS: readonly { value: WhatsAppInboxFilter; label: string }[] = [
  { value: 'ALL', label: 'All' },
  { value: 'UNREAD', label: 'Unread' },
  { value: 'FOLLOW_UP', label: 'Follow-up' },
  { value: 'ARCHIVED', label: 'Archived' },
];

const MEDIA_ACCEPT = [
  'image/jpeg',
  'image/png',
  'audio/aac',
  'audio/amr',
  'audio/mpeg',
  'audio/mp4',
  'audio/ogg',
  'text/plain',
  'application/pdf',
  'application/msword',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
].join(',');

function formatConversationTime(value: WhatsAppConversation['lastMessageAt']): string | null {
  if (value === null) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function ConversationRow({
  conversation,
  messages,
  selected,
  onSelect,
}: {
  readonly conversation: WhatsAppConversation;
  readonly messages: readonly WhatsAppMessage[];
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const preview = lastMessagePreview(conversation, messages);
  const time = formatConversationTime(conversation.lastMessageAt);

  return (
    <button
      key={conversation.id}
      type="button"
      className={
        selected
          ? 'whatsapp-conversation-row whatsapp-conversation-row-selected'
          : 'whatsapp-conversation-row'
      }
      data-conversation-id={conversation.id}
      aria-pressed={selected}
      aria-current={selected ? 'true' : undefined}
      onClick={onSelect}
    >
      <span className="whatsapp-conversation-row-heading">
        <strong dir="auto">{whatsAppConversationDisplayName(conversation)}</strong>
        {time === null ? null : <time dateTime={String(conversation.lastMessageAt)}>{time}</time>}
      </span>
      <span className="whatsapp-conversation-context">
        {whatsAppConversationLabel(conversation)}
      </span>
      <span className="whatsapp-conversation-row-footer">
        <span className="whatsapp-conversation-preview" dir="auto">
          {preview ?? 'No loaded messages'}
        </span>
        <span className="whatsapp-conversation-indicators">
          {conversation.followUp ? (
            <span className="whatsapp-follow-up-indicator">Follow-up</span>
          ) : null}
          {conversation.unreadCount > 0 ? (
            <span
              className="whatsapp-conversation-unread"
              aria-label={`${conversation.unreadCount} unread`}
            >
              {conversation.unreadCount > 99 ? '99+' : conversation.unreadCount}
            </span>
          ) : null}
        </span>
      </span>
    </button>
  );
}

function BinaryMessageContent({
  message,
  state,
  controller,
}: {
  readonly message: WhatsAppMessage;
  readonly state: WhatsAppInboxUiState;
  readonly controller: WhatsAppWorkspaceController;
}) {
  if (message.kind !== 'IMAGE' && message.kind !== 'DOCUMENT' && message.kind !== 'AUDIO') {
    return null;
  }

  const media = message.media;
  const label = whatsAppMessageKindLabel(message.kind);
  if (media === null || media === undefined) {
    return <p className="whatsapp-message-placeholder">{label}</p>;
  }

  const access = state.mediaAccessByMessageId?.[message.id];
  const expired = media.availability === 'EXPIRED' || access?.availability === 'EXPIRED';

  if (expired) {
    return (
      <div className="whatsapp-message-media whatsapp-message-media-expired">
        <span>{label}</span>
        {media.fileName === null ? null : <span dir="auto">{media.fileName}</span>}
        <strong>Media expired</strong>
      </div>
    );
  }

  if (access?.availability !== 'AVAILABLE' || access.url === null) {
    return (
      <div className="whatsapp-message-media">
        <span>{label}</span>
        {media.fileName === null ? null : <span dir="auto">{media.fileName}</span>}
        <button
          type="button"
          className="quiet-action"
          data-whatsapp-load-media={message.id}
          onClick={() => void controller.loadMediaAccess(message.id)}
        >
          Load media
        </button>
      </div>
    );
  }

  if (message.kind === 'IMAGE') {
    return (
      <figure className="whatsapp-message-media">
        <img
          src={access.url}
          alt={media.fileName ?? 'WhatsApp image'}
          loading="lazy"
          referrerPolicy="no-referrer"
        />
        {media.fileName === null ? null : <figcaption dir="auto">{media.fileName}</figcaption>}
      </figure>
    );
  }

  if (message.kind === 'AUDIO') {
    return (
      <div className="whatsapp-message-media">
        <audio controls preload="none" src={access.url} />
      </div>
    );
  }

  return (
    <div className="whatsapp-message-media">
      <a href={access.url} download={media.fileName ?? undefined} rel="noreferrer">
        {media.fileName ?? 'Document'}
      </a>
    </div>
  );
}

function MessageBubble({
  message,
  state,
  controller,
}: {
  readonly message: WhatsAppMessage;
  readonly state: WhatsAppInboxUiState;
  readonly controller: WhatsAppWorkspaceController;
}) {
  const system = message.kind === 'SYSTEM';
  const className = system
    ? 'whatsapp-message whatsapp-message-system'
    : message.direction === 'OUTBOUND'
      ? 'whatsapp-message whatsapp-message-outbound'
      : 'whatsapp-message whatsapp-message-inbound';

  return (
    <article key={message.id} className={className} data-message-kind={message.kind}>
      {message.kind === 'TEXT' ? (
        <p dir="auto" className="whatsapp-message-text">
          {message.text ?? ''}
        </p>
      ) : message.kind === 'SYSTEM' && message.text !== null ? (
        <p dir="auto" className="whatsapp-message-text">
          {message.text}
        </p>
      ) : message.kind === 'LOCATION' && message.location !== null ? (
        <div className="whatsapp-message-location">
          {message.location.name === null ? null : (
            <strong dir="auto">{message.location.name}</strong>
          )}
          {message.location.address === null ? null : (
            <span dir="auto">{message.location.address}</span>
          )}
          <span dir="ltr">
            {message.location.latitude}, {message.location.longitude}
          </span>
        </div>
      ) : message.kind === 'IMAGE' || message.kind === 'DOCUMENT' || message.kind === 'AUDIO' ? (
        BinaryMessageContent({ message, state, controller })
      ) : (
        <p className="whatsapp-message-placeholder">{whatsAppMessageKindLabel(message.kind)}</p>
      )}
      {!system ? (
        <time className="whatsapp-message-time" dateTime={message.createdAt}>
          {formatConversationTime(message.createdAt)}
        </time>
      ) : null}
      {message.direction === 'OUTBOUND' && !system ? (
        <div className="whatsapp-message-delivery">
          {message.senderKind === 'BUSINESS_APP' ? (
            <span className="whatsapp-message-status">WhatsApp app</span>
          ) : null}
          <span
            className={`whatsapp-message-status whatsapp-message-status-${message.status.toLowerCase()}`}
          >
            {whatsAppStatusLabel(message.status)}
          </span>
          {message.status === 'FAILED' &&
          message.senderKind !== 'BUSINESS_APP' &&
          message.senderKind !== 'SYSTEM' ? (
            <button
              type="button"
              className="quiet-action"
              data-whatsapp-retry-message={message.id}
              disabled={
                state.sendBusy ||
                state.networkOffline ||
                state.messagingTarget?.mode !== 'FREE_FORM'
              }
              onClick={() => void controller.retryFailedMessage(message.id)}
            >
              Retry
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function CustomerOrderContextCard({
  controller,
  state,
  conversation,
  onCreateOrderFromChat,
  onViewOrder,
}: {
  readonly controller: WhatsAppWorkspaceController;
  readonly state: WhatsAppInboxUiState;
  readonly conversation: WhatsAppConversation;
  readonly onCreateOrderFromChat: ((context: WhatsAppCustomerOrderContext) => void) | undefined;
  readonly onViewOrder: ((orderId: OrderId) => void) | undefined;
}) {
  if (state.contextBusy && state.customerOrderContext === null) {
    return (
      <section
        className="whatsapp-order-context whatsapp-order-context-loading"
        data-whatsapp-region="customer-order-context"
        aria-label="Customer and order context"
      >
        <span className="whatsapp-empty-copy">Loading customer / order context…</span>
      </section>
    );
  }

  if (state.customerOrderContext === null) return null;

  const presentation = presentWhatsAppOrderContext(
    state.customerOrderContext,
    conversation.linkedOrderId,
  );

  const renderOrder = (order: (typeof presentation.candidates)[number]) => (
    <div className="whatsapp-order-context-order" key={order.id}>
      <div className="whatsapp-order-context-order-copy">
        <strong>{order.displayLabel}</strong>
        <span>{order.orderTypeLabel}</span>
        <span>{order.linked ? 'Linked' : 'Not linked'}</span>
      </div>
      <div className="whatsapp-order-context-actions">
        {onViewOrder === undefined ? null : (
          <button type="button" className="quiet-action" onClick={() => onViewOrder(order.id)}>
            View Order
          </button>
        )}
        <button
          type="button"
          className="secondary-action"
          onClick={() => void controller.linkSelectedOrder(order.id, !order.linked)}
        >
          {order.linked ? 'Unlink' : 'Link'}
        </button>
      </div>
    </div>
  );

  return (
    <section
      className="whatsapp-order-context"
      data-whatsapp-region="customer-order-context"
      aria-label="Customer and order context"
    >
      <div className="whatsapp-order-context-heading">
        <div>
          <strong>Customer / Order</strong>
          {presentation.address === null ? null : (
            <span className="whatsapp-order-context-address" dir="auto">
              {presentation.address}
            </span>
          )}
        </div>
        <button
          type="button"
          className="secondary-action"
          disabled={onCreateOrderFromChat === undefined}
          onClick={() => onCreateOrderFromChat?.(state.customerOrderContext!)}
        >
          Create Order from Chat
        </button>
      </div>

      {presentation.activeOrderCount === 0 ? (
        <p className="whatsapp-empty-copy">No active delivery order for this business day.</p>
      ) : presentation.primaryOrder !== null ? (
        renderOrder(presentation.primaryOrder)
      ) : (
        <div className="whatsapp-order-context-candidates">
          <p className="whatsapp-order-context-guidance">Choose an order explicitly</p>
          {presentation.candidates.map(renderOrder)}
        </div>
      )}
    </section>
  );
}

function FreeFormMediaComposer({
  controller,
  state,
}: {
  readonly controller: WhatsAppWorkspaceController;
  readonly state: WhatsAppInboxUiState;
}) {
  const mediaState = state.mediaComposerState ?? { kind: 'IDLE' as const };
  const fileControls = (
    <>
      <label className="quiet-action whatsapp-media-file-action">
        Attach file
        <input
          type="file"
          accept={MEDIA_ACCEPT}
          data-whatsapp-attachment={true}
          disabled={state.sendBusy}
          aria-label="Attach file"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file === undefined) return;
            event.currentTarget.value = '';
            event.currentTarget.closest('details')?.removeAttribute('open');
            void file.arrayBuffer().then((buffer) => {
              controller.selectMediaFile({
                bytes: new Uint8Array(buffer),
                mimeType: file.type,
                fileName: file.name,
              });
            });
          }}
        />
      </label>
      <button
        type="button"
        className="quiet-action"
        data-whatsapp-record-voice={true}
        disabled={state.sendBusy}
        onClick={(event) => {
          event?.currentTarget.closest('details')?.removeAttribute('open');
          void controller.startVoiceRecording();
        }}
      >
        Record voice
      </button>
    </>
  );

  let mediaPreview = null;
  if (mediaState.kind === 'FILE_READY') {
    mediaPreview = (
      <div className="whatsapp-media-composer-preview">
        {mediaState.previewUrl === null ? null : mediaState.mediaKind === 'IMAGE' ? (
          <img src={mediaState.previewUrl} alt="Attachment preview" />
        ) : mediaState.mediaKind === 'AUDIO' ? (
          <audio controls src={mediaState.previewUrl} />
        ) : null}
        <span dir="auto">{mediaState.fileName}</span>
        <button
          type="button"
          className="primary-action"
          data-whatsapp-send-media={true}
          disabled={state.sendBusy}
          onClick={() => void controller.sendCurrentMedia()}
        >
          Send attachment
        </button>
        <button
          type="button"
          className="quiet-action"
          data-whatsapp-cancel-media={true}
          disabled={state.sendBusy}
          onClick={() => controller.cancelMedia()}
        >
          Cancel
        </button>
      </div>
    );
  } else if (mediaState.kind === 'RECORDING') {
    mediaPreview = (
      <div className="whatsapp-media-composer-preview" role="status">
        <strong>Recording…</strong>
        <button
          type="button"
          className="primary-action"
          data-whatsapp-stop-voice={true}
          onClick={() => void controller.stopVoiceRecording()}
        >
          Stop recording
        </button>
        <button
          type="button"
          className="quiet-action"
          data-whatsapp-cancel-media={true}
          onClick={() => controller.cancelMedia()}
        >
          Cancel
        </button>
      </div>
    );
  } else if (mediaState.kind === 'AUDIO_READY') {
    mediaPreview = (
      <div className="whatsapp-media-composer-preview">
        <audio controls src={mediaState.previewUrl} />
        <button
          type="button"
          className="primary-action"
          data-whatsapp-send-media={true}
          disabled={state.sendBusy}
          onClick={() => void controller.sendCurrentMedia()}
        >
          Send voice
        </button>
        <button
          type="button"
          className="quiet-action"
          data-whatsapp-cancel-media={true}
          disabled={state.sendBusy}
          onClick={() => controller.cancelMedia()}
        >
          Cancel
        </button>
      </div>
    );
  } else if (mediaState.kind === 'ERROR') {
    mediaPreview = (
      <div className="whatsapp-media-composer-preview">
        <span role="alert">{mediaState.message}</span>
        <button
          type="button"
          className="quiet-action"
          data-whatsapp-cancel-media={true}
          onClick={() => controller.cancelMedia()}
        >
          Cancel
        </button>
      </div>
    );
  }

  return (
    <>
      {mediaPreview}
      {mediaState.kind === 'RECORDING' || mediaState.kind === 'AUDIO_READY' ? null : (
        <details
          className="whatsapp-attachment-menu"
          data-whatsapp-attachment-menu="true"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
            }
          }}
        >
          <summary aria-label="Attachments and location" className="whatsapp-icon-button">
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
          </summary>
          <div className="whatsapp-attachment-actions" aria-label="WhatsApp media and location">
            {fileControls}
            <button
              type="button"
              className="quiet-action"
              data-whatsapp-store-location={true}
              disabled={state.sendBusy || state.messagingTarget?.config.storeLocation === null}
              onClick={(event) => {
                event?.currentTarget.closest('details')?.removeAttribute('open');
                void controller.sendStoreLocation();
              }}
            >
              Store Location
            </button>
            <button
              type="button"
              className="quiet-action"
              data-whatsapp-current-location={true}
              disabled={state.sendBusy}
              onClick={(event) => {
                event?.currentTarget.closest('details')?.removeAttribute('open');
                void controller.sendCurrentLocation();
              }}
            >
              Current Location
            </button>
          </div>
        </details>
      )}
    </>
  );
}

function ConversationPanel({
  controller,
  state,
  conversation,
  onCreateOrderFromChat,
  onViewOrder,
  onBack,
  historyRef,
  headingRef,
}: {
  readonly controller: WhatsAppWorkspaceController;
  readonly state: WhatsAppInboxUiState;
  readonly conversation: WhatsAppConversation | null;
  readonly onBack: () => void;
  readonly historyRef?: Ref<HTMLDivElement> | undefined;
  readonly headingRef?: Ref<HTMLHeadingElement> | undefined;
  readonly onCreateOrderFromChat: ((context: WhatsAppCustomerOrderContext) => void) | undefined;
  readonly onViewOrder: ((orderId: OrderId) => void) | undefined;
}) {
  if (conversation === null) {
    return (
      <section
        className="whatsapp-conversation-panel whatsapp-conversation-panel-empty"
        data-whatsapp-pane="detail"
      >
        <div>
          <h2>No conversation selected</h2>
          <p>Choose a conversation from the inbox rail.</p>
        </div>
      </section>
    );
  }

  const quickReplies = sortActiveQuickReplies(state.snapshot?.quickReplies ?? []);

  return (
    <section
      className="whatsapp-conversation-panel"
      aria-label="Active WhatsApp conversation"
      data-whatsapp-pane="detail"
    >
      <header className="whatsapp-conversation-header" data-whatsapp-region="conversation-header">
        <button
          type="button"
          className="whatsapp-back-button whatsapp-icon-button"
          aria-label="Back to conversations"
          onClick={onBack}
        >
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </button>
        <div className="whatsapp-conversation-identity">
          <div>
            <h2
              dir="auto"
              ref={headingRef}
              tabIndex={-1}
              title={whatsAppConversationDisplayName(conversation)}
            >
              {whatsAppConversationDisplayName(conversation)}
            </h2>
          </div>
          <div className="whatsapp-conversation-identity-meta">
            <p>{conversation.displayPhone}</p>
            {conversation.linkedOrderId === null ? null : (
              <span className="whatsapp-linked-order-indicator">Order linked</span>
            )}
          </div>
        </div>
        <div className="whatsapp-conversation-actions" aria-label="Conversation actions">
          <details className="whatsapp-conversation-overflow" data-whatsapp-overflow={true}>
            <summary aria-label="More conversation actions">…</summary>
            <div className="whatsapp-conversation-overflow-menu">
              <button
                type="button"
                className="quiet-action"
                data-whatsapp-action="follow-up"
                onClick={() => void controller.setFollowUp(conversation.id, !conversation.followUp)}
              >
                {conversation.followUp ? 'Remove follow-up' : 'Follow-up'}
              </button>

              <button
                type="button"
                className="quiet-action"
                data-whatsapp-action="archive"
                onClick={() => void controller.setArchived(conversation.id, !conversation.archived)}
              >
                {conversation.archived ? 'Unarchive' : 'Archive'}
              </button>
              <button
                type="button"
                className="quiet-action"
                data-whatsapp-action="mark-unread"
                onClick={() => void controller.markUnread(conversation.id)}
              >
                Mark unread
              </button>
            </div>
          </details>
        </div>
      </header>

      {state.networkOffline ? (
        <p className="whatsapp-chat-status" role="status">
          Offline · cached conversation. Reconnect to send.
        </p>
      ) : null}
      {state.errorMessage ? (
        <p className="whatsapp-chat-status whatsapp-chat-error" role="alert">
          {state.errorMessage}
        </p>
      ) : null}
      <CustomerOrderContextCard
        controller={controller}
        state={state}
        conversation={conversation}
        onCreateOrderFromChat={onCreateOrderFromChat}
        onViewOrder={onViewOrder}
      />

      <div
        className="whatsapp-message-history"
        ref={historyRef}
        role="log"
        aria-label="Message history"
        data-whatsapp-region="message-history"
      >
        {state.selectedMessages.length === 0 ? (
          <p className="whatsapp-empty-copy">No loaded messages in this conversation.</p>
        ) : (
          state.selectedMessages.map((item) => MessageBubble({ message: item, state, controller }))
        )}
      </div>

      {state.messagingTarget?.mode === 'BLOCKED' ||
      state.messagingTarget?.mode === 'TEMPLATE_ONLY' ? (
        <div
          className="whatsapp-composer-zone whatsapp-policy-blocked"
          data-whatsapp-region="composer"
          data-whatsapp-policy={state.messagingTarget.mode}
          role="status"
        >
          <strong>The 24-hour reply window is closed.</strong>
          <span>
            Wait for the customer to message you again. Manual replies only; paid template messages
            are disabled.
          </span>
          {state.composerText.trim() !== '' ? (
            <label className="whatsapp-saved-draft">
              Saved draft
              <textarea
                id="whatsapp-composer"
                className="whatsapp-composer"
                data-whatsapp-composer={true}
                value={state.composerText}
                rows={1}
                disabled
                readOnly
              />
            </label>
          ) : null}
        </div>
      ) : (
        <div
          className="whatsapp-composer-zone"
          data-whatsapp-region="composer"
          data-whatsapp-policy="FREE_FORM"
          aria-busy={state.contextBusy}
        >
          <div className="whatsapp-quick-replies" aria-label="Quick replies">
            <button
              type="button"
              className="whatsapp-quick-reply"
              data-whatsapp-send-menu={true}
              disabled={
                state.contextBusy ||
                state.messagingTarget === null ||
                state.networkOffline ||
                state.sendBusy
              }
              onClick={() => controller.insertMenuReply()}
            >
              Send Menu
            </button>
            {quickReplies.map((reply) => (
              <button
                type="button"
                className="whatsapp-quick-reply"
                key={reply.id}
                data-quick-reply-id={reply.id}
                disabled={state.contextBusy || state.networkOffline || state.sendBusy}
                onClick={() => controller.insertQuickReply(reply.text)}
              >
                {typeof reply.title === 'string' && reply.title.trim() ? reply.title : reply.text}
              </button>
            ))}
          </div>
          <div className="whatsapp-composer-row">
            {state.contextBusy || state.networkOffline || state.messagingTarget === null
              ? null
              : FreeFormMediaComposer({ controller, state })}
            <label className="whatsapp-visually-hidden" htmlFor="whatsapp-composer">
              Message
            </label>
            <textarea
              id="whatsapp-composer"
              className="whatsapp-composer"
              data-whatsapp-composer={true}
              rows={Math.min(3, Math.max(1, state.composerText.split('\n').length))}
              value={state.composerText}
              disabled={state.contextBusy}
              onChange={(event) => controller.setComposerText(event.target.value)}
              placeholder={state.contextBusy ? 'Loading draft…' : 'Message'}
            />
            <button
              type="button"
              className="primary-action whatsapp-send-action"
              data-whatsapp-send={true}
              disabled={
                state.contextBusy ||
                state.messagingTarget?.mode !== 'FREE_FORM' ||
                state.networkOffline ||
                state.sendBusy ||
                state.composerText.trim().length === 0
              }
              onClick={() => void controller.sendCurrentText()}
            >
              {state.sendBusy ? 'Sending…' : 'Send'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export function WhatsAppWorkspaceView({
  controller,
  state,
  onCreateOrderFromChat,
  onViewOrder,
  mobileConversationId = null,
  onBack = () => undefined,
  onSelect = (id: string) => void controller.selectConversation(id),
  workspaceRef,
  historyRef,
  headingRef,
}: WhatsAppWorkspaceProps & {
  readonly mobileConversationId?: string | null;
  readonly onBack?: () => void;
  readonly onSelect?: (id: string) => void;
  readonly workspaceRef?: Ref<HTMLElement> | undefined;
  readonly historyRef?: Ref<HTMLDivElement> | undefined;
  readonly headingRef?: Ref<HTMLHeadingElement> | undefined;
}) {
  const snapshotMessages = state.snapshot?.messages ?? [];
  const selectedConversation =
    state.selectedConversationId === null
      ? null
      : (state.snapshot?.conversations.find(
          (conversation) => conversation.id === state.selectedConversationId,
        ) ?? null);

  return (
    <section
      className="whatsapp-workspace"
      ref={workspaceRef}
      aria-label="WhatsApp inbox"
      data-mobile-chat={
        selectedConversation !== null && selectedConversation.id === mobileConversationId
      }
    >
      <aside className="whatsapp-conversation-rail" data-whatsapp-pane="rail">
        <header className="whatsapp-rail-heading">
          <div>
            <h1>WhatsApp</h1>
            <span className="whatsapp-inbox-meta">
              {state.totalUnread > 0 ? `${state.totalUnread} unread` : 'Inbox'}
            </span>
          </div>
          {state.refreshing ? <span className="whatsapp-refreshing">Refreshing…</span> : null}
        </header>

        {state.networkOffline ? (
          <p className="whatsapp-network-advisory" role="status">
            Network offline — cached WhatsApp may be stale. POS continues normally.
          </p>
        ) : null}
        {state.errorMessage === null ? null : (
          <p className="whatsapp-error" role="alert">
            {state.errorMessage}
          </p>
        )}

        <label className="whatsapp-search-label" htmlFor="whatsapp-search">
          Search
        </label>
        <input
          id="whatsapp-search"
          className="whatsapp-search"
          data-whatsapp-search={true}
          type="search"
          value={state.search}
          placeholder="Search conversations"
          onChange={(event) => controller.setSearch(event.target.value)}
        />

        <div className="whatsapp-filters" role="group" aria-label="Inbox filters">
          {FILTERS.map((filter) => (
            <button
              type="button"
              key={filter.value}
              data-whatsapp-filter={filter.value}
              className={
                state.filter === filter.value
                  ? 'whatsapp-filter whatsapp-filter-active'
                  : 'whatsapp-filter'
              }
              aria-pressed={state.filter === filter.value}
              onClick={() => controller.setFilter(filter.value)}
            >
              {filter.label}
            </button>
          ))}
        </div>

        <div
          className="whatsapp-conversation-list"
          aria-label="Conversations"
          data-whatsapp-region="conversation-list"
        >
          {state.visibleConversations.length === 0 ? (
            <p className="whatsapp-empty-copy">No conversations match this view.</p>
          ) : (
            state.visibleConversations.map((conversation) =>
              ConversationRow({
                conversation,
                messages: snapshotMessages,
                selected: conversation.id === state.selectedConversationId,
                onSelect: () => onSelect(conversation.id),
              }),
            )
          )}
        </div>
      </aside>

      {ConversationPanel({
        controller,
        state,
        conversation: selectedConversation,
        onCreateOrderFromChat,
        onViewOrder,
        onBack,
        historyRef,
        headingRef,
      })}
    </section>
  );
}

/** Mobile list/detail is presentation state. Desktop always keeps its two panes.
 * An explicit order-origin request may open the matching conversation; auto-selected
 * controller data never opens mobile chat by itself. */
export function WhatsAppWorkspace(props: WhatsAppWorkspaceProps) {
  const [mobileConversationId, setMobileConversationId] = useState<string | null>(null);
  const workspaceRef = useRef<HTMLElement>(null);
  const historyRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const restoreFocus = useRef(false);
  const previous = useRef({
    conversationId: null as string | null,
    messageId: null as string | null,
    nearBottom: true,
  });
  const { state, controller, focusConversationId } = props;
  const selectedId = state.selectedConversationId;
  const latest = state.selectedMessages.at(-1);
  const chatOpen = selectedId !== null && selectedId === mobileConversationId;
  const selected = state.snapshot?.conversations.find((item) => item.id === selectedId);
  const readAttempt = useRef<string | null>(null);

  // On overlay-mode mobile browsers, the layout viewport can stay tall even
  // while the keyboard covers its lower part. Fit only the active chat to the
  // actual visual viewport; do not resize the POS shell or interfere with pinch
  // zoom. Resize-mode browsers already reduce the viewport naturally.
  useLayoutEffect(() => {
    const workspace = workspaceRef.current;
    const viewport = window.visualViewport;
    if (!chatOpen || !workspace || !viewport) return;
    const compact = window.matchMedia('(max-width: 54rem)');
    let lastWidth = viewport.width;
    let unobscuredHeight = viewport.height;
    let frame = 0;
    const update = () => {
      if (Math.abs(viewport.width - lastWidth) > 2) {
        lastWidth = viewport.width;
        unobscuredHeight = viewport.height;
      } else {
        unobscuredHeight = Math.max(unobscuredHeight, viewport.height);
      }
      const focused = document.activeElement;
      const composing =
        focused instanceof HTMLElement &&
        workspace.contains(focused) &&
        focused.matches('textarea');
      const keyboard =
        compact.matches &&
        Math.abs(viewport.scale - 1) < 0.01 &&
        (composing || workspace.dataset['keyboardOpen'] === 'true') &&
        (window.innerHeight - viewport.height > 60 || unobscuredHeight - viewport.height > 60);
      const followTail = previous.current.nearBottom;
      workspace.dataset['keyboardOpen'] = String(keyboard);
      workspace.style.setProperty('--wa-visual-top', `${Math.max(0, viewport.offsetTop)}px`);
      workspace.style.setProperty('--wa-visual-height', `${viewport.height}px`);
      cancelAnimationFrame(frame);
      if (followTail)
        frame = requestAnimationFrame(() => {
          const history = historyRef.current;
          if (history) history.scrollTop = history.scrollHeight;
        });
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    workspace.addEventListener('focusin', update);
    workspace.addEventListener('focusout', update);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      workspace.removeEventListener('focusin', update);
      workspace.removeEventListener('focusout', update);
      delete workspace.dataset['keyboardOpen'];
      workspace.style.removeProperty('--wa-visual-top');
      workspace.style.removeProperty('--wa-visual-height');
    };
  }, [chatOpen]);

  useLayoutEffect(() => {
    const history = historyRef.current;
    if (
      !controller.acknowledgeVisibleConversation ||
      !history ||
      !selected ||
      !chatOpen ||
      history.clientHeight === 0 ||
      state.refreshing ||
      state.contextBusy ||
      state.networkOffline ||
      document.hidden ||
      selected.unreadCount === 0 ||
      selected.readVersion === undefined ||
      state.selectedReadVersion !== selected.readVersion ||
      state.selectedMessages.length === 0
    )
      return;
    const acknowledge = () => {
      if (
        document.hidden ||
        history.clientHeight === 0 ||
        history.scrollHeight - history.scrollTop - history.clientHeight > 72
      )
        return;
      const key = `${selected.id}:${selected.readVersion}`;
      if (readAttempt.current === key) return;
      readAttempt.current = key;
      void controller.acknowledgeVisibleConversation?.(selected.id, selected.readVersion!);
    };
    // Queue after layout/scroll restoration; acknowledge only history actually visible at its end.
    const frame = window.requestAnimationFrame(acknowledge);
    history.addEventListener('scroll', acknowledge, { passive: true });
    return () => {
      window.cancelAnimationFrame(frame);
      history.removeEventListener('scroll', acknowledge);
    };
  }, [
    chatOpen,
    selected?.id,
    selected?.readVersion,
    selected?.unreadCount,
    state.selectedReadVersion,
    state.selectedMessages.length,
    state.refreshing,
    state.contextBusy,
    state.networkOffline,
    state.lastRefreshedAt,
    controller,
  ]);

  useLayoutEffect(() => {
    if (focusConversationId && selectedId === focusConversationId)
      setMobileConversationId(focusConversationId);
  }, [focusConversationId, selectedId]);

  useLayoutEffect(() => {
    if (!chatOpen && restoreFocus.current) {
      restoreFocus.current = false;
      const row = Array.from(
        workspaceRef.current?.querySelectorAll<HTMLButtonElement>('[data-conversation-id]') ?? [],
      ).find((button) => button.dataset['conversationId'] === selectedId);
      (
        row ?? workspaceRef.current?.querySelector<HTMLInputElement>('[data-whatsapp-search]')
      )?.focus();
    }
    if (chatOpen && window.matchMedia('(max-width: 54rem)').matches) headingRef.current?.focus();
  }, [chatOpen, selectedId]);

  useLayoutEffect(() => {
    const history = historyRef.current;
    if (!history || history.clientHeight === 0) return;
    const entry = previous.current;
    if (
      entry.conversationId !== selectedId ||
      (latest?.id !== entry.messageId && (entry.nearBottom || latest?.direction === 'OUTBOUND'))
    ) {
      history.scrollTop = history.scrollHeight;
    }
    previous.current = {
      conversationId: selectedId,
      messageId: latest?.id ?? null,
      nearBottom: history.scrollHeight - history.scrollTop - history.clientHeight < 72,
    };
    const onScroll = () => {
      previous.current.nearBottom =
        history.scrollHeight - history.scrollTop - history.clientHeight < 72;
    };
    history.addEventListener('scroll', onScroll, { passive: true });
    return () => history.removeEventListener('scroll', onScroll);
  }, [selectedId, latest?.id, latest?.direction, chatOpen]);

  return WhatsAppWorkspaceView({
    ...props,
    mobileConversationId,
    workspaceRef,
    historyRef,
    headingRef,
    onSelect: (id) => {
      readAttempt.current = null;
      void controller.selectConversation(id);
      setMobileConversationId(id);
    },
    onBack: () => {
      restoreFocus.current = true;
      setMobileConversationId(null);
    },
  });
}
