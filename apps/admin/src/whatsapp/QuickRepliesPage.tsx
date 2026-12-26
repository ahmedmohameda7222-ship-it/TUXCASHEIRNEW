import { useRef, useState } from 'react';
import type { WhatsAppAdminCommand, WhatsAppAdminResponse } from '@tux/admin-contracts';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { AdminApiError } from '../lib/adminApi';
import { useShopScope, useUnsavedShopDraft } from '../shops/ShopScopeProvider';
import { useWhatsApp, useWhatsAppMutation } from './useWhatsApp';
import { WhatsAppFrame } from './WhatsAppPage';

type Reply = Extract<WhatsAppAdminResponse, { view: 'quick-replies' }>['rows'][number];
type UpsertDraft = Omit<Extract<WhatsAppAdminCommand, { type: 'quick-reply.upsert' }>, 'commandId'>;
type RemoveDraft = Omit<
  Extract<WhatsAppAdminCommand, { type: 'quick-reply.disable' }>,
  'commandId'
>;
type Editor = { reply: Reply | null; title: string; body: string };

function QuickReplyManager({ shopId }: { shopId: string }) {
  const q = useWhatsApp(shopId, 'quick-replies');
  const d = q.data?.view === 'quick-replies' ? q.data : undefined;
  const m = useWhatsAppMutation();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [removing, setRemoving] = useState<Reply | null>(null);
  const [showRemoved, setShowRemoved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const running = useRef(false);
  // Keep the command ID on an uncertain retry, without persisting message text in browser storage.
  const pendingIntents = useRef(new Map<string, string>());
  const dirty =
    editor !== null &&
    (editor.title !== (editor.reply?.title ?? '') || editor.body !== (editor.reply?.body ?? ''));
  useUnsavedShopDraft(dirty || m.isPending);
  const rows = d?.rows ?? [];
  const visible = rows.filter((reply) => reply.enabled !== showRemoved);
  function openEditor(reply: Reply | null) {
    setError(null);
    setNotice(null);
    setEditor({ reply, title: reply?.title ?? '', body: reply?.body ?? '' });
  }
  function closeEditor() {
    if (!running.current) {
      setEditor(null);
      setError(null);
    }
  }
  function closeRemoval() {
    if (!running.current) {
      setRemoving(null);
      setError(null);
    }
  }
  async function send(draft: UpsertDraft | RemoveDraft, message: string, done?: () => void) {
    if (running.current || !d?.canManage) return;
    running.current = true;
    setError(null);
    setNotice(null);
    const intent = JSON.stringify(draft);
    const id = pendingIntents.current.get(intent) ?? crypto.randomUUID();
    pendingIntents.current.set(intent, id);
    try {
      const result = await m.mutateAsync({ ...draft, commandId: id });
      if (!result.ok) throw new Error(result.code);
      pendingIntents.current.delete(intent);
      setNotice(message);
      done?.();
    } catch (failure) {
      if (failure instanceof AdminApiError && failure.status < 500)
        pendingIntents.current.delete(intent);
      setError(
        failure instanceof AdminApiError && failure.status === 409
          ? 'This quick reply changed. Close the editor, refresh, and try again.'
          : 'Could not save your change. Retry without losing the current text.',
      );
      if (failure instanceof AdminApiError && failure.status === 409) void q.refetch();
    } finally {
      running.current = false;
    }
  }
  function upsert(reply: Reply | null, title: string, body: string): UpsertDraft {
    return {
      type: 'quick-reply.upsert',
      shopId,
      expectedVersion: reply?.version ?? 0,
      payload: {
        id: reply?.id ?? null,
        title: title.trim(),
        body: body.trim(),
        sortPosition:
          reply?.sortPosition ??
          Math.min(10_000, rows.reduce((max, row) => Math.max(max, row.sortPosition), -1) + 1),
      },
    };
  }
  const pageError = editor === null && removing === null ? error : null;
  return (
    <>
      <div className="admin-quick-replies-toolbar">
        <div role="group" aria-label="Quick reply status" className="admin-quick-replies-status">
          <button
            className="admin-secondary-button"
            type="button"
            aria-pressed={!showRemoved}
            aria-label="Active quick replies"
            onClick={() => {
              setShowRemoved(false);
              setError(null);
            }}
          >
            Active
          </button>
          <button
            className="admin-secondary-button"
            type="button"
            aria-pressed={showRemoved}
            aria-label="Removed quick replies"
            onClick={() => {
              setShowRemoved(true);
              setError(null);
            }}
          >
            Removed
          </button>
        </div>
        {d?.canManage ? (
          <button
            className="admin-primary-button"
            type="button"
            disabled={m.isPending}
            onClick={() => openEditor(null)}
          >
            New quick reply
          </button>
        ) : null}
      </div>
      {notice ? <p role="status">{notice}</p> : null}
      {pageError ? <p role="alert">{pageError}</p> : null}
      {q.isLoading ? (
        <LoadingState title="Loading quick replies" />
      ) : q.isError ? (
        <ErrorState
          title="Quick replies unavailable"
          action={
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => void q.refetch()}
            >
              Retry
            </button>
          }
        />
      ) : d && visible.length === 0 ? (
        <EmptyState
          title={showRemoved ? 'No removed quick replies' : 'No active quick replies'}
          description={
            showRemoved
              ? 'Removed snippets can be restored.'
              : 'Saved snippets appear in Operations.'
          }
        />
      ) : null}
      <div className="admin-whatsapp-list">
        {visible.map((reply) => (
          <article key={reply.id} className="admin-quick-reply">
            <strong>{reply.title}</strong>
            <p>{reply.body}</p>
            <small>{reply.enabled ? 'Available in Operations' : 'Removed from Operations'}</small>
            {d?.canManage ? (
              <div className="admin-quick-reply__actions">
                {reply.enabled ? (
                  <>
                    <button
                      type="button"
                      className="admin-secondary-button"
                      aria-label={`Edit ${reply.title}`}
                      disabled={m.isPending}
                      onClick={() => openEditor(reply)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="admin-secondary-button"
                      aria-label={`Remove ${reply.title}`}
                      disabled={m.isPending}
                      onClick={() => {
                        setRemoving(reply);
                        setError(null);
                        setNotice(null);
                      }}
                    >
                      Remove
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="admin-secondary-button"
                    aria-label={`Restore ${reply.title}`}
                    disabled={m.isPending}
                    onClick={() =>
                      void send(upsert(reply, reply.title, reply.body), 'Quick reply restored.')
                    }
                  >
                    Restore
                  </button>
                )}
              </div>
            ) : null}
          </article>
        ))}
      </div>
      <AdminDialog
        open={editor !== null}
        title={editor?.reply ? 'Edit quick reply' : 'New quick reply'}
        description="The saved text is available to Operations workers. Previously sent messages do not change."
        onOpenChange={(open) => {
          if (!open) closeEditor();
        }}
      >
        {editor ? (
          <form
            className="admin-whatsapp-editor admin-quick-reply-editor"
            onSubmit={(event) => {
              event.preventDefault();
              if (!editor.title.trim() || !editor.body.trim()) return;
              void send(
                upsert(editor.reply, editor.title, editor.body),
                'Quick reply saved.',
                () => {
                  setEditor(null);
                  setShowRemoved(false);
                },
              );
            }}
          >
            <label>
              Title
              <input
                maxLength={120}
                value={editor.title}
                disabled={m.isPending}
                onChange={(event) => setEditor({ ...editor, title: event.currentTarget.value })}
              />
            </label>
            <label>
              Body
              <textarea
                maxLength={1024}
                rows={5}
                value={editor.body}
                disabled={m.isPending}
                onChange={(event) => setEditor({ ...editor, body: event.currentTarget.value })}
              />
            </label>
            {error ? <p role="alert">{error}</p> : null}
            <div className="admin-dialog__actions">
              <button
                className="admin-secondary-button"
                type="button"
                disabled={m.isPending}
                onClick={closeEditor}
              >
                Cancel
              </button>
              <button
                className="admin-primary-button"
                type="submit"
                disabled={!editor.title.trim() || !editor.body.trim() || m.isPending}
              >
                {m.isPending ? 'Saving…' : 'Save quick reply'}
              </button>
            </div>
          </form>
        ) : null}
      </AdminDialog>
      <AdminDialog
        open={removing !== null}
        title="Remove quick reply"
        description="Remove this snippet from Operations. Previously sent messages stay unchanged, and the snippet can be restored."
        destructive
        onOpenChange={(open) => {
          if (!open) closeRemoval();
        }}
      >
        {removing ? (
          <>
            <strong>{removing.title}</strong>
            {error ? <p role="alert">{error}</p> : null}
            <div className="admin-dialog__actions">
              <button
                type="button"
                className="admin-secondary-button"
                disabled={m.isPending}
                onClick={closeRemoval}
              >
                Cancel
              </button>
              <button
                type="button"
                className="admin-destructive-button"
                disabled={m.isPending}
                onClick={() =>
                  void send(
                    {
                      type: 'quick-reply.disable',
                      shopId,
                      expectedVersion: removing.version,
                      payload: { id: removing.id },
                    },
                    'Quick reply removed.',
                    () => setRemoving(null),
                  )
                }
              >
                {m.isPending ? 'Removing…' : 'Remove quick reply'}
              </button>
            </div>
          </>
        ) : null}
      </AdminDialog>
    </>
  );
}

export function QuickRepliesPage() {
  const { scope, principal } = useShopScope();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  return (
    <WhatsAppFrame
      title="Quick Replies"
      description="Manage reusable replies for Operations workers."
    >
      {shopId ? (
        <QuickReplyManager key={`${principal.employeeId}:${shopId}`} shopId={shopId} />
      ) : (
        <EmptyState title="Select a shop" description="Choose a shop to manage quick replies." />
      )}
    </WhatsAppFrame>
  );
}
