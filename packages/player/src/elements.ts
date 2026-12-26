/**
 * Renders interaction elements. Every string from the manifest is inserted as text,
 * merge tags are resolved to plain text, and URLs are restricted to http(s)/mailto/tel.
 */
import { ELEMENT_FONTS } from '@clickthrough/shared/fonts';
import type { Interaction, InteractionConfig } from '@clickthrough/shared';
import type { AnswerResult } from './client';
import { h, svg } from './dom';
import type { T } from './i18n';

export interface ElementContext {
  t: T;
  merge(text: string | null | undefined): string;
  /** Submit an answer; resolves to the graded result, or throws with a message. */
  answer(it: Interaction, answer: Record<string, unknown>): Promise<AnswerResult>;
  /** Upload a recording/drawing; resolves to a file key. */
  upload(it: Interaction, blob: Blob): Promise<string>;
  /** The viewer is done with a blocking element (answered/skipped/closed). */
  done(it: Interaction, result?: { optionIds?: string[] }): void;
  click(it: Interaction): void;
  recommendation(resultIds: string[]): string | null;
  /** Live region announcement for screen readers. */
  announce(msg: string): void;
  blocking: boolean;
}

export const safeHref = (u: unknown): string | null =>
  typeof u === 'string' && /^(https?:\/\/|mailto:|tel:)/i.test(u.trim()) ? u.trim() : null;

let uidSeq = 0;
const uid = (p: string) => `ct-${p}-${++uidSeq}`;

function card(it: Interaction, ctx: ElementContext, heading: string, ...children: (Node | null)[]) {
  const id = uid('h');
  const el = h('div', {
    class: 'ct-card',
    role: ctx.blocking ? 'dialog' : 'group',
    'aria-modal': ctx.blocking ? 'true' : null,
    'aria-labelledby': id,
  });
  el.appendChild(h('h2', { id }, heading));
  for (const c of children) if (c) el.appendChild(c);
  return el;
}

function feedbackBox() {
  return h('div', { class: 'ct-feedback', role: 'status', hidden: true });
}

function showFeedback(box: HTMLElement, text: string, tone: 'ok' | 'bad' | 'neutral') {
  box.hidden = false;
  box.className = `ct-feedback${tone === 'ok' ? ' ct-ok' : tone === 'bad' ? ' ct-bad' : ''}`;
  box.textContent = text;
}

const errText = (e: unknown, t: T) =>
  e instanceof Error && e.message ? e.message : t('networkError');

/**
 * Shared submit flow for questions: grade, show feedback, allow retries, then Continue.
 * `collect` returns the answer or null (with its own validation message).
 */
function questionFlow(
  it: Interaction,
  ctx: ElementContext,
  form: HTMLFormElement,
  collect: () => Record<string, unknown> | null,
  onResult?: (r: AnswerResult) => void,
) {
  const cfg = it.config as { submitLabel?: string; mustAnswerToContinue?: boolean };
  const fb = feedbackBox();
  const err = h('p', { class: 'ct-error', role: 'alert', hidden: true });
  const submit = h(
    'button',
    { class: 'ct-btn', type: 'submit' },
    cfg.submitLabel || ctx.t('submit'),
  );
  const cont = h('button', { class: 'ct-btn', type: 'button', hidden: true }, ctx.t('continue'));
  const skip =
    ctx.blocking && !cfg.mustAnswerToContinue && !(it.config as { required?: boolean }).required
      ? h(
          'button',
          { class: 'ct-btn ct-ghost', type: 'button', on: { click: () => ctx.done(it) } },
          ctx.t('skip'),
        )
      : null;
  let lastOptions: string[] | undefined;
  cont.addEventListener('click', () => ctx.done(it, { optionIds: lastOptions }));
  form.append(err, fb, h('div', { class: 'ct-row' }, submit, cont, skip));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.hidden = true;
    const answer = collect();
    if (!answer) return;
    submit.disabled = true;
    submit.textContent = ctx.t('saving');
    try {
      const r = await ctx.answer(it, answer);
      lastOptions = answer.optionIds as string[] | undefined;
      onResult?.(r);
      const graded = r.isCorrect !== null;
      const msg = [
        graded ? (r.isCorrect ? ctx.t('correct') : ctx.t('incorrect')) : ctx.t('answerSaved'),
        r.feedback,
      ]
        .filter(Boolean)
        .join(' ');
      const retry = graded && !r.isCorrect && r.attemptsLeft > 0;
      showFeedback(
        fb,
        retry ? `${msg} ${ctx.t('attemptsLeft', { n: r.attemptsLeft })}` : msg,
        graded ? (r.isCorrect ? 'ok' : 'bad') : 'neutral',
      );
      ctx.announce(msg);
      if (retry) {
        submit.disabled = false;
        submit.textContent = ctx.t('tryAgain');
      } else {
        submit.hidden = true;
        skip?.remove();
        for (const inp of Array.from(
          form.querySelectorAll<HTMLInputElement>('input,textarea,select'),
        ))
          inp.disabled = true;
        if (!ctx.blocking && !graded && !r.feedback) return;
        cont.hidden = false;
        cont.focus();
      }
    } catch (ex) {
      submit.disabled = false;
      submit.textContent = cfg.submitLabel || ctx.t('submit');
      err.hidden = false;
      err.textContent = errText(ex, ctx.t);
    }
  });
}

