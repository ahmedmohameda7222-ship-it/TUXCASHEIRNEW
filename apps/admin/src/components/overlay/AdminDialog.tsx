import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';

export type AdminDialogVariant = 'dialog' | 'sheet';

export type AdminDialogProps = {
  open: boolean;
  title: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  variant?: AdminDialogVariant;
  size?: 'default' | 'wide';
  /** Full viewport form on compact screens, independent of desktop width. */
  mobilePresentation?: 'sheet' | 'fullscreen';
  destructive?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  onOpenChange(open: boolean): void;
};

// A native top-layer modal makes background controls inert, but iOS can still
// scroll the document behind it when the keyboard or scroll boundary moves.
// Share the lock across dialogs so nested confirmation sheets cannot unlock it.
let scrollLockDepth = 0;
let restoreDocumentScroll: (() => void) | null = null;

function lockDocumentScroll(): () => void {
  if (scrollLockDepth++ === 0) {
    const root = document.documentElement;
    const body = document.body;
    const x = window.scrollX;
    const y = window.scrollY;
    const width = root.clientWidth;
    const locks: [HTMLElement, Record<string, string>][] = [
      [root, { overflow: 'hidden', 'overscroll-behavior': 'none' }],
      [
        body,
        {
          overflow: 'hidden',
          position: 'fixed',
          top: `${-y}px`,
          left: `${-x}px`,
          width: `${width}px`,
          'overscroll-behavior': 'none',
        },
      ],
    ];
    const previous = locks.flatMap(([node, properties]) =>
      Object.entries(properties).map(([name, value]) => {
        const old = node.style.getPropertyValue(name);
        const priority = node.style.getPropertyPriority(name);
        node.style.setProperty(name, value);
        return { node, name, old, priority };
      }),
    );
    restoreDocumentScroll = () => {
      for (const { node, name, old, priority } of previous) {
        if (old) node.style.setProperty(name, old, priority);
        else node.style.removeProperty(name);
      }
      window.scrollTo({ left: x, top: y, behavior: 'instant' });
    };
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--scrollLockDepth === 0) {
      restoreDocumentScroll?.();
      restoreDocumentScroll = null;
    }
  };
}

function bindVisualViewport(dialog: HTMLDialogElement): () => void {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};
  const update = () => {
    dialog.style.setProperty('--admin-dialog-viewport-height', `${viewport.height}px`);
    dialog.style.setProperty('--admin-dialog-viewport-top', `${Math.max(0, viewport.offsetTop)}px`);
    dialog.style.setProperty(
      '--admin-dialog-viewport-bottom',
      `${Math.max(0, window.innerHeight - viewport.offsetTop - viewport.height)}px`,
    );
  };
  update();
  viewport.addEventListener('resize', update);
  viewport.addEventListener('scroll', update);
  return () => {
    viewport.removeEventListener('resize', update);
    viewport.removeEventListener('scroll', update);
    for (const key of ['height', 'top', 'bottom'])
      dialog.style.removeProperty(`--admin-dialog-viewport-${key}`);
  };
}

export function AdminDialog({
  open,
  title,
  description,
  children,
  footer,
  variant = 'dialog',
  size = 'default',
  mobilePresentation = size === 'wide' ? 'fullscreen' : 'sheet',
  destructive = false,
  initialFocusRef,
  onOpenChange,
}: AdminDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (!open) {
      if (dialog.open) dialog.close();
      return;
    }

    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const unlock = lockDocumentScroll();
    const unbindViewport = bindVisualViewport(dialog);
    if (!dialog.open) dialog.showModal();

    // Do not open the software keyboard on entry to a form. Focus the heading
    // unless the caller deliberately chooses a suitable focus target.
    (initialFocusRef?.current ?? headingRef.current)?.focus({ preventScroll: true });

    return () => {
      if (dialog.open) dialog.close();
      unbindViewport();
      unlock();
      restoreFocusRef.current?.focus({ preventScroll: true });
    };
  }, [initialFocusRef, open]);

  return (
    <dialog
      ref={dialogRef}
      role="dialog"
      className={`admin-dialog admin-dialog--${variant} admin-dialog--${size}${mobilePresentation === 'fullscreen' ? ' admin-dialog--fullscreen' : ''}${destructive ? ' is-destructive' : ''}`}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        onOpenChange(false);
      }}
      onClose={() => {
        if (open) onOpenChange(false);
      }}
    >
      <div className="admin-dialog__surface">
        <header className="admin-dialog__header">
          <div className="admin-dialog__heading-row">
            <h2 ref={headingRef} id={titleId} tabIndex={-1}>
              {title}
            </h2>
            {variant === 'sheet' ? (
              <button
                type="button"
                className="admin-dialog__dismiss"
                aria-label="Close dialog"
                onClick={() => onOpenChange(false)}
              >
                <X size={20} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          {description ? <p id={descriptionId}>{description}</p> : null}
        </header>
        {children ? <div className="admin-dialog__body">{children}</div> : null}
        {footer ? <footer className="admin-dialog__footer">{footer}</footer> : null}
      </div>
    </dialog>
  );
}

export function ConfirmationDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  pending = false,
  destructive = false,
  onConfirm,
  onOpenChange,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  pending?: boolean;
  destructive?: boolean;
  onConfirm(): void | Promise<void>;
  onOpenChange(open: boolean): void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <AdminDialog
      open={open}
      title={title}
      description={description}
      destructive={destructive}
      initialFocusRef={cancelRef}
      onOpenChange={onOpenChange}
      footer={
        <>
          <button
            ref={cancelRef}
            className="admin-secondary-button"
            type="button"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            {cancelLabel}
          </button>
          <button
            className={destructive ? 'admin-destructive-button' : 'admin-primary-button'}
            type="button"
            disabled={pending}
            onClick={() => void onConfirm()}
          >
            {pending ? 'Working…' : confirmLabel}
          </button>
        </>
      }
    />
  );
}
