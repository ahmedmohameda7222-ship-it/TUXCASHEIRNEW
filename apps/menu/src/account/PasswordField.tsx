import { Eye, EyeOff } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef } from 'react';

type PasswordFieldProps = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'id'> & {
  label: string;
};

/** One independent visibility toggle; the input and browser autofill semantics stay intact. */
export function PasswordField({ label, disabled, ...props }: PasswordFieldProps) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const selection = useRef<{
    start: number;
    end: number;
    direction: 'forward' | 'backward' | 'none';
  } | null>(null);
  const [visible, setVisible] = useState(false);

  useLayoutEffect(() => {
    const saved = selection.current;
    selection.current = null;
    if (saved) inputRef.current?.setSelectionRange(saved.start, saved.end, saved.direction);
  }, [visible]);

  const toggle = () => {
    const input = inputRef.current;
    if (input?.selectionStart != null && input.selectionEnd != null)
      selection.current = {
        start: input.selectionStart,
        end: input.selectionEnd,
        direction: input.selectionDirection ?? 'none',
      };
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
            if (document.activeElement === inputRef.current) event.preventDefault();
          }}
          onClick={toggle}
        >
          {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}