function multipleChoice(it: Interaction<'question.multiple_choice'>, ctx: ElementContext) {
  const c = it.config;
  const name = uid('mc');
  const options = c.shuffle ? [...c.options].sort(() => Math.random() - 0.5) : c.options;
  const fs = h('fieldset', {});
  const rows = options.map((o) => {
    const input = h('input', { type: c.multiple ? 'checkbox' : 'radio', name, value: o.id });
    const label = h('label', { class: 'ct-opt' }, input, ctx.merge(o.label));
    fs.appendChild(label);
    return { o, input, label };
  });
  const form = h('form', { novalidate: true }, fs);
  const el = card(it, ctx, ctx.merge(c.prompt), form);
  fs.setAttribute('aria-labelledby', el.querySelector('h2')!.id);
  questionFlow(
    it,
    ctx,
    form,
    () => {
      const ids = rows.filter((r) => r.input.checked).map((r) => r.o.id);
      if (!ids.length) {
        const e = form.querySelector<HTMLElement>('.ct-error')!;
        e.hidden = false;
        e.textContent = ctx.t('selectOne');
        return null;
      }
      return { optionIds: ids };
    },
    (r) => {
      const right = new Set((r.correctAnswer?.optionIds as string[] | undefined) ?? []);
      for (const row of rows) {
        row.label.classList.toggle('ct-right', right.has(row.o.id));
        row.label.classList.toggle(
          'ct-wrong',
          r.isCorrect === false && row.input.checked && !right.has(row.o.id),
        );
      }
    },
  );
  return el;
}

function trueFalse(it: Interaction<'question.true_false'>, ctx: ElementContext) {
  const c = it.config;
  const name = uid('tf');
  const yes = h('input', { type: 'radio', name, value: 'true' });
  const no = h('input', { type: 'radio', name, value: 'false' });
  const fs = h(
    'fieldset',
    {},
    h('label', { class: 'ct-opt' }, yes, ctx.merge(c.trueLabel || 'True')),
    h('label', { class: 'ct-opt' }, no, ctx.merge(c.falseLabel || 'False')),
  );
  const form = h('form', { novalidate: true }, fs);
  const el = card(it, ctx, ctx.merge(c.prompt), form);
  fs.setAttribute('aria-labelledby', el.querySelector('h2')!.id);
  questionFlow(it, ctx, form, () => {
    if (!yes.checked && !no.checked) {
      const e = form.querySelector<HTMLElement>('.ct-error')!;
      e.hidden = false;
      e.textContent = ctx.t('selectOne');
      return null;
    }
    return { value: yes.checked };
  });
  return el;
}

