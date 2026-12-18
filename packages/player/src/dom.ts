/** Minimal DOM builder. Text is always set via textContent — never innerHTML. */
type AttrValue = string | number | boolean | null | undefined;
type Attrs = { [k: string]: AttrValue | Record<string, EventListener> };
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'on' && v && typeof v === 'object') {
      for (const [ev, fn] of Object.entries(v as Record<string, EventListener>))
        el.addEventListener(ev, fn);
    } else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v !== null && v !== undefined) el.setAttribute(k, String(v));
  }
  append(el, ...children);
  return el;
}

export function append(el: Element, ...children: Child[]) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
}

const SVG = 'http://www.w3.org/2000/svg';
export function svg(
  tag: string,
  attrs: Record<string, AttrValue> = {},
  ...children: Element[]
): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs))
    if (v !== null && v !== undefined && v !== false) el.setAttribute(k, String(v));
  for (const c of children) el.appendChild(c);
  return el;
}

/** Small inline icons (original, hand-drawn paths). */
const ICONS: Record<string, string> = {
  play: 'M8 5v14l11-7z',
  pause: 'M7 5h4v14H7zM13 5h4v14h-4z',
  replay: 'M12 5V2L7 6l5 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z',
  volume: 'M4 9v6h4l5 4V5L8 9zm12.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z',
  mute: 'M4 9v6h4l5 4V5L8 9zm11.6 3 2.7-2.7-1.4-1.4L14.2 10.6 11.5 8 10 9.4l2.7 2.6L10 14.6l1.5 1.4 2.7-2.6 2.7 2.6 1.4-1.4z',
  cc: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm3 5v4h3v-1.5H8.5v-1H10V10zm6 0v4h3v-1.5h-1.5v-1H16V10z',
  list: 'M4 6h2v2H4zm4 0h12v2H8zm-4 5h2v2H4zm4 0h12v2H8zm-4 5h2v2H4zm4 0h12v2H8z',
  text: 'M5 5h14v2H5zm0 4h14v2H5zm0 4h9v2H5zm0 4h11v2H5z',
  full: 'M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z',
  exitFull: 'M8 4h2v6H4V8h4zm6 0h2v4h4v2h-6zM4 14h6v6H8v-4H4zm10 0h6v2h-4v4h-2z',
  globe:
    'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm6.9 8h-3a14 14 0 0 0-1.3-5.3A7 7 0 0 1 18.9 11zM12 5c.9 1.2 1.7 3.5 1.9 6h-3.8C10.3 8.5 11.1 6.2 12 5zM9.4 5.7A14 14 0 0 0 8.1 11h-3a7 7 0 0 1 4.3-5.3zM5.1 13h3a14 14 0 0 0 1.3 5.3A7 7 0 0 1 5.1 13zM12 19c-.9-1.2-1.7-3.5-1.9-6h3.8c-.2 2.5-1 4.8-1.9 6zm2.6-.7a14 14 0 0 0 1.3-5.3h3a7 7 0 0 1-4.3 5.3z',
  ask: 'M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-9l-5 4v-4H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm7 9v2h2v-2zm1-7a3 3 0 0 0-3 3h2a1 1 0 1 1 1 1 1 1 0 0 0-1 1v1h2v-.3A3 3 0 0 0 12 6z',
  close:
    'M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4 17.6 5 12 10.6z',
};
export function icon(name: keyof typeof ICONS | string): SVGElement {
  const s = svg('svg', {
    viewBox: '0 0 24 24',
    width: 20,
    height: 20,
    'aria-hidden': 'true',
    focusable: 'false',
  });
  s.appendChild(svg('path', { d: ICONS[name] ?? '', fill: 'currentColor' }));
  return s;
}

export function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}

/** Keep Tab focus inside `root` (for blocking dialogs). Returns a release function. */
export function trapFocus(root: HTMLElement): () => void {
  const sel =
    'a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])';
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Tab') return;
    const items = Array.from(root.querySelectorAll<HTMLElement>(sel)).filter(
      (el) => el.offsetParent !== null || el === document.activeElement,
    );
    if (!items.length) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  root.addEventListener('keydown', onKey);
  return () => root.removeEventListener('keydown', onKey);
}

export const prefersReducedMotion = () =>
  typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
