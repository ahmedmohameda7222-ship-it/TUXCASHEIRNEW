import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  WhatsAppAdminCommand,
  WhatsAppAdminCommandResult,
  WhatsAppAdminResponse,
  WhatsAppAdminView,
} from '@tux/admin-contracts';

import { useAdminSession } from '../auth/useAdminSession';
import { adminFetch } from '../lib/adminApi';

type ViewResponse<V extends WhatsAppAdminView> = Extract<WhatsAppAdminResponse, { view: V }>;
type ConversationPage = ViewResponse<'conversation'> & { readonly nextCursor?: string | null };
const POLL = 30_000;

function useNamespace() {
  const session = useAdminSession();
  return session.state.status === 'authenticated'
    ? `${session.state.session.principal.businessId}:${session.state.session.principal.employeeId}`
    : null;
}

async function readView<V extends WhatsAppAdminView>(
  shopId: string | undefined,
  view: V,
  signal: AbortSignal,
  options: { id?: string; cursor?: string | null; limit?: number } = {},
): Promise<ViewResponse<V>> {
  if (!shopId) throw new Error('concrete_shop_required');
  const params = new URLSearchParams({ view, shopId });
  if (options.id) params.set('id', options.id);
  if (options.cursor) params.set('cursor', options.cursor);
  if (options.limit) params.set('limit', String(options.limit));
  const response = await adminFetch<WhatsAppAdminResponse>(`/api/admin/whatsapp?${params}`, {
    signal,
  });
  if (response?.view !== view) throw new Error('whatsapp_response_invalid');
  return response as ViewResponse<V>;
}

/** Only live status and explicitly opened reply configuration are fetched. */
export function useWhatsApp<V extends 'channels' | 'health' | 'quick-replies'>(
  shopId: string | undefined,
  view: V,
) {
  const namespace = useNamespace();
  return useQuery({
    queryKey: ['admin', 'whatsapp', shopId ?? 'no-shop', namespace, view],
    enabled: Boolean(shopId && namespace),
    queryFn: ({ signal }) => readView(shopId, view, signal),
    refetchInterval: view === 'quick-replies' ? false : POLL,
    refetchIntervalInBackground: false,
  });
}

export function useWhatsAppConversations(shopId: string | undefined) {
  const namespace = useNamespace();
  return useInfiniteQuery({
    queryKey: ['admin', 'whatsapp', shopId ?? 'no-shop', namespace, 'conversations'],
    enabled: Boolean(shopId && namespace),
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) =>
      readView(shopId, 'conversations', signal, { cursor: pageParam, limit: 20 }),
    getNextPageParam: (last, _pages, _lastPageParam, pageParams) =>
      last.nextCursor && !pageParams.includes(last.nextCursor) ? last.nextCursor : undefined,
    refetchInterval: POLL,
    refetchIntervalInBackground: false,
  });
}

export function useWhatsAppConversation(shopId: string | undefined, id: string | null) {
  const namespace = useNamespace();
  return useInfiniteQuery({
    queryKey: ['admin', 'whatsapp', shopId ?? 'no-shop', namespace, 'conversation', id],
    enabled: Boolean(shopId && namespace && id),
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }): Promise<ConversationPage> =>
      readView(shopId, 'conversation', signal, { id: id!, cursor: pageParam, limit: 40 }),
    getNextPageParam: (last, _pages, _lastPageParam, pageParams) =>
      last.nextCursor && !pageParams.includes(last.nextCursor) ? last.nextCursor : undefined,
    refetchInterval: POLL,
    refetchIntervalInBackground: false,
  });
}

export function useWhatsAppMutation() {
  const session = useAdminSession();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (command: WhatsAppAdminCommand) => {
      const csrf =
        session.state.status === 'authenticated' ? session.state.session.csrfToken : undefined;
      return adminFetch<WhatsAppAdminCommandResult>(
        '/api/admin/whatsapp',
        { method: 'POST', body: JSON.stringify(command) },
        csrf,
      );
    },
    onSuccess: async (_result, command) =>
      client.invalidateQueries({ queryKey: ['admin', 'whatsapp', command.shopId] }),
  });
}