function freeText(it: Interaction<'question.free_text'>, ctx: ElementContext) {
  const c = it.config;
  const id = uid('ft');
  const input = c.multiline
    ? h('textarea', {
        id,
        class: 'ct-input',
        rows: 3,
        maxlength: c.maxLength,
        placeholder: c.placeholder ?? '',
      })
    : h('input', {
        id,
        class: 'ct-input',
        type: 'text',
        maxlength: c.maxLength,
        placeholder: c.placeholder ?? '',
      });
  const form = h(
    'form',
    { novalidate: true },
    h('label', { class: 'ct-sr', for: id }, ctx.merge(c.prompt)),
    input,
  );
  const el = card(it, ctx, ctx.merge(c.prompt), form);
  questionFlow(it, ctx, form, () => {
    const text = (input as HTMLInputElement).value.trim();
    if (!text) {
      const e = form.querySelector<HTMLElement>('.ct-error')!;
      e.hidden = false;
      e.textContent = ctx.t('required');
      return null;
    }
    return { text };
  });
  return el;
}

function rating(it: Interaction<'question.rating'>, ctx: ElementContext) {
  const c = it.config;
  const name = uid('rt');
  const values =
    c.mode === 'nps'
      ? Array.from({ length: 11 }, (_, i) => i)
      : Array.from({ length: c.scale }, (_, i) => i + 1);
  const scale = h('div', { class: 'ct-scale' });
  const inputs = values.map((v) => {
    const input = h('input', {
      type: 'radio',
      name,
      value: v,
      'aria-label': c.mode === 'stars' ? `${v} / ${c.scale}` : String(v),
    });
    scale.appendChild(h('label', {}, input, c.mode === 'stars' ? '★'.repeat(1) + v : String(v)));
    return input;
  });
  const fs = h('fieldset', {}, scale);
  if (c.lowLabel || c.highLabel)
    fs.appendChild(
      h(
        'div',
        { class: 'ct-scale-labels', 'aria-hidden': 'true' },
        h('span', {}, c.lowLabel ?? ''),
        h('span', {}, c.highLabel ?? ''),
      ),
    );
  const form = h('form', { novalidate: true }, fs);
  const el = card(it, ctx, ctx.merge(c.prompt), form);
  fs.setAttribute('aria-labelledby', el.querySelector('h2')!.id);
  questionFlow(it, ctx, form, () => {
    const chosen = inputs.find((i) => i.checked);
    if (!chosen) {
      const e = form.querySelector<HTMLElement>('.ct-error')!;
      e.hidden = false;
      e.textContent = ctx.t('selectOne');
      return null;
    }
    return { value: Number(chosen.value) };
  });
  return el;
}

/** Audio/video answer via MediaRecorder, uploaded before submitting. */
function recording(it: Interaction<'question.audio' | 'question.video'>, ctx: ElementContext) {
  const c = it.config;
  const video = it.type === 'question.video';
  const status = h('p', { role: 'status', class: 'ct-feedback', hidden: true });
  const preview = video
    ? h('video', { class: 'ct-media-el', controls: true, playsinline: true, hidden: true })
    : h('audio', { controls: true, hidden: true });
  const rec = h('button', { class: 'ct-btn ct-ghost', type: 'button' }, ctx.t('record'));
  let blob: Blob | null = null;
  let recorder: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (recorder?.state === 'recording') recorder.stop();
    stream?.getTracks().forEach((tr) => tr.stop());
    if (timer) clearInterval(timer);
  };
  rec.addEventListener('click', async () => {
    if (recorder?.state === 'recording') return stop();
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      showFeedback(status, ctx.t('micDenied'), 'bad');
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
    } catch {
      showFeedback(status, ctx.t('micDenied'), 'bad');
      return;
    }
    const chunks: Blob[] = [];
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = () => {
      blob = new Blob(chunks, {
        type: (recorder?.mimeType || (video ? 'video/webm' : 'audio/webm')).split(';')[0],
      });
      preview.src = URL.createObjectURL(blob);
      preview.hidden = false;
      rec.textContent = ctx.t('reRecord');
      status.hidden = true;
    };
    recorder.start(1000);
    let s = 0;
    rec.textContent = ctx.t('stopRecording');
    showFeedback(status, ctx.t('recording', { s }), 'neutral');
    timer = setInterval(() => {
      s++;
      status.textContent = ctx.t('recording', { s });
      if (s >= c.maxDurationSec) stop();
    }, 1000);
  });
  const form = h('form', { novalidate: true }, h('div', { class: 'ct-row' }, rec), status, preview);
  const el = card(it, ctx, ctx.merge(c.prompt), form);
  questionFlow(it, ctx, form, () => {
    if (!blob) {
      showFeedback(status, ctx.t('required'), 'bad');
      return null;
    }
    return { __blob: blob } as Record<string, unknown>;
  });
  return el;
}

