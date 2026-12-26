import type { CachedWhatsAppInboxSnapshot, CachedWhatsAppOrderLink } from '@tux/persistence';
import type {
  BusinessDayId,
  OrderId,
  WhatsAppLocationPayload,
  WhatsAppMessage,
  WhatsAppMessagingTarget,
  WorkerId,
} from '@tux/domain';

export type WhatsAppRemoteErrorCode =
  | 'OPERATOR_NOT_SYNCHRONIZED'
  | 'OUTBOUND_INTENT_CONFLICT'
  | 'DELIVERY_UNCERTAIN'
  | 'FREE_FORM_WINDOW_CLOSED'
  | 'REMOTE_UNAVAILABLE'
  | 'DEVICE_AUTH_INVALID';

export class WhatsAppRemoteError extends Error {
  readonly code: WhatsAppRemoteErrorCode;
  readonly messageId: string | null;

  constructor(code: WhatsAppRemoteErrorCode, message: string, messageId: string | null = null) {
    super(message);
    this.code = code;
    this.messageId = messageId;
    this.name = 'WhatsAppRemoteError';
  }
}

export type WhatsAppInboxOrderLink = CachedWhatsAppOrderLink;

export interface WhatsAppInboxSnapshot extends CachedWhatsAppInboxSnapshot {
  readonly nextCursor: string | null;
}

// A short overlap covers late commits and PostgreSQL timestamp precision; a
// periodic canonical rebase also refreshes expired media and removed records.
const WHATSAPP_CURSOR_OVERLAP_MS = 120_000;
export function inboxOverlapCursor(cursor: string | null | undefined): string | undefined {
  const parsed = cursor == null ? NaN : Date.parse(cursor);
  return Number.isFinite(parsed)
    ? new Date(parsed - WHATSAPP_CURSOR_OVERLAP_MS).toISOString()
    : undefined;
}
export const WHATSAPP_FULL_REBASE_MS = 30 * 60_000;
export function mergeInboxChanges(
  previous: WhatsAppInboxSnapshot,
  delta: WhatsAppInboxSnapshot,
): WhatsAppInboxSnapshot {
  const visible = new Set(delta.conversations.map((conversation) => conversation.id));
  const messages = new Map(
    previous.messages
      .filter((message) => visible.has(message.conversationId))
      .map((message) => [message.id, message]),
  );
  for (const message of delta.messages)
    if (visible.has(message.conversationId)) messages.set(message.id, message);
  const previousCursor = previous.nextCursor!;
  const nextCursor = delta.nextCursor!;
  return {
    ...delta,
    // An empty overlap poll may echo its *lower* requested cursor.
    nextCursor: Date.parse(nextCursor) > Date.parse(previousCursor) ? nextCursor : previousCursor,
    messages: [...messages.values()].sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    ),
  };
}

export type WhatsAppOutboundBinaryKind = 'IMAGE' | 'DOCUMENT' | 'AUDIO';

export interface WhatsAppOutboundBinary {
  readonly kind: WhatsAppOutboundBinaryKind;
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly fileName: string | null;
}

export interface WhatsAppMediaAccess {
  readonly availability: 'AVAILABLE' | 'EXPIRED';
  readonly url: string | null;
  readonly expiresAt: string | null;
}

export interface WhatsAppRemoteGateway {
  loadInbox(cursor?: string): Promise<WhatsAppInboxSnapshot>;

  resolveMessagingTarget(input: {
    readonly normalizedPhone: string;
    readonly displayPhone: string;
  }): Promise<WhatsAppMessagingTarget>;

  sendText(input: {
    readonly businessDayId: BusinessDayId;
    readonly workerId: WorkerId;
    readonly conversationId: string;
    readonly outboundIntentKey: string;
    readonly text: string;
  }): Promise<WhatsAppMessage>;

  sendMedia(input: {
    readonly businessDayId: BusinessDayId;
    readonly workerId: WorkerId;
    readonly conversationId: string;
    readonly outboundIntentKey: string;
    readonly media: WhatsAppOutboundBinary;
  }): Promise<WhatsAppMessage>;

  sendLocation(input: {
    readonly businessDayId: BusinessDayId;
    readonly workerId: WorkerId;
    readonly conversationId: string;
    readonly outboundIntentKey: string;
    readonly location: WhatsAppLocationPayload;
  }): Promise<WhatsAppMessage>;

  sendTemplate(input: {
    readonly businessDayId: BusinessDayId;
    readonly workerId: WorkerId;
    readonly normalizedPhone: string;
    readonly displayPhone: string;
    readonly templateId: string;
    readonly outboundIntentKey: string;
  }): Promise<WhatsAppMessage>;

  retryFailedMessage(input: {
    readonly businessDayId: BusinessDayId;
    readonly workerId: WorkerId;
    readonly messageId: string;
    readonly outboundIntentKey: string;
  }): Promise<WhatsAppMessage>;

  getMediaAccess(messageId: string): Promise<WhatsAppMediaAccess>;

  markRead?(conversationId: string, readVersion: number): Promise<void>;
  markUnread(conversationId: string): Promise<void>;
  archive(conversationId: string, archived?: boolean): Promise<void>;
  setFollowUp(conversationId: string, followUp: boolean): Promise<void>;

  linkOrder(input: {
    readonly businessDayId: BusinessDayId;
    readonly workerId: WorkerId;
    readonly conversationId: string;
    readonly orderId: OrderId;
    readonly linked?: boolean;
  }): Promise<void>;
}
