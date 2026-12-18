/**
 * Script embed: `<div data-clickthrough-id="PUBLIC_ID"></div><script src="https://app/embed.js" async></script>`.
 * Each placeholder becomes a responsive, sandboxed iframe of /embed/:id. The page can control
 * players through `window.ClickThrough` (a postMessage bridge); nothing else crosses the frame.
 */
type Handler = (data: Record<string, unknown>) => void;

interface EmbedPlayer {
  id: string;
  iframe: HTMLIFrameElement;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  on(event: string, fn: Handler): () => void;
}

interface Api {
  players: EmbedPlayer[];
  get(target: string | Element): EmbedPlayer | undefined;
  scan(): void;
}

declare global {
  interface Window {
    ClickThrough?: Api;
  }
}

const PASS_PARAMS = /^(ct_[a-z0-9_]{1,40}|utm_[a-z]{1,20}|vt|lang)$/;

(function install() {
  if (typeof window === 'undefined' || window.ClickThrough) return;
  const script = document.currentScript as HTMLScriptElement | null;
  const origin = script?.src ? new URL(script.src).origin : window.location.origin;
  const players: EmbedPlayer[] = [];
  const handlers = new Map<HTMLIFrameElement, Map<string, Set<Handler>>>();

  function create(host: HTMLElement): EmbedPlayer | undefined {
    const id = host.getAttribute('data-clickthrough-id') ?? '';
    if (!/^[A-Za-z0-9_-]{4,32}$/.test(id) || host.hasAttribute('data-clickthrough-ready')) return;
    host.setAttribute('data-clickthrough-ready', '');
    const qs = new URLSearchParams();
    // Pass personalization from the host page URL and from data-ct-* attributes.
    new URLSearchParams(window.location.search).forEach(
      (v, k) => PASS_PARAMS.test(k) && qs.set(k, v),
    );
    for (const a of Array.from(host.attributes)) {
      const m = /^data-ct-([a-z0-9_]{1,40})$/.exec(a.name);
      if (m) qs.set(`ct_${m[1]}`, a.value);
    }
    if (host.getAttribute('data-autoplay') === 'true') qs.set('autoplay', '1');
    const iframe = document.createElement('iframe');
    iframe.src = `${origin}/embed/${encodeURIComponent(id)}${qs.toString() ? `?${qs}` : ''}`;
    iframe.title = host.getAttribute('data-title') || 'Interactive video';
    iframe.allow = 'autoplay; fullscreen; picture-in-picture; microphone; camera; clipboard-write';
    iframe.setAttribute('allowfullscreen', '');
    iframe.loading = 'lazy';
    iframe.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0';
    const box = document.createElement('div');
    box.style.cssText =
      'position:relative;width:100%;aspect-ratio:16/9;background:#000;border-radius:inherit;overflow:hidden';
    box.appendChild(iframe);
    host.replaceChildren(box);
    handlers.set(iframe, new Map());
    const send = (command: string, value?: number) =>
      iframe.contentWindow?.postMessage({ source: 'clickthrough', command, value }, origin);
    const player: EmbedPlayer = {
      id,
      iframe,
      play: () => send('play'),
      pause: () => send('pause'),
      seek: (s) => send('seek', s),
      on(event, fn) {
        const map = handlers.get(iframe)!;
        if (!map.has(event)) map.set(event, new Set());
        map.get(event)!.add(fn);
        return () => map.get(event)?.delete(fn);
      },
    };
    players.push(player);
    return player;
  }

  window.addEventListener('message', (e: MessageEvent) => {
    if (e.origin !== origin) return;
    const d = e.data as { source?: string; event?: string; data?: Record<string, unknown> };
    if (!d || d.source !== 'clickthrough' || typeof d.event !== 'string') return;
    const p = players.find((x) => x.iframe.contentWindow === e.source);
    if (!p) return;
    const map = handlers.get(p.iframe)!;
    for (const name of [d.event, '*'])
      for (const fn of map.get(name) ?? []) fn({ ...(d.data ?? {}), event: d.event });
    p.iframe.dispatchEvent(
      new CustomEvent(`clickthrough:${d.event}`, { bubbles: true, detail: d.data ?? {} }),
    );
  });

  const api: Api = {
    players,
    get(target) {
      if (typeof target === 'string') return players.find((p) => p.id === target);
      return players.find((p) => target.contains(p.iframe));
    },
    scan() {
      document.querySelectorAll<HTMLElement>('[data-clickthrough-id]').forEach((el) => create(el));
    },
  };
  window.ClickThrough = api;
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', () => api.scan());
  else api.scan();
})();

export {};