function drawingQuestion(it: Interaction<'question.drawing'>, ctx: ElementContext) {
  const canvas = h('canvas', {
    class: 'ct-canvas',
    width: 600,
    height: 300,
    role: 'img',
    'aria-label': ctx.t('drawHere'),
    tabindex: 0,
  });
  const g = canvas.getContext('2d');
  let drawn = false;
  const pos = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    return [
      ((e.clientX - r.left) / r.width) * canvas.width,
      ((e.clientY - r.top) / r.height) * canvas.height,
    ] as const;
  };
  const clear = () => {
    if (!g) return;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    drawn = false;
  };
  clear();
  canvas.addEventListener('pointerdown', (e) => {
    if (!g) return;
    canvas.setPointerCapture(e.pointerId);
    g.strokeStyle = '#111827';
    g.lineWidth = 3;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(...pos(e));
    const move = (ev: PointerEvent) => {
      g.lineTo(...pos(ev));
      g.stroke();
      drawn = true;
    };
    const up = () => {
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
  });
  const form = h(
    'form',
    { novalidate: true },
    canvas,
    h(
      'div',
      { class: 'ct-row' },
      h(
        'button',
        { class: 'ct-btn ct-ghost', type: 'button', on: { click: clear } },
        ctx.t('clear'),
      ),
    ),
  );
  const el = card(it, ctx, ctx.merge(it.config.prompt), form);
  questionFlow(it, ctx, form, () => {
    if (!drawn) {
      const e = form.querySelector<HTMLElement>('.ct-error')!;
      e.hidden = false;
      e.textContent = ctx.t('required');
      return null;
    }
    return { __canvas: canvas } as Record<string, unknown>;
  });
  return el;
}

function formEl(it: Interaction<'form'>, ctx: ElementContext) {
  const c = it.config;
  const form = h('form', { novalidate: true });
  if (c.description) form.appendChild(h('p', {}, ctx.merge(c.description)));
  const inputs = new Map<string, HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>();
  for (const f of c.fields) {
    const id = uid('f');
    const label = h(
      'label',
      { for: id },
      ctx.merge(f.label),
      f.required ? h('span', { 'aria-hidden': 'true' }, ' *') : null,
    );
    let input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    const common = {
      id,
      name: f.id,
      required: f.required,
      'aria-required': f.required ? 'true' : null,
      placeholder: f.placeholder ?? null,
    };
    if (f.type === 'textarea') input = h('textarea', { ...common, rows: 3 });
    else if (f.type === 'select') {
      input = h(
        'select',
        { id, name: f.id, required: f.required },
        h('option', { value: '' }, '—'),
      );
      for (const o of f.options ?? []) input.appendChild(h('option', { value: o }, o));
    } else if (f.type === 'checkbox') {
      input = h('input', { ...common, type: 'checkbox' });
      form.appendChild(h('label', { class: 'ct-check' }, input, ctx.merge(f.label)));
      inputs.set(f.id, input);
      continue;
    } else {
      const type =
        { name: 'text', email: 'email', phone: 'tel', text: 'text', number: 'number' }[f.type] ??
        'text';
      const ac = { name: 'name', email: 'email', phone: 'tel' }[f.type as string] ?? null;
      input = h('input', { ...common, type, autocomplete: ac });
    }
    inputs.set(f.id, input);
    form.appendChild(h('div', { class: 'ct-field' }, label, input));
  }
  const consent = c.consent ? h('input', { type: 'checkbox', required: c.consent.required }) : null;
  if (consent && c.consent)
    form.appendChild(h('label', { class: 'ct-check' }, consent, ctx.merge(c.consent.label)));
  const err = h('p', { class: 'ct-error', role: 'alert', hidden: true });
  const fb = feedbackBox();
  const submit = h('button', { class: 'ct-btn', type: 'submit' }, c.submitLabel || ctx.t('submit'));
  const skip = c.skippable
    ? h('button', { class: 'ct-btn ct-ghost', type: 'button' }, ctx.t('skip'))
    : null;
  form.append(err, fb, h('div', { class: 'ct-row' }, submit, skip));
  const send = async (answer: Record<string, unknown>) => {
    err.hidden = true;
    submit.disabled = true;
    try {
      await ctx.answer(it, answer);
      if (answer.skipped) return ctx.done(it);
      showFeedback(fb, ctx.merge(c.successMessage) || ctx.t('answerSaved'), 'ok');
      ctx.announce(fb.textContent ?? '');
      setTimeout(() => ctx.done(it), 1200);
    } catch (ex) {
      submit.disabled = false;
      err.hidden = false;
      err.textContent = errText(ex, ctx.t);
    }
  };
  skip?.addEventListener('click', () => void send({ fields: {}, skipped: true }));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const fields: Record<string, string | boolean> = {};
    for (const f of c.fields) {
      const input = inputs.get(f.id)!;
      const v =
        input instanceof HTMLInputElement && input.type === 'checkbox'
          ? input.checked
          : input.value.trim();
      input.removeAttribute('aria-invalid');
      if (f.required && (v === '' || v === false)) {
        input.setAttribute('aria-invalid', 'true');
        err.hidden = false;
        err.textContent = `${ctx.merge(f.label)}: ${ctx.t('required')}`;
        input.focus();
        return;
      }
      if (v !== '') fields[f.id] = v;
    }
    if (consent && c.consent?.required && !consent.checked) {
      err.hidden = false;
      err.textContent = ctx.merge(c.consent.label);
      consent.focus();
      return;
    }
    void send({ fields, consent: consent?.checked ?? undefined });
  });
  return card(it, ctx, ctx.merge(c.heading), form);
}

