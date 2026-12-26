/**
 * Overlays opened by button actions: dialogs over the video, a side panel, a corner card,
 * toasts and tip bubbles. Text is always set as text (see dom.ts), never as HTML.
 */
import { h, icon, trapFocus } from './dom';
import type { T } from './i18n';

type Child = Node | string | null | undefined | false;

export interface Overlay {
  el: HTMLElement;
  /** Close it; `quiet` skips onClose (the caller continues on its own). */
  close(quiet?: boolean): void;
}

let seq = 0;

/** A modal dialog over the video: focus stays inside, Escape or the close button shuts it. */
export function dialog(
  host: HTMLElement,
  t: T,
  o: {
    title?: string;
    label?: string;
    body: Child[];
    actions?: HTMLElement[];
    kind?: string;
    closeLabel?: string;
    onClose?: () => void;
  },
): Overlay {
  const id = `ct-dlg-${++seq}`;
  const closeBtn = h(
    'button',
    { class: 'ct-btn ct-ghost', type: 'button' },
    o.closeLabel ?? t('close'),
  );
  const card = h(
    'div',
    {
      class: 'ct-card',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': o.title ? id : null,
      'aria-label': o.title ? null : (o.label ?? null),
    },
    o.title ? h('h2', { id }, o.title) : null,
    ...o.body,
    h('div', { class: 'ct-row' }, ...(o.actions ?? []), closeBtn),
  );
  const wrap = h('div', { class: `ct-modal${o.kind ? ` ct-modal-${o.kind}` : ''}` }, card);
  const prev = document.activeElement;
  const release = trapFocus(wrap);
  let open = true;
  const close = (quiet = false) => {
    if (!open) return;
    open = false;
    release();
    wrap.remove();
    if (prev instanceof HTMLElement && prev.isConnected) prev.focus({ preventScroll: true });
    if (!quiet) o.onClose?.();
  };
  closeBtn.addEventListener('click', () => close());
  wrap.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
  });
  host.appendChild(wrap);
  const first = card.querySelector<HTMLElement>('input,textarea,select,[data-autofocus]');
  (first ?? closeBtn).focus({ preventScroll: true });
  return { el: wrap, close };
}

/** A panel that slides over the right side of the video, or a card in the corner. The video
 *  keeps playing behind it. */
export function floating(
  host: HTMLElement,
  t: T,
  o: { kind: 'panel' | 'card'; title: string; body: Child[]; onClose?: () => void },
): Overlay {
  host.querySelectorAll(`.ct-float-${o.kind}`).forEach((n) => n.remove());
  let open = true;
  const close = (quiet = false) => {
    if (!open) return;
    open = false;
    el.remove();
    if (!quiet) o.onClose?.();
  };
  const closeBtn = h(
    'button',
    {
      class: 'ct-ctl',
      type: 'button',
      'aria-label': t('close'),
      on: { click: () => close() },
    },
    icon('close'),
  );
  const el = h(
    'aside',
    { class: `ct-float ct-float-${o.kind}`, 'aria-label': o.title, tabindex: -1 },
    h('div', { class: 'ct-panel-head' }, h('h2', {}, o.title), closeBtn),
    h('div', { class: 'ct-float-body' }, ...o.body),
  );
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
  });
  host.appendChild(el);
  el.focus({ preventScroll: true });
  return { el, close };
}

/** A short message at the bottom of the player. */
export function toast(host: HTMLElement, msg: string, ms = 2600) {
  host.querySelectorAll('.ct-toast').forEach((n) => n.remove());
  const el = h('div', { class: 'ct-toast', role: 'status' }, msg);
  host.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

/** A speech bubble next to an element, for "Show a tip". */
export function bubble(anchor: HTMLElement, msg: string, ms = 5000) {
  anchor.querySelectorAll('.ct-bubble').forEach((n) => n.remove());
  const el = h('div', { class: 'ct-bubble', role: 'status' }, msg);
  // Below the element when it sits in the top third, otherwise above it.
  if (parseFloat(anchor.style.top) < 33) el.classList.add('ct-below');
  anchor.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

/** A labelled form field for the small forms (lead capture, feedback). */
export function field(label: string, input: HTMLElement) {
  return h('label', { class: 'ct-field' }, h('span', {}, label), input);
}

/** Copy text: the async clipboard API, then the old selection trick. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: 'position:fixed;opacity:0;top:0;left:0' });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok: boolean;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}
