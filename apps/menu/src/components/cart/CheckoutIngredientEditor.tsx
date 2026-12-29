import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { resolveMenuIngredientRemovals } from '@/context/menuProjection';
import './checkout-ingredients.css';

type Ingredient = { id: string; label: string };

export function CheckoutIngredientEditor({
  available,
  selected,
  disabled,
  onChange,
}: {
  available: readonly Ingredient[];
  selected: readonly Ingredient[];
  disabled: boolean;
  onChange: (selection: readonly Ingredient[]) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!available.length) return null;
  const valid = resolveMenuIngredientRemovals(available, selected);
  return (
    <div className="checkout-ingredient-editor">
      <button
        type="button"
        className="v14-cart-text"
        aria-expanded={open}
        disabled={disabled || valid === null}
        onClick={() => setOpen(!open)}
      >
        Edit ingredients
      </button>
      {open && (
        <div
          className="checkout-ingredient-options"
          role="group"
          aria-label="Removable ingredients"
        >
          <p>Optional ingredients in this product</p>
          {available.map((entry) => {
            const removed = selected.some((current) => current.id === entry.id);
            return (
              <button
                type="button"
                key={entry.id}
                disabled={disabled || valid === null}
                aria-label={`${removed ? 'Restore' : 'Remove'} ${entry.label}`}
                aria-pressed={removed}
                data-removed={removed}
                onClick={() => {
                  if (valid === null) return;
                  const next = available.filter((option) =>
                    option.id === entry.id
                      ? !removed
                      : valid.some((current) => current.id === option.id),
                  );
                  onChange(next);
                }}
              >
                <span>{entry.label}</span>
                {removed ? (
                  <Plus size={18} aria-hidden="true" />
                ) : (
                  <Minus size={18} aria-hidden="true" />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
