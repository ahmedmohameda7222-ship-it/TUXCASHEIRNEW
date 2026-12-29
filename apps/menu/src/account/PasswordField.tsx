import { Eye, EyeOff } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef } from 'react';

type CursorSelection = { start: number; end: number; direction: 'forward' | 'backward' | 'none' };

function readCursor(input: HTMLInputElement | null): CursorSelection | null {
  if (input?.selectionStart == null || input.selectionEnd == null) return null;
  return {
    start: input.selectionStart,
    end: input.selectionEnd,
    direction: input.selectionDirection ?? 'none',
  };
}

type PasswordFieldProps = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'id'> & {
  label: string;
};

/** One independent visibility toggle; the input and browser autofill semantics stay intact. */
export function PasswordField({ label, disabled, ...props }: PasswordFieldProps) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const selection = useRef<CursorSelection | null>(null);
  const pointerSelection = useRef<CursorSelection | null>(null);
  const [visible, setVisible] = useState(false);

  useLayoutEffect(() => {
    const saved = selection.current;
    selection.current = null;
    const input = inputRef.current;
    if (!saved || !input) return;
    const value = input.value;
    input.setSelectionRange(saved.start, saved.end, saved.direction);
    // Chromium 151 may reset the selection to zero after the layout effect
    // when the input type changes. Repair only that one transient reset, and
    // never move focus away from the toggle for keyboard users.
    const frame = requestAnimationFrame(() => {
      if (
        inputRef.current === input &&
        document.activeElement === input &&
        input.value === value &&
        input.selectionStart === 0 &&
        input.selectionEnd === 0 &&
        (saved.start !== 0 || saved.end !== 0)
      )
        input.setSelectionRange(saved.start, saved.end, saved.direction);
    });
    return () => cancelAnimationFrame(frame);
  }, [visible]);

  const toggle = () => {
    // Older Chromium can reset the password selection between pointerdown and click.
    selection.current = pointerSelection.current ?? readCursor(inputRef.current);
    pointerSelection.current = null;
    setVisible((previous) => !previous);
  };

  return (
    <div className="tux-password-field">
      <label htmlFor={id}>{label}</label>
      <div className="tux-password-control">
        <input
          {...props}
          ref={inputRef}
          id={id}
          disabled={disabled}
          type={visible ? 'text' : 'password'}
        />
        <button
          type="button"
          className="tux-password-toggle"
          aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          aria-pressed={visible}
          disabled={disabled}
          onPointerDown={(event) => {
            // Keep the text cursor and mobile keyboard when someone taps the eye from the field.
            // A keyboard user can still move focus to the button normally.
            pointerSelection.current = null;
            if (document.activeElement === inputRef.current) {
              pointerSelection.current = readCursor(inputRef.current);
              event.preventDefault();
            }
          }}
          onPointerCancel={() => {
            pointerSelection.current = null;
          }}
          onKeyDown={() => {
            pointerSelection.current = null;
          }}
          onClick={toggle}
        >
          {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}