function gate(it: Interaction<'gate'>, ctx: ElementContext) {
  const c = it.config;
  const form = h('form', { novalidate: true });
  if (c.description) form.appendChild(h('p', {}, ctx.merge(c.description)));
  const err = h('p', { class: 'ct-error', role: 'alert', hidden: true });
  if (c.mode === 'payment') {
    form.append(h('p', { class: 'ct-feedback' }, ctx.t('paymentUnavailable')));
    return card(it, ctx, ctx.merge(c.heading), form);
  }
  const id = uid('g');
  const input = h('input', { id, type: 'email', autocomplete: 'email', required: true });
  const submit = h('button', { class: 'ct-btn', type: 'submit' }, ctx.t('continue'));
  form.append(
    h('div', { class: 'ct-field' }, h('label', { for: id }, ctx.t('email')), input),
    err,
    h('div', { class: 'ct-row' }, submit),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = input.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      err.hidden = false;
      err.textContent = ctx.t('email');
      input.setAttribute('aria-invalid', 'true');
      return;
    }
    submit.disabled = true;
    try {
      await ctx.answer(it, { email });
      ctx.done(it);
    } catch (ex) {
      submit.disabled = false;
      err.hidden = false;
      err.textContent = errText(ex, ctx.t);
    }
  });
  return card(it, ctx, ctx.merge(c.heading), form);
}

function calendar(it: Interaction<'calendar'>, ctx: ElementContext) {
  const c = it.config;
  const url = safeHref(c.url)?.startsWith('http') ? c.url : null;
  const heading = ctx.merge(c.heading) || ctx.t('bookTime');
  const body: Node[] = [];
  if (url) {
    body.push(
      h('iframe', {
        class: 'ct-calendar',
        src: url,
        title: heading,
        loading: 'lazy',
        referrerpolicy: 'no-referrer',
      }),
    );
    body.push(
      h(
        'a',
        { href: url, target: '_blank', rel: 'noopener noreferrer' },
        `${ctx.t('bookTime')} ${ctx.t('newTab')}`,
      ),
    );
  }
  const cont = h(
    'button',
    {
      class: 'ct-btn',
      type: 'button',
      on: {
        click: () => {
          ctx.click(it);
          ctx.done(it);
        },
      },
    },
    ctx.t('continue'),
  );
  return card(it, ctx, heading, ...body, h('div', { class: 'ct-row' }, cont));
}

