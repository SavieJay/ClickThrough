'use client';

import {
  ELEMENT_FONTS,
  renderMergeTags,
  type Interaction,
  type InteractionConfig,
} from '@clickthrough/shared';

const SAMPLE = {
  viewer: { first_name: 'Alex', name: 'Alex Rivera', email: 'alex@example.com' },
  account: { company: 'Acme' },
  param: {},
};

/** Lightweight, static rendering of an element on the editor canvas. */
export function ElementPreview({ it }: { it: Interaction }) {
  const s = it.style;
  const box: React.CSSProperties = {
    background: s.background,
    color: s.color,
    borderColor: s.borderColor,
    borderWidth: s.borderWidth,
    borderStyle: s.borderWidth ? 'solid' : undefined,
    borderRadius: s.radius,
    fontSize: s.fontSize,
    fontWeight: s.fontWeight as React.CSSProperties['fontWeight'],
    fontFamily:
      s.fontFamily && Object.prototype.hasOwnProperty.call(ELEMENT_FONTS, s.fontFamily)
        ? ELEMENT_FONTS[s.fontFamily as keyof typeof ELEMENT_FONTS] || undefined
        : undefined,
    opacity: s.opacity,
    padding: s.padding,
    boxShadow: s.shadow ? '0 4px 16px rgba(0,0,0,.25)' : undefined,
  };
  const c = it.config as Record<string, unknown>;
  const card =
    'h-full w-full overflow-hidden rounded-lg bg-white/95 p-3 text-left text-[13px] text-slate-900 shadow';

  if (it.type.startsWith('question.')) {
    const q = c as InteractionConfig<'question.multiple_choice'>;
    return (
      <div className={card} style={box}>
        <div className="font-semibold">{renderMergeTags(q.prompt ?? '', SAMPLE)}</div>
        {it.type === 'question.multiple_choice' && (
          <ul className="mt-2 space-y-1">
            {q.options.map((o) => (
              <li
                key={o.id}
                className={`rounded border px-2 py-1 ${o.correct ? 'border-green-500' : 'border-slate-300'}`}
              >
                {o.label}
              </li>
            ))}
          </ul>
        )}
        {it.type === 'question.true_false' && (
          <div className="mt-2 flex gap-2">
            <span className="rounded border px-2 py-1">{String(c.trueLabel ?? 'True')}</span>
            <span className="rounded border px-2 py-1">{String(c.falseLabel ?? 'False')}</span>
          </div>
        )}
        {it.type === 'question.rating' && (
          <div className="mt-2 tracking-widest">
            {c.mode === 'nps' ? '0 1 2 3 4 5 6 7 8 9 10' : '★'.repeat(Number(c.scale ?? 5))}
          </div>
        )}
        {it.type === 'question.free_text' && (
          <div className="mt-2 h-8 rounded border border-slate-300" />
        )}
        {['question.audio', 'question.video', 'question.drawing'].includes(it.type) && (
          <div className="mt-2 rounded border border-dashed border-slate-400 px-2 py-1 text-slate-500">
            Recorder
          </div>
        )}
      </div>
    );
  }
  switch (it.type) {
    case 'button':
      return (
        <div
          className="flex h-full w-full items-center justify-center rounded-lg bg-indigo-600 px-2 text-sm font-medium text-white"
          style={box}
        >
          {renderMergeTags(String(c.label ?? ''), SAMPLE)}
        </div>
      );
    case 'hotspot':
      return (
        <div
          className="h-full w-full rounded-full border-2 border-white bg-white/20 shadow-[0_0_0_3px_rgba(79,70,229,.6)]"
          style={box}
        />
      );
    case 'text':
      return (
        <div
          className="h-full w-full whitespace-pre-wrap rounded bg-black/55 p-2 text-white"
          style={{ ...box, textAlign: c.align as 'left' }}
        >
          {renderMergeTags(String(c.text ?? ''), SAMPLE)}
        </div>
      );
    case 'image':
      return (
        <img
          src={String(c.url)}
          alt={String(c.alt ?? '')}
          className="h-full w-full object-contain"
          style={box}
        />
      );
    case 'shape':
      return (
        <div
          className="h-full w-full border-2 border-white"
          style={{
            ...box,
            borderRadius: c.shape === 'ellipse' ? '50%' : box.borderRadius,
            background: box.background ?? 'rgba(255,255,255,.15)',
          }}
        />
      );
    case 'drawing': {
      const paths = (c.paths as { d: string; stroke: string; width: number }[]) ?? [];
      return (
        <svg
          viewBox={String(c.viewBox ?? '0 0 100 100')}
          className="h-full w-full"
          preserveAspectRatio="none"
          aria-hidden
        >
          {paths.map((p, i) => (
            <path
              key={i}
              d={p.d}
              stroke={p.stroke}
              strokeWidth={p.width}
              fill="none"
              strokeLinecap="round"
            />
          ))}
        </svg>
      );
    }
    case 'form':
      return (
        <div className={card} style={box}>
          <div className="font-semibold">{String(c.heading ?? '')}</div>
          {((c.fields as { id: string; label: string }[]) ?? []).map((f) => (
            <div key={f.id} className="mt-1.5">
              <div className="text-[11px] text-slate-600">{f.label}</div>
              <div className="h-5 rounded border border-slate-300" />
            </div>
          ))}
        </div>
      );
    default:
      return (
        <div className={card} style={box}>
          <div className="font-semibold">{String(c.heading ?? c.label ?? it.title ?? it.type)}</div>
          <div className="text-xs text-slate-500">{it.type}</div>
        </div>
      );
  }
}
