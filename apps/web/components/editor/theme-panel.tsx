'use client';

import type { Theme } from '@clickthrough/shared';
import {
  ColorField,
  NumberField,
  Section,
  SelectField,
  TextArea,
  TextField,
  Toggle,
} from './fields';
import { useEditor } from './store';

const CONTROL_LABELS: Record<keyof Theme['controls'], string> = {
  playPause: 'Play / pause',
  progress: 'Progress bar',
  volume: 'Volume',
  speed: 'Playback speed',
  captions: 'Captions',
  fullscreen: 'Fullscreen',
  chapters: 'Chapters menu',
};

export function ThemePanel() {
  const theme = useEditor((s) => s.doc.theme);
  const change = useEditor((s) => s.change);
  const set = (patch: Partial<Theme>) =>
    change(
      (d) => ({ ...d, theme: { ...d.theme, ...patch } }),
      `theme:${Object.keys(patch).join(',')}`,
    );
  return (
    <div className="flex flex-col gap-4 p-3" aria-label="Theme">
      <Section title="Colors">
        <ColorField
          label="Accent"
          value={theme.primaryColor}
          onChange={(primaryColor) => /^#[0-9a-f]{6}$/i.test(primaryColor) && set({ primaryColor })}
        />
        <ColorField
          label="Panel text"
          value={theme.textColor}
          onChange={(textColor) => /^#[0-9a-f]{6}$/i.test(textColor) && set({ textColor })}
        />
        <ColorField
          label="Panel background"
          value={theme.backgroundColor}
          onChange={(backgroundColor) =>
            /^#[0-9a-f]{6}$/i.test(backgroundColor) && set({ backgroundColor })
          }
        />
      </Section>
      <Section title="Type & shape">
        <SelectField
          label="Font"
          value={theme.fontFamily}
          options={[
            { value: 'system', label: 'System sans' },
            { value: 'serif', label: 'Serif' },
            { value: 'mono', label: 'Monospace' },
            { value: 'rounded', label: 'Rounded' },
          ]}
          onChange={(fontFamily) => set({ fontFamily })}
        />
        <NumberField
          label="Corner radius"
          suffix="px"
          min={0}
          max={32}
          value={theme.radius}
          onChange={(radius) => set({ radius })}
        />
      </Section>
      <Section title="Logo">
        <TextField
          label="Logo URL"
          value={theme.logoUrl}
          onChange={(v) => set({ logoUrl: v || null })}
          hint="https:// image, shown over the video."
        />
        <SelectField
          label="Position"
          value={theme.logoPosition}
          options={[
            { value: 'top-left', label: 'Top left' },
            { value: 'top-right', label: 'Top right' },
            { value: 'bottom-left', label: 'Bottom left' },
            { value: 'bottom-right', label: 'Bottom right' },
          ]}
          onChange={(logoPosition) => set({ logoPosition })}
        />
        <Toggle
          label="Hide platform branding"
          checked={theme.hideBranding}
          onChange={(hideBranding) => set({ hideBranding })}
          hint="Available on plans with white-label."
        />
      </Section>
      <Section title="Player controls">
        {(Object.keys(CONTROL_LABELS) as (keyof Theme['controls'])[]).map((k) => (
          <Toggle
            key={k}
            label={CONTROL_LABELS[k]}
            checked={theme.controls[k]}
            onChange={(v) => set({ controls: { ...theme.controls, [k]: v } })}
          />
        ))}
      </Section>
      <Section title="Custom CSS">
        <TextArea
          label="CSS"
          mono
          rows={6}
          value={theme.customCss}
          onChange={(customCss) => set({ customCss })}
          hint="Scoped to the player and sanitized on save: no @import, url() or expressions."
        />
      </Section>
    </div>
  );
}