function quizResult(it: Interaction<'quiz.result'>, ctx: ElementContext) {
  const c = it.config;
  const id = ctx.recommendation(c.results.map((r) => r.id));
  const r = c.results.find((x) => x.id === id) ?? c.results[0]!;
  const parts: (Node | null)[] = [h('h3', {}, ctx.merge(r.title))];
  if (r.imageUrl && safeHref(r.imageUrl))
    parts.push(h('img', { src: r.imageUrl, alt: '', class: 'ct-img', style: 'max-height:120px' }));
  if (r.description) parts.push(h('p', {}, ctx.merge(r.description)));
  const row = h('div', { class: 'ct-row' });
  if (r.url && safeHref(r.url))
    row.appendChild(
      h(
        'a',
        {
          class: 'ct-btn',
          href: r.url,
          target: '_blank',
          rel: 'noopener noreferrer',
          on: { click: () => ctx.click(it) },
        },
        r.ctaLabel || ctx.t('continue'),
      ),
    );
  row.appendChild(
    h(
      'button',
      { class: 'ct-btn ct-ghost', type: 'button', on: { click: () => ctx.done(it) } },
      ctx.t('close'),
    ),
  );
  parts.push(row);
  return card(it, ctx, ctx.merge(c.heading), ...parts);
}

function button(it: Interaction<'button'>, ctx: ElementContext) {
  const label = ctx.merge(it.config.label);
  const a = it.config.action;
  const extra = a.type === 'link' && a.newTab ? ` ${ctx.t('newTab')}` : '';
  const btn = h(
    'button',
    {
      class: 'ct-button-el',
      type: 'button',
      'aria-label': extra ? `${label}${extra}` : null,
      on: { click: () => ctx.click(it) },
    },
    label,
  );
  const tip = ctx.merge(it.config.tooltip);
  if (!tip) return btn;
  const id = `ct-tip-${it.id}`;
  btn.setAttribute('aria-describedby', id);
  return h(
    'div',
    { class: 'ct-tipwrap' },
    btn,
    h('span', { class: 'ct-tooltip', role: 'tooltip', id }, tip),
  );
}

function hotspot(it: Interaction<'hotspot'>, ctx: ElementContext) {
  const c = it.config;
  return h('button', {
    class: `ct-hotspot ${c.appearance === 'pulse' ? 'ct-pulse' : c.appearance === 'outline' ? 'ct-outline' : ''}`,
    type: 'button',
    'aria-label': ctx.merge(c.label) || it.title || 'Hotspot',
    on: { click: () => ctx.click(it) },
  });
}

function overlayMedia(it: Interaction<'media'>) {
  const c = it.config;
  if (!safeHref(c.url)?.startsWith('http')) return h('div', {});
  const el =
    c.kind === 'video' ? h('video', { class: 'ct-media-el', playsinline: true }) : h('audio', {});
  el.src = c.url;
  el.controls = true;
  el.autoplay = c.autoplay;
  el.muted = c.muted;
  el.loop = c.loop;
  return el;
}

function drawingOverlay(it: Interaction<'drawing'>) {
  const s = svg('svg', {
    viewBox: it.config.viewBox,
    preserveAspectRatio: 'none',
    width: '100%',
    height: '100%',
    'aria-hidden': 'true',
  });
  for (const p of it.config.paths)
    s.appendChild(
      svg('path', {
        d: p.d,
        stroke: p.stroke,
        'stroke-width': p.width,
        fill: 'none',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'vector-effect': 'non-scaling-stroke',
      }),
    );
  return s;
}

function shape(it: Interaction<'shape'>) {
  const kind = it.config.shape;
  if (kind === 'rect' || kind === 'ellipse')
    return h('div', { class: `ct-shape ct-shape-${kind}`, 'aria-hidden': 'true' });
  const s = svg('svg', {
    viewBox: '0 0 100 100',
    preserveAspectRatio: 'none',
    width: '100%',
    height: '100%',
    'aria-hidden': 'true',
  });
  s.appendChild(
    svg('line', {
      x1: 0,
      y1: 50,
      x2: kind === 'arrow' ? 92 : 100,
      y2: 50,
      stroke: 'currentColor',
      'stroke-width': 4,
      'vector-effect': 'non-scaling-stroke',
    }),
  );
  if (kind === 'arrow')
    s.appendChild(svg('path', { d: 'M100 50 L84 38 L84 62 Z', fill: 'currentColor' }));
  return s;
}

