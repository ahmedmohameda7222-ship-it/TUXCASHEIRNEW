import { readFileSync } from 'node:fs';
import { parseSystemAccentColor } from '@tux/domain';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SystemColorPickerDialog } from './SystemColorPickerDialog';

const source = readFileSync(new URL('./SystemColorPickerDialog.tsx', import.meta.url), 'utf8');

function renderDialog(saving = false, saveError: string | null = null) {
  return renderToStaticMarkup(
    <SystemColorPickerDialog
      savedAccentColor={parseSystemAccentColor('#1E3A8A')}
      defaultPreviewColor={parseSystemAccentColor('#1F6B52')}
      saving={saving}
      saveError={saveError}
      onPreview={() => undefined}
      onSave={async () => undefined}
      onCancel={() => undefined}
    />,
  );
}

describe('SystemColorPickerDialog', () => {
  it('renders the preview and presets with the advanced settings collapsed by default', () => {
    const markup = renderDialog();

    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-modal="true"');
    expect(markup).toContain('Choose system color');
    expect(markup.match(/type="color"/g)).toHaveLength(1);
    expect(markup).not.toContain('type="text"');
    expect(markup).not.toContain('type="number"');
    expect(markup).toContain('Advanced settings');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('aria-controls="system-color-advanced-fields"');
    expect(markup).toContain('Current color');
    expect(markup).toContain('#1E3A8A');
    expect(markup).not.toContain('Pick from screen');
    expect(markup).toContain('Color presets');
    expect(markup).toContain('Ocean color');
    expect(markup).toContain('Reset to TUX default');
    expect(markup).toContain('Cancel');
    expect(markup).toContain('Save');
    expect(markup).not.toContain('type="checkbox"');
  });

  it('disables every mutating control while saving and keeps Escape guarded in flight', () => {
    const markup = renderDialog(true);

    expect(markup.match(/disabled=""/g)?.length ?? 0).toBeGreaterThanOrEqual(6);
    expect(markup).toContain('<fieldset class="system-color-swatches" disabled="">');
    expect(source).toContain('<fieldset className="system-color-rgb-fieldset" disabled={saving}>');
    expect(markup).toContain('Saving…');
    expect(source).toMatch(/if \(saving\) return;/);
    expect(source).toMatch(/event\.key === 'Escape'/);
  });

  it('connects validation errors to inputs and announces save failures', () => {
    expect(source).toContain(
      "aria-describedby={hexError === null ? undefined : 'system-color-hex-error'}",
    );
    expect(source).toMatch(
      /aria-describedby=\{\s*rgbError === null \? undefined : 'system-color-rgb-error'\s*\}/,
    );
    expect(source).toContain('id="system-color-hex-error"');
    expect(source).toContain('id="system-color-rgb-error"');

    const markup = renderDialog(false, 'Could not save system color. Try again.');
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('aria-live="polite"');
    expect(markup).toContain('Could not save system color. Try again.');
  });

  it('uses one synchronized draft for native, HEX, RGB, reset, and eyedropper changes', () => {
    expect(source).toContain('parseHexDraft');
    expect(source).toContain('rgbToSystemAccentColor');
    expect(source).toContain('systemAccentColorToRgb');
    expect(source).toContain('EyeDropper');
    expect(source).toContain('setDraftAccentColor(null)');
    expect(source).toContain('onPreview(null)');
  });

  it('returns focus to the persistent operator trigger when the modal closes', () => {
    expect(source).toContain("document.querySelector<HTMLElement>('.operator-trigger')");
    expect(source).toContain('returnFocusTarget?.focus();');
  });
});