export function renderElement(it: Interaction, ctx: ElementContext): HTMLElement | SVGElement {
  switch (it.type) {
    case 'question.multiple_choice':
      return multipleChoice(it as Interaction<'question.multiple_choice'>, ctx);
    case 'question.true_false':
      return trueFalse(it as Interaction<'question.true_false'>, ctx);
    case 'question.free_text':
      return freeText(it as Interaction<'question.free_text'>, ctx);
    case 'question.rating':
      return rating(it as Interaction<'question.rating'>, ctx);
    case 'question.audio':
    case 'question.video':
      return recording(it as Interaction<'question.audio'>, ctx);
    case 'question.drawing':
      return drawingQuestion(it as Interaction<'question.drawing'>, ctx);
    case 'form':
      return formEl(it as Interaction<'form'>, ctx);
    case 'gate':
      return gate(it as Interaction<'gate'>, ctx);
    case 'calendar':
      return calendar(it as Interaction<'calendar'>, ctx);
    case 'quiz.result':
      return quizResult(it as Interaction<'quiz.result'>, ctx);
    case 'button':
      return button(it as Interaction<'button'>, ctx);
    case 'hotspot':
      return hotspot(it as Interaction<'hotspot'>, ctx);
    case 'text': {
      const c = it.config as InteractionConfig<'text'>;
      return h('div', { class: 'ct-text', style: `text-align:${c.align}` }, ctx.merge(c.text));
    }
    case 'image': {
      const c = it.config as InteractionConfig<'image'>;
      const img = safeHref(c.url)?.startsWith('http')
        ? h('img', { class: 'ct-img', src: c.url, alt: ctx.merge(c.alt), loading: 'lazy' })
        : h('div', {});
      const link = safeHref(c.link);
      return link
        ? h(
            'a',
            {
              href: link,
              target: '_blank',
              rel: 'noopener noreferrer',
              on: { click: () => ctx.click(it) },
            },
            img,
          )
        : img;
    }
    case 'shape':
      return shape(it as Interaction<'shape'>);
    case 'drawing':
      return drawingOverlay(it as Interaction<'drawing'>);
    case 'media':
      return overlayMedia(it as Interaction<'media'>);
  }
}

/** Inline styles from the element's style settings (values are validated server-side). */
export function styleFor(it: Interaction): string {
  const s = it.style ?? {};
  const css: string[] = [];
  const color = (v: unknown) =>
    typeof v === 'string' && /^[#a-zA-Z0-9(),.\s%-]{1,64}$/.test(v) ? v : null;
  // Buttons read the --ct-el-* variables; other elements inherit the plain properties.
  if (color(s.background)) css.push(`--ct-el-bg:${s.background}`);
  if (color(s.color)) css.push(`color:${s.color}`, `--ct-el-fg:${s.color}`);
  if (s.borderWidth)
    css.push(`border:${s.borderWidth}px solid ${color(s.borderColor) ?? 'currentColor'}`);
  if (s.radius !== undefined)
    css.push(`border-radius:${s.radius}px`, `--ct-el-radius:${s.radius}px`);
  if (s.fontSize) css.push(`font-size:${s.fontSize}px`);
  if (s.fontWeight) css.push(`font-weight:${s.fontWeight}`, `--ct-el-weight:${s.fontWeight}`);
  const font =
    s.fontFamily && Object.prototype.hasOwnProperty.call(ELEMENT_FONTS, s.fontFamily)
      ? (ELEMENT_FONTS as Record<string, string>)[s.fontFamily]
      : '';
  if (font) css.push(`font-family:${font}`);
  if (s.opacity !== undefined) css.push(`opacity:${s.opacity}`);
  if (s.padding !== undefined) css.push(`padding:${s.padding}px`);
  if (s.shadow) css.push('filter:drop-shadow(0 4px 10px rgba(0,0,0,.45))');
  return css.join(';');
}
