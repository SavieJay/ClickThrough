import { buildMergeContext, renderMergeTags } from '@clickthrough/shared/personalize';
import { answerFactLite, gradeLocally } from './grade';
import type { Interaction, PlayerManifest } from '@clickthrough/shared';
import { createMediaController, type MediaController } from './media';
import { PlayerApiError, PlayerClient, type AnswerResult, type SessionInfo } from './client';
import { EventTracker } from './tracker';
import { Runtime, type Navigation } from './runtime';
import { renderElement, safeHref, styleFor, type ElementContext } from './elements';
import { fmtTime, h, icon, prefersReducedMotion, trapFocus } from './dom';
import { LOCALES, resolveLocale, translator, type T } from './i18n';
import { PLAYER_CSS } from './styles';
import { parseVtt, type Cue } from './vtt';

export interface PlayerOptions {
  apiBase: string;
  /** Load by public id (hosted page / embed)… */
  publicId?: string;
  /** …or render a manifest directly (editor preview). */
  manifest?: PlayerManifest;
  /** Personalized-link token (?vt=). */
  viewerToken?: string | null;
  /** URL parameters for merge tags and rules (?ct_first_name=…, utm_*). */
  params?: Record<string, string>;
  locale?: string | null;
  embedded?: boolean;
  /** Preview: no session, no tracking, answers graded in the browser. */
  preview?: boolean;
  autoplay?: boolean;
  /** Called for every public player event (also posted to the parent window when embedded). */
  onEvent?: (name: string, data: Record<string, unknown>) => void;
}

export interface PlayerHandle {
  play(): Promise<void>;
  pause(): void;
  seek(t: number): void;
  readonly currentTime: number;
  on(name: string, fn: (data: Record<string, unknown>) => void): () => void;
  destroy(): void;
}

let cssInjected = false;
function injectCss() {
  if (cssInjected || typeof document === 'undefined') return;
  cssInjected = true;
  const s = document.createElement('style');
  s.setAttribute('data-clickthrough', '');
  s.textContent = PLAYER_CSS;
  document.head.appendChild(s);
}

const FONTS: Record<string, string> = {
  system: 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif',
  serif: 'Georgia,"Times New Roman",serif',
  mono: 'ui-monospace,Menlo,Consolas,monospace',
  rounded: '"Nunito","Varela Round",system-ui,sans-serif',
};
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export async function createPlayer(
  container: HTMLElement,
  opts: PlayerOptions,
): Promise<PlayerHandle> {
  injectCss();
  const p = new Player(container, opts);
  await p.boot();
  return p;
}

class Player implements PlayerHandle {
  private root: HTMLDivElement;
  private mediaBox: HTMLDivElement;
  private stage: HTMLDivElement;
  private live: HTMLDivElement;
  private controls: HTMLDivElement | null = null;
  private client: PlayerClient;
  private t: T;
  private locale: string;
  private m!: PlayerManifest;
  private rt!: Runtime;
  private media: MediaController | null = null;
  private session: SessionInfo | null = null;
  private tracker: EventTracker | null = null;
  private tracking = true;
  private listeners = new Map<string, Set<(d: Record<string, unknown>) => void>>();
  private mounted = new Map<string, { wrap: HTMLElement; release?: () => void; it: Interaction }>();
  private blockingId: string | null = null;
  private started = false;
  private ended = false;
  private watchedSinceBeat = 0;
  private lastPlayhead = 0;
  private raf = 0;
  private disposers: (() => void)[] = [];
  private accessToken: string | null = null;
  private cues: Cue[] = [];
  private panel: HTMLElement | null = null;
  /** Language of the interaction text (a server-side translation), null for the original. */
  private contentLang: string | null = null;
  private askLog: HTMLElement | null = null;
  private menu: HTMLElement | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private prog!: {
    fill: HTMLElement;
    thumb: HTMLElement;
    bar: HTMLElement;
    marks: HTMLElement;
    buffer: HTMLElement;
  };
  private timeEl!: HTMLElement;
  private playBtn!: HTMLButtonElement;
  private muteBtn!: HTMLButtonElement;
  private fsBtn!: HTMLButtonElement;
  private bigPlay: HTMLButtonElement | null = null;
  private previousFocus: Element | null = null;

  constructor(
    private container: HTMLElement,
    private o: PlayerOptions,
  ) {
    this.client = new PlayerClient(o.apiBase.replace(/\/$/, ''));
    this.locale = resolveLocale(
      o.locale,
      typeof navigator !== 'undefined' ? navigator.language : null,
    );
    this.t = translator(this.locale);
    this.mediaBox = h('div', { class: 'ct-media' });
    this.stage = h('div', { class: 'ct-stage' });
    this.live = h('div', { class: 'ct-sr', 'aria-live': 'polite', role: 'status' });
    this.root = h(
      'div',
      {
        class: 'ct-player',
        tabindex: -1,
        role: 'region',
        'aria-label': this.t('interactiveVideo'),
        lang: this.locale,
      },
      this.mediaBox,
      this.stage,
      this.live,
    );
    container.replaceChildren(this.root);
    this.screen(h('p', { role: 'status' }, this.t('loading')), false);
  }

  // ───────────────────────── boot ─────────────────────────

  async boot() {
    try {
      this.m = this.o.manifest ?? (await this.loadManifest());
    } catch (e) {
      return this.fatal(e);
    }
    this.root.setAttribute('aria-label', `${this.t('interactiveVideo')}: ${this.m.video.title}`);
    this.contentLang = this.m.lang ?? null;
    this.applyTheme();
    this.rt = new Runtime(this.m, this.o.params ?? {});
    if (!this.o.preview) {
      try {
        this.session = await this.client.start({
          publicId: this.m.video.publicId,
          accessToken: this.accessToken,
          viewerToken: this.o.viewerToken,
          params: this.o.params ?? {},
          locale: this.locale,
          referrer: typeof document !== 'undefined' ? document.referrer.slice(0, 500) : undefined,
          embedded: !!this.o.embedded,
        });
      } catch (e) {
        return this.fatal(e);
      }
      if (this.session.viewer) {
        this.m.viewer = this.session.viewer;
        this.rt.setViewer(this.session.viewer);
      }
      if (this.m.settings.requireIdentity === 'email' && !this.m.viewer?.email)
        await this.askEmail();
      this.tracker = new EventTracker({
        endpoint: this.client.eventsUrl,
        sessionToken: this.session.sessionToken,
      });
      this.tracking = !this.m.settings.consentBanner;
    }
    this.clearScreen();
    await this.mountMedia();
    this.buildControls();
    this.decorate();
    if (this.m.settings.consentBanner && !this.o.preview) this.consentBanner();
    this.bindKeys();
    this.bindLifecycle();
    if (this.m.hasTranscript) void this.loadTranscript();
    this.emit('ready', { title: this.m.video.title, duration: this.duration });
    if (this.o.autoplay || this.m.settings.autoplay) {
      this.media!.muted = true;
      void this.play().catch(() => undefined);
    }
  }

  private async loadManifest(): Promise<PlayerManifest> {
    const id = this.o.publicId!;
    const key = `ct_at_${id}`;
    try {
      this.accessToken = sessionStorage.getItem(key);
    } catch {
      /* storage blocked */
    }
    try {
      return await this.client.manifest(id, {
        vt: this.o.viewerToken,
        at: this.accessToken,
        lang: this.requestedLang(),
      });
    } catch (e) {
      if (e instanceof PlayerApiError && e.code === 'password_required') {
        this.accessToken = await this.askPassword(id);
        try {
          sessionStorage.setItem(key, this.accessToken);
        } catch {
          /* ignore */
        }
        return this.client.manifest(id, {
          vt: this.o.viewerToken,
          at: this.accessToken,
          lang: this.requestedLang(),
        });
      }
      throw e;
    }
  }

  private requestedLang(): string | null {
    return this.o.locale ?? (typeof navigator !== 'undefined' ? navigator.language : null);
  }

  private fatal(e: unknown) {
    const code = e instanceof PlayerApiError ? e.code : 'error';
    const msg =
      code === 'expired'
        ? this.t('expired')
        : code === 'not_found'
          ? this.t('notFound')
          : code === 'identity_required'
            ? this.t('identityRequired')
            : code === 'attempts_exhausted'
              ? this.t('attemptsExhausted')
              : this.t('networkError');
    this.screen(h('div', { class: 'ct-card' }, h('p', { role: 'alert' }, msg)), false);
    this.emit('error', { code });
  }

  private screen(content: HTMLElement, modal = true): HTMLElement {
    this.clearScreen();
    const s = h('div', { class: 'ct-screen', 'data-screen': '' }, content);
    this.root.appendChild(s);
    if (modal) {
      const release = trapFocus(s);
      (s as HTMLElement & { _release?: () => void })._release = release;
    }
    return s;
  }

  private clearScreen() {
    for (const s of Array.from(
      this.root.querySelectorAll<HTMLElement & { _release?: () => void }>('[data-screen]'),
    )) {
      s._release?.();
      s.remove();
    }
  }

  private askPassword(publicId: string): Promise<string> {
    return new Promise((resolve) => {
      const id = 'ct-pw';
      const input = h('input', {
        id,
        type: 'password',
        autocomplete: 'current-password',
        class: 'ct-input',
        required: true,
      });
      const err = h('p', { class: 'ct-error', role: 'alert', hidden: true });
      const btn = h('button', { class: 'ct-btn', type: 'submit' }, this.t('unlock'));
      const form = h(
        'form',
        { class: 'ct-card', 'aria-labelledby': 'ct-pw-h' },
        h('h2', { id: 'ct-pw-h' }, this.t('passwordTitle')),
        h('div', { class: 'ct-field' }, h('label', { for: id }, this.t('password')), input),
        err,
        btn,
      );
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        btn.disabled = true;
        try {
          const r = await this.client.unlock(publicId, input.value);
          this.clearScreen();
          resolve(r.accessToken);
        } catch {
          btn.disabled = false;
          err.hidden = false;
          err.textContent = this.t('wrongPassword');
          input.select();
        }
      });
      this.screen(form);
      input.focus();
    });
  }

  private askEmail(): Promise<void> {
    return new Promise((resolve) => {
      const id = 'ct-email';
      const input = h('input', {
        id,
        type: 'email',
        autocomplete: 'email',
        class: 'ct-input',
        required: true,
      });
      const err = h('p', { class: 'ct-error', role: 'alert', hidden: true });
      const btn = h('button', { class: 'ct-btn', type: 'submit' }, this.t('continue'));
      const form = h(
        'form',
        { class: 'ct-card', 'aria-labelledby': 'ct-em-h' },
        h('h2', { id: 'ct-em-h' }, this.t('emailTitle')),
        h('div', { class: 'ct-field' }, h('label', { for: id }, this.t('email')), input),
        err,
        btn,
      );
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        btn.disabled = true;
        try {
          const res = await fetch(
            `${this.client.base}/v1/public/sessions/${this.session!.sessionId}/identify`,
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                sessionToken: this.session!.sessionToken,
                email: input.value.trim(),
              }),
            },
          );
          if (!res.ok) throw new Error();
          const { viewer } = (await res.json()) as { viewer: PlayerManifest['viewer'] };
          this.m.viewer = viewer;
          this.rt.setViewer(viewer);
          this.clearScreen();
          resolve();
        } catch {
          btn.disabled = false;
          err.hidden = false;
          err.textContent = this.t('email');
          input.setAttribute('aria-invalid', 'true');
        }
      });
      this.screen(form);
      input.focus();
    });
  }

  private applyTheme() {
    const th = this.m.theme;
    const st = this.root.style;
    st.setProperty('--ct-primary', th.primaryColor);
    st.setProperty('--ct-text', th.textColor);
    st.setProperty('--ct-bg', th.backgroundColor);
    st.setProperty('--ct-radius', `${th.radius}px`);
    st.setProperty('--ct-font', FONTS[th.fontFamily] ?? FONTS.system!);
    if (th.customCss) {
      // Sanitized and scoped to .ct-player on the server.
      this.root.appendChild(h('style', {}, th.customCss));
    }
  }

  private decorate() {
    const th = this.m.theme;
    if (th.logoUrl && safeHref(th.logoUrl)?.startsWith('http'))
      this.root.appendChild(
        h('img', { class: `ct-logo ${th.logoPosition}`, src: th.logoUrl, alt: '' }),
      );
    if (!this.m.workspace.hideBranding && !this.o.preview)
      this.root.appendChild(
        h('span', { class: 'ct-brand ct-hide-sm', 'aria-hidden': 'true' }, this.t('poweredBy')),
      );
  }

  // ───────────────────────── media ─────────────────────────

  private async mountMedia() {
    const v = this.m.video;
    this.media = await createMediaController(this.mediaBox, v.playback, {
      captions: v.captions,
      poster: v.poster,
    });
    const m = this.media;
    const on = (ev: Parameters<MediaController['on']>[0], fn: () => void) =>
      this.disposers.push(m.on(ev, fn));
    on('play', () => this.onPlay());
    on('pause', () => this.onPause());
    on('timeupdate', () => this.frame());
    on('seeked', () => this.frame(true));
    on('ended', () => void this.finish());
    on('durationchange', () => this.updateProgress());
    on('volumechange', () => this.updateVolume());
    on('ratechange', () => this.track('rate', { rate: m.playbackRate }));
    on('error', () => this.announce(this.t('networkError')));
    if (this.rt.startTime() > 0) m.seek(this.rt.startTime());
    // Big centered play button until first play.
    this.bigPlay = h(
      'button',
      {
        class: 'ct-big-play',
        type: 'button',
        'aria-label': this.t('play'),
        on: { click: () => void this.play() },
      },
      icon('play'),
    );
    this.root.appendChild(this.bigPlay);
  }

  get duration(): number {
    return this.media?.duration || this.m.video.durationSec || 0;
  }
  get currentTime(): number {
    return this.media?.currentTime ?? 0;
  }

  async play() {
    if (!this.media) return;
    if (this.blockingId) return; // an open question must be dealt with first
    if (this.ended) {
      this.ended = false;
      this.clearScreen();
      this.seekTo(this.rt.startTime(), true);
    }
    await this.media.play();
  }
  pause() {
    this.media?.pause();
  }
  seek(t: number) {
    this.requestSeek(t);
  }

  private onPlay() {
    this.bigPlay?.remove();
    this.bigPlay = null;
    if (!this.started) {
      this.started = true;
      this.track('view.started', { sceneId: this.rt.scene?.id ?? null });
      this.tracker?.start(() => this.heartbeat());
    }
    this.track('play');
    this.emit('play', { t: this.currentTime });
    this.updatePlayButton();
    this.loop();
    this.scheduleIdle();
  }

  private onPause() {
    cancelAnimationFrame(this.raf);
    this.heartbeat();
    this.track('pause');
    this.emit('pause', { t: this.currentTime });
    this.updatePlayButton();
    this.root.classList.remove('ct-idle');
  }

  private loop() {
    cancelAnimationFrame(this.raf);
    const step = () => {
      if (!this.media || this.media.paused) return;
      this.frame();
      this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }

  /** Report watch time accumulated since the last beat. Also runs on pause and at the end, so
   *  time watched just before a question or the end of the video is not lost. */
  private heartbeat() {
    const watched = Math.round(this.watchedSinceBeat * 10) / 10;
    if (watched <= 0) return;
    this.watchedSinceBeat = 0;
    this.track('heartbeat', { watched });
  }

  /** Called on every time update: run the runtime, update overlays and controls. */
  private frame(seeked = false) {
    if (!this.media) return;
    const t = this.media.currentTime;
    if (!seeked && !this.media.paused) {
      const d = t - this.lastPlayhead;
      if (d > 0 && d < 1.5) this.watchedSinceBeat += d;
    }
    this.lastPlayhead = t;
    if (seeked) this.rt.seeked(t);
    else if (!this.media.paused && !this.blockingId) {
      const { pauseOn, navigate } = this.rt.tick(t);
      if (navigate) {
        void this.navigate(navigate);
        return;
      }
      if (pauseOn) {
        this.media.pause();
        if (Math.abs(this.media.currentTime - pauseOn.startTime) > 0.3)
          this.media.seek(pauseOn.startTime);
        this.blockingId = pauseOn.id;
      }
    }
    this.renderElements(t);
    this.updateProgress();
    this.highlightCue(t);
  }

  // ───────────────────────── elements ─────────────────────────

  private mergeCtx() {
    const ctx = buildMergeContext({ viewer: this.m.viewer, params: this.o.params ?? {} });
    return { ...ctx, video: { title: this.m.video.title } };
  }

  private renderElements(t: number) {
    // While a question waits for an answer it sits above the controls (and fills small players).
    this.root.classList.toggle('ct-asking', !!this.blockingId);
    const visible = this.rt.visibleAt(t);
    if (this.blockingId) {
      const b = this.m.interactions.find((i) => i.id === this.blockingId);
      if (b && !visible.includes(b)) visible.push(b);
    }
    const keep = new Set(visible.map((i) => i.id));
    for (const [id, m] of this.mounted) {
      if (!keep.has(id)) {
        m.release?.();
        m.wrap.remove();
        this.mounted.delete(id);
      }
    }
    for (const it of visible) {
      let m = this.mounted.get(it.id);
      if (!m) {
        m = this.mount(it);
        this.mounted.set(it.id, m);
      }
      if (it.type === 'hotspot') {
        const b = this.rt.boxOf(it, t);
        Object.assign(m.wrap.style, {
          left: `${b.x}%`,
          top: `${b.y}%`,
          width: `${b.width}%`,
          height: `${b.height}%`,
        });
      }
    }
  }

  private mount(it: Interaction) {
    const blocking = it.id === this.blockingId;
    const ctx: ElementContext = {
      t: this.t,
      blocking,
      merge: (s) => (s ? renderMergeTags(s, this.mergeCtx()) : ''),
      answer: (i, a) => this.answer(i, a),
      upload: (i, b) => this.upload(i, b),
      done: (i, r) => void this.done(i, r?.optionIds),
      click: (i) => void this.clickElement(i),
      recommendation: (ids) => this.rt.recommendation(ids),
      announce: (msg) => this.announce(msg),
    };
    const el = renderElement(it, ctx);
    const wrap = h('div', {
      class: blocking ? 'ct-el ct-blocking' : 'ct-el',
      'data-element': it.type,
      'data-id': it.id,
    });
    wrap.setAttribute(
      'style',
      `left:${it.x}%;top:${it.y}%;width:${it.width}%;height:${it.height}%;z-index:${Math.min(it.zIndex, 10)};${styleFor(it)}`,
    );
    const anim = it.style?.animation;
    if (anim && anim.enter !== 'none' && !prefersReducedMotion()) {
      wrap.classList.add('ct-anim', `ct-anim-${anim.enter}`);
      wrap.style.setProperty('--ct-dur', `${anim.durationMs}ms`);
    }
    wrap.appendChild(el);
    this.stage.appendChild(wrap);
    this.track('interaction.shown', { interactionId: it.id, type: it.type });
    let release: (() => void) | undefined;
    if (blocking) {
      this.previousFocus = document.activeElement;
      release = trapFocus(wrap);
      const first = wrap.querySelector<HTMLElement>('input,button,textarea,select,a[href]');
      (first ?? wrap).focus({ preventScroll: true });
      this.announce(it.title ?? this.t('questionDialog'));
    }
    return { wrap, release, it };
  }

  private async answer(it: Interaction, raw: Record<string, unknown>): Promise<AnswerResult> {
    let answer = raw;
    if (raw.__blob) answer = { fileKey: await this.upload(it, raw.__blob as Blob) };
    if (raw.__canvas) {
      const blob = await new Promise<Blob | null>((r) =>
        (raw.__canvas as HTMLCanvasElement).toBlob(r, 'image/png'),
      );
      if (!blob) throw new Error(this.t('networkError'));
      answer = { fileKey: await this.upload(it, blob) };
    }
    const result =
      this.o.preview || !this.session
        ? gradeLocally(
            it,
            answer,
            (this.rt.responses.get(it.id)?.attemptsLeft ?? this.attemptsFor(it)) - 1,
          )
        : await this.client.answer(this.session, it.id, answer, this.currentTime);
    this.rt.record(it, {
      answer,
      fact: answerFactLite(it.type, answer),
      isCorrect: result.isCorrect,
      attemptsLeft: result.attemptsLeft,
    });
    if (result.session) this.rt.setScore(result.session.percent);
    if (result.viewer) {
      this.m.viewer = result.viewer;
      this.rt.setViewer(result.viewer);
    }
    this.track('answer', { interactionId: it.id, type: it.type, isCorrect: result.isCorrect });
    this.emit('answer', {
      interactionId: it.id,
      type: it.type,
      isCorrect: result.isCorrect,
      score: result.score,
    });
    if (it.type === 'form' || it.type === 'gate') this.emit('lead', { interactionId: it.id });
    return result;
  }

  private attemptsFor(it: Interaction) {
    return ((it.config as { retryLimit?: number }).retryLimit ?? 0) + 1;
  }

  private async upload(it: Interaction, blob: Blob): Promise<string> {
    if (!this.session) return `preview/${it.id}`;
    this.announce(this.t('uploading'));
    return this.client.upload(this.session, it.id, blob);
  }

  /** The viewer finished with an element: close it and continue (or branch). */
  private async done(it: Interaction, optionIds: string[] = []) {
    const m = this.mounted.get(it.id);
    m?.release?.();
    this.rt.dismissed.add(it.id);
    const wasBlocking = this.blockingId === it.id;
    if (wasBlocking) this.blockingId = null;
    this.renderElements(this.currentTime);
    if (this.previousFocus instanceof HTMLElement && wasBlocking)
      this.previousFocus.focus({ preventScroll: true });
    const nav = this.rt.afterAnswer(it, optionIds);
    if (nav) return this.navigate(nav);
    if (wasBlocking) await this.media?.play().catch(() => undefined);
  }

  private async clickElement(it: Interaction) {
    this.rt.click(it);
    const action = (it.config as { action?: { type: string; [k: string]: unknown } }).action;
    this.track('click', { interactionId: it.id, type: it.type, action: action?.type ?? null });
    this.emit('click', { interactionId: it.id, action: action?.type ?? null });
    if (!action) return;
    switch (action.type) {
      case 'link': {
        const url = safeHref(action.url);
        if (!url) return;
        if (action.newTab) {
          window.open(url, '_blank', 'noopener,noreferrer');
          this.pause();
        } else (this.o.embedded ? (window.top ?? window) : window).location.assign(url);
        return;
      }
      case 'jump':
        return this.navigate({ type: 'seek', time: Number(action.time) || 0 });
      case 'scene':
        return this.navigate(this.rt.actionNav({ type: 'scene', sceneId: String(action.sceneId) }));
      case 'download': {
        const url = safeHref(action.url);
        if (!url) return;
        const a = h('a', {
          href: url,
          download: String(action.filename ?? ''),
          target: '_blank',
          rel: 'noopener noreferrer',
        });
        a.click();
        return;
      }
      case 'modal':
        return this.modal(String(action.title ?? ''), String(action.body ?? ''));
      default:
        return; // 'webhook' and 'none' are tracked clicks only
    }
  }

  private modal(title: string, body: string) {
    this.pause();
    const merge = (s: string) => renderMergeTags(s, this.mergeCtx());
    const close = h('button', { class: 'ct-btn', type: 'button' }, this.t('close'));
    const card = h(
      'div',
      { class: 'ct-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ct-modal-h' },
      h('h2', { id: 'ct-modal-h' }, merge(title)),
      h('p', { style: 'white-space:pre-wrap' }, merge(body)),
      h('div', { class: 'ct-row' }, close),
    );
    const wrap = h('div', { class: 'ct-modal' }, card);
    const prev = document.activeElement;
    const release = trapFocus(wrap);
    const shut = () => {
      release();
      wrap.remove();
      if (prev instanceof HTMLElement) prev.focus();
    };
    close.addEventListener('click', shut);
    wrap.addEventListener('keydown', (e) => e.key === 'Escape' && shut());
    this.root.appendChild(wrap);
    close.focus();
  }

  // ───────────────────────── navigation ─────────────────────────

  private async navigate(nav: Navigation): Promise<void> {
    if (!nav || !this.media) return;
    if (nav.type === 'redirect') {
      this.track('branch', { redirect: nav.url });
      await this.tracker?.flush();
      (this.o.embedded ? (window.top ?? window) : window).location.assign(nav.url);
      return;
    }
    if (nav.type === 'end') return this.finish();
    const from = this.rt.scene?.id ?? null;
    if (nav.sceneId) {
      this.rt.enterScene(nav.sceneId);
      this.track('branch', { from, sceneId: nav.sceneId });
      this.emit('branch', { sceneId: nav.sceneId });
      this.announce(
        `${this.t('scene')}: ${this.m.scenes.find((s) => s.id === nav.sceneId)?.name ?? ''}`,
      );
    }
    this.seekTo(nav.time, true);
    if (this.media.paused && !this.blockingId) await this.media.play().catch(() => undefined);
  }

  private seekTo(t: number, programmatic = false) {
    if (!this.media) return;
    const target = programmatic ? t : this.rt.allowedSeek(t, this.currentTime);
    if (!programmatic) {
      const s = this.rt.sceneAt(target);
      if (s && s.id !== this.rt.scene?.id) this.rt.enterScene(s.id);
    }
    this.rt.seeked(target);
    this.media.seek(target);
    this.lastPlayhead = target;
    this.track('seek', { to: target });
    this.renderElements(target);
    this.updateProgress(target);
  }

  private requestSeek(t: number) {
    if (this.blockingId) return;
    this.seekTo(t);
  }

  private async finish(): Promise<void> {
    if (this.ended || !this.media) return;
    const nav = this.rt.atEnd();
    if (nav && nav.type !== 'end') return this.navigate(nav);
    this.ended = true;
    this.media.pause();
    this.heartbeat();
    this.track('ended');
    const missing = this.m.settings.requireCompletion ? this.rt.missingRequired() : [];
    if (!missing.length) {
      this.track('complete', { score: this.rt.scorePercent });
      this.emit('complete', { score: this.rt.scorePercent });
    }
    await this.tracker?.flush();
    this.endScreen(missing.length > 0);
  }

  private endScreen(incomplete: boolean) {
    const es = this.m.settings.endScreen;
    const parts: (HTMLElement | null)[] = [];
    if (incomplete) parts.push(h('p', { class: 'ct-feedback ct-bad' }, this.t('completeRequired')));
    else if (es.body) parts.push(h('p', {}, renderMergeTags(es.body, this.mergeCtx())));
    const score = this.rt.scorePercent;
    const graded = this.m.settings.passingScore !== null && score !== null;
    if (graded) {
      const pct = Math.round(score);
      const passed = pct >= (this.m.settings.passingScore ?? 0);
      parts.push(
        h(
          'p',
          { class: `ct-feedback ${passed ? 'ct-ok' : 'ct-bad'}` },
          `${this.t('yourScore', { p: pct })} ${passed ? this.t('passed') : this.t('failed')}`,
        ),
      );
    }
    const row = h('div', { class: 'ct-row' });
    if (this.m.settings.certificate.enabled && this.session && !incomplete)
      row.appendChild(
        h(
          'a',
          {
            class: 'ct-btn',
            href: this.client.certificateUrl(this.session),
            target: '_blank',
            rel: 'noopener',
          },
          this.t('certificate'),
        ),
      );
    if (es.cta && safeHref(es.cta.url))
      row.appendChild(
        h(
          'a',
          {
            class: 'ct-btn',
            href: es.cta.url,
            target: '_blank',
            rel: 'noopener noreferrer',
            on: { click: () => this.track('click', { cta: 'end_screen' }) },
          },
          es.cta.label,
        ),
      );
    if (es.showReplay || incomplete)
      row.appendChild(
        h(
          'button',
          { class: 'ct-btn ct-ghost', type: 'button', on: { click: () => void this.play() } },
          this.t('replay'),
        ),
      );
    if (!es.enabled && !incomplete && !graded) return;
    const card = h(
      'div',
      { class: 'ct-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ct-end-h' },
      h('h2', { id: 'ct-end-h' }, renderMergeTags(es.heading || this.t('thanks'), this.mergeCtx())),
      ...parts,
      row,
    );
    this.screen(card);
    (row.querySelector('a,button') as HTMLElement | null)?.focus();
  }

  // ───────────────────────── controls ─────────────────────────

  private buildControls() {
    const th = this.m.theme.controls;
    const bar = h('div', { class: 'ct-bar' });
    this.playBtn = h('button', {
      class: 'ct-ctl',
      type: 'button',
      on: { click: () => (this.media?.paused ? void this.play() : this.pause()) },
    });
    this.muteBtn = h('button', {
      class: 'ct-ctl',
      type: 'button',
      on: { click: () => this.media && (this.media.muted = !this.media.muted) },
    });
    this.fsBtn = h('button', {
      class: 'ct-ctl',
      type: 'button',
      on: { click: () => this.toggleFullscreen() },
    });
    this.timeEl = h('span', { class: 'ct-time', 'aria-hidden': 'true' });
    if (th.playPause) bar.appendChild(this.playBtn);
    if (th.volume) bar.appendChild(this.muteBtn);
    bar.appendChild(this.timeEl);
    bar.appendChild(h('span', { class: 'ct-spacer' }));
    const menuBtn = (label: string, ic: string, build: () => HTMLElement) => {
      const b = h(
        'button',
        {
          class: 'ct-ctl',
          type: 'button',
          'aria-label': label,
          'aria-haspopup': 'true',
          'aria-expanded': 'false',
          title: label,
        },
        icon(ic),
      );
      b.addEventListener('click', () => this.toggleMenu(b, build));
      return b;
    };
    if (th.chapters && this.m.settings.chapters.length)
      bar.appendChild(menuBtn(this.t('chapters'), 'list', () => this.chaptersMenu()));
    if (this.m.genie?.enabled && this.session)
      bar.appendChild(
        h(
          'button',
          {
            class: 'ct-ctl',
            type: 'button',
            'aria-label': this.t('askGenie'),
            title: this.t('askGenie'),
            on: { click: () => this.toggleAsk() },
          },
          icon('ask'),
        ),
      );
    if (this.m.settings.transcriptPanel && this.m.hasTranscript)
      bar.appendChild(
        h(
          'button',
          {
            class: 'ct-ctl ct-hide-sm',
            type: 'button',
            'aria-label': this.t('transcript'),
            title: this.t('transcript'),
            on: { click: () => this.toggleTranscript() },
          },
          icon('text'),
        ),
      );
    if (th.captions && this.m.video.captions.length)
      bar.appendChild(menuBtn(this.t('captions'), 'cc', () => this.captionsMenu()));
    if (th.speed) {
      const b = h(
        'button',
        {
          class: 'ct-ctl ct-hide-sm',
          type: 'button',
          'aria-label': this.t('speed'),
          'aria-haspopup': 'true',
          'aria-expanded': 'false',
          title: this.t('speed'),
        },
        '1×',
      );
      b.addEventListener('click', () => this.toggleMenu(b, () => this.speedMenu(b)));
      bar.appendChild(b);
    }
    bar.appendChild(menuBtn(this.t('language'), 'globe', () => this.localeMenu()));
    if (th.fullscreen && typeof this.root.requestFullscreen === 'function')
      bar.appendChild(this.fsBtn);

    const fill = h('div', { class: 'ct-fill' });
    const buffer = h('div', { class: 'ct-buffer' });
    const thumb = h('div', { class: 'ct-thumb' });
    const marks = h('div', {});
    const track = h('div', { class: 'ct-track' }, buffer, fill, marks, thumb);
    const progress = h(
      'div',
      {
        class: 'ct-progress',
        role: 'slider',
        tabindex: 0,
        'aria-label': this.t('seek'),
        'aria-valuemin': 0,
        'aria-disabled': this.m.settings.disableSeeking ? 'true' : null,
      },
      track,
    );
    this.prog = { fill, thumb, bar: progress, marks, buffer };
    const seekFrom = (e: PointerEvent) => {
      const r = track.getBoundingClientRect();
      this.requestSeek(((e.clientX - r.left) / r.width) * this.duration);
    };
    progress.addEventListener('pointerdown', (e) => {
      if (this.m.settings.disableSeeking) return;
      progress.setPointerCapture(e.pointerId);
      seekFrom(e);
      const move = (ev: PointerEvent) => seekFrom(ev);
      const up = () => {
        progress.removeEventListener('pointermove', move);
        progress.removeEventListener('pointerup', up);
      };
      progress.addEventListener('pointermove', move);
      progress.addEventListener('pointerup', up);
    });
    progress.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 10 : 5;
      const map: Record<string, number> = {
        ArrowRight: step,
        ArrowLeft: -step,
        PageUp: 30,
        PageDown: -30,
      };
      if (e.key in map) {
        e.preventDefault();
        e.stopPropagation();
        this.requestSeek(this.currentTime + map[e.key]!);
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        this.requestSeek(e.key === 'Home' ? 0 : this.duration);
      }
    });
    this.controls = h('div', { class: 'ct-controls' }, th.progress ? progress : null, bar);
    this.root.appendChild(this.controls);
    this.renderMarks();
    this.updatePlayButton();
    this.updateVolume();
    this.updateFsButton();
    this.updateProgress();
    const wake = () => {
      this.root.classList.remove('ct-idle');
      this.scheduleIdle();
    };
    this.root.addEventListener('pointermove', wake);
    this.root.addEventListener('focusin', wake);
    document.addEventListener('fullscreenchange', () => {
      this.updateFsButton();
      this.track('fullscreen', { on: document.fullscreenElement === this.root });
    });
  }

  private scheduleIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (
        this.media &&
        !this.media.paused &&
        !this.menu &&
        !this.root.contains(document.activeElement)
      )
        this.root.classList.add('ct-idle');
    }, 2800);
  }

  private renderMarks() {
    const d = this.duration;
    this.prog.marks.replaceChildren();
    if (!d) return;
    for (const c of this.m.settings.chapters)
      this.prog.marks.appendChild(
        h('span', {
          class: 'ct-mark ct-chap',
          style: `left:${(c.time / d) * 100}%`,
          title: c.title,
        }),
      );
    if (this.m.settings.showBranchMarkers)
      for (const t of this.rt.branchMarkers())
        this.prog.marks.appendChild(
          h('span', { class: 'ct-mark', style: `left:${(t / d) * 100}%` }),
        );
  }

  private updateProgress(at?: number) {
    if (!this.prog) return;
    const d = this.duration;
    const t = at ?? this.currentTime;
    const pct = d ? Math.min(100, (t / d) * 100) : 0;
    this.prog.fill.style.width = `${pct}%`;
    this.prog.thumb.style.left = `${pct}%`;
    this.prog.buffer.style.width = `${d ? Math.min(100, (this.rt.furthest / d) * 100) : 0}%`;
    this.prog.bar.setAttribute('aria-valuemax', String(Math.round(d)));
    this.prog.bar.setAttribute('aria-valuenow', String(Math.round(t)));
    this.prog.bar.setAttribute('aria-valuetext', `${fmtTime(t)} / ${fmtTime(d)}`);
    this.timeEl.textContent = `${fmtTime(t)} / ${fmtTime(d)}`;
    if (d && !this.prog.marks.childElementCount) this.renderMarks();
  }

  private updatePlayButton() {
    const paused = this.media?.paused ?? true;
    this.playBtn.replaceChildren(icon(paused ? 'play' : 'pause'));
    this.playBtn.setAttribute('aria-label', paused ? this.t('play') : this.t('pause'));
  }
  private updateVolume() {
    const muted = this.media?.muted ?? false;
    this.muteBtn.replaceChildren(icon(muted ? 'mute' : 'volume'));
    this.muteBtn.setAttribute('aria-label', muted ? this.t('unmute') : this.t('mute'));
  }
  private updateFsButton() {
    const on = document.fullscreenElement === this.root;
    this.fsBtn.replaceChildren(icon(on ? 'exitFull' : 'full'));
    this.fsBtn.setAttribute('aria-label', on ? this.t('exitFullscreen') : this.t('fullscreen'));
  }
  private toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void this.root.requestFullscreen?.().catch(() => undefined);
  }

  private toggleMenu(btn: HTMLElement, build: () => HTMLElement) {
    const close = () => {
      this.menu?.remove();
      this.menu = null;
      btn.setAttribute('aria-expanded', 'false');
    };
    if (this.menu) {
      const same = this.menu.dataset.owner === btn.getAttribute('aria-label');
      close();
      if (same) return;
    }
    const menu = build();
    menu.dataset.owner = btn.getAttribute('aria-label') ?? '';
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        close();
        btn.focus();
      }
    });
    menu.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) {
        close();
        btn.focus();
      }
    });
    this.menu = menu;
    btn.setAttribute('aria-expanded', 'true');
    this.root.appendChild(menu);
    menu.querySelector<HTMLElement>('button')?.focus();
  }

  private menuEl(label: string, items: { label: string; checked?: boolean; run: () => void }[]) {
    const m = h('div', { class: 'ct-menu', role: 'menu', 'aria-label': label });
    for (const it of items)
      m.appendChild(
        h(
          'button',
          {
            type: 'button',
            role: it.checked === undefined ? 'menuitem' : 'menuitemradio',
            'aria-checked': it.checked === undefined ? null : String(it.checked),
            on: { click: it.run },
          },
          it.label,
        ),
      );
    return m;
  }

  private chaptersMenu() {
    return this.menuEl(
      this.t('chapters'),
      [...this.m.settings.chapters]
        .sort((a, b) => a.time - b.time)
        .map((c) => ({
          label: `${fmtTime(c.time)}  ${c.title}`,
          run: () => {
            this.track('chapter', { time: c.time });
            this.requestSeek(c.time);
          },
        })),
    );
  }

  private captionsMenu() {
    const tracks = this.media?.textTracks() ?? [];
    return this.menuEl(this.t('captions'), [
      {
        label: this.t('captionsOff'),
        checked: !tracks.some((t) => t.active),
        run: () => this.setCaptions(null),
      },
      ...tracks.map((tr) => ({
        label: tr.label,
        checked: tr.active,
        run: () => this.setCaptions(tr.lang),
      })),
    ]);
  }
  private setCaptions(lang: string | null) {
    this.media?.setTextTrack(lang);
    this.track('captions', { lang });
  }

  private speedMenu(btn: HTMLElement) {
    return this.menuEl(
      this.t('speed'),
      SPEEDS.map((s) => ({
        label: `${s}×`,
        checked: (this.media?.playbackRate ?? 1) === s,
        run: () => {
          if (this.media) this.media.playbackRate = s;
          btn.textContent = `${s}×`;
        },
      })),
    );
  }

  private localeMenu() {
    const items = new Map<string, string>();
    for (const [code, l] of Object.entries(LOCALES)) items.set(code, l.name);
    for (const tr of this.m.translations ?? [])
      if (!items.has(tr.lang)) items.set(tr.lang, tr.label);
    const current = this.contentLang ?? this.locale;
    return this.menuEl(
      this.t('language'),
      [...items].map(([code, label]) => ({
        label,
        checked: code === current,
        run: () => void this.setLocale(code),
      })),
    );
  }

  /** Swap interaction text to a server-side translation (or back to the original). */
  private async switchContent(code: string) {
    if (this.o.manifest || !this.o.publicId) return;
    const base = code.split('-')[0]!;
    const has = (this.m.translations ?? []).some((t) => t.lang.split('-')[0] === base);
    if (!has && !this.contentLang) return;
    try {
      const next = await this.client.manifest(this.o.publicId, {
        vt: this.o.viewerToken,
        at: this.accessToken,
        lang: has ? code : null,
      });
      const byId = new Map(next.interactions.map((i) => [i.id, i]));
      for (const it of this.m.interactions) {
        const n = byId.get(it.id);
        if (n) it.config = n.config;
      }
      this.m.settings.endScreen = next.settings.endScreen;
      this.m.settings.chapters = next.settings.chapters;
      this.m.lang = next.lang;
      this.contentLang = next.lang;
    } catch {
      /* keep the current language */
    }
  }

  private async setLocale(code: string) {
    await this.switchContent(code);
    if (this.m.hasTranscript) void this.loadTranscript(code);
    this.locale = resolveLocale(code);
    this.t = translator(this.locale);
    this.root.lang = this.locale;
    this.track('locale', { locale: this.locale });
    // Rebuild chrome with the new strings; open elements re-render on their next appearance.
    this.controls?.remove();
    this.buildControls();
    for (const [, m] of this.mounted) {
      m.release?.();
      m.wrap.remove();
    }
    this.mounted.clear();
    this.renderElements(this.currentTime);
  }

  // ───────────────────────── transcript ─────────────────────────

  private async loadTranscript(lang = this.contentLang ?? this.locale) {
    const base = lang.split('-')[0]!;
    const tr =
      this.m.video.captions.find((c) => c.lang.split('-')[0] === base) ?? this.m.video.captions[0];
    if (!tr) return;
    try {
      const res = await fetch(tr.url);
      if (res.ok) this.cues = parseVtt(await res.text());
    } catch {
      /* transcript is optional */
    }
  }

  private toggleTranscript() {
    if (this.panel) {
      const wasTranscript = this.panel.dataset.panel !== 'ask';
      this.panel.remove();
      this.panel = null;
      if (wasTranscript) return;
    }
    const list = h('ol', {});
    const search = h('input', {
      type: 'search',
      class: 'ct-input',
      'aria-label': this.t('searchTranscript'),
      placeholder: this.t('searchTranscript'),
    });
    const render = () => {
      const q = search.value.trim().toLowerCase();
      list.replaceChildren(
        ...this.cues
          .filter((c) => !q || c.text.toLowerCase().includes(q))
          .map((c) =>
            h(
              'li',
              {},
              h(
                'button',
                {
                  type: 'button',
                  'data-start': c.start,
                  on: { click: () => this.requestSeek(c.start) },
                },
                h('span', { class: 'ct-time' }, fmtTime(c.start)),
                c.text,
              ),
            ),
          ),
      );
    };
    search.addEventListener('input', render);
    render();
    const closeBtn = h(
      'button',
      {
        class: 'ct-ctl',
        type: 'button',
        'aria-label': this.t('close'),
        on: { click: () => this.toggleTranscript() },
      },
      icon('close'),
    );
    this.panel = h(
      'aside',
      { class: 'ct-panel', 'aria-label': this.t('transcript') },
      h('div', { class: 'ct-panel-head' }, h('span', {}, this.t('transcript')), closeBtn),
      search,
      list,
    );
    this.root.appendChild(this.panel);
    search.focus();
  }

  // ───────────────────────── Genie (viewer questions) ─────────────────────────

  private toggleAsk() {
    if (this.panel) {
      const wasAsk = this.panel.dataset.panel === 'ask';
      this.panel.remove();
      this.panel = null;
      if (wasAsk) return;
    }
    const log = (this.askLog ??= h('div', { class: 'ct-ask-log', 'aria-live': 'polite' }));
    if (!log.childElementCount && this.m.genie?.greeting)
      log.appendChild(h('p', { class: 'ct-ask-a' }, this.m.genie.greeting));
    const input = h('input', {
      type: 'text',
      class: 'ct-input',
      maxlength: 300,
      'aria-label': this.t('askPlaceholder'),
      placeholder: this.t('askPlaceholder'),
    });
    const btn = h('button', { class: 'ct-btn', type: 'submit' }, this.t('ask'));
    const form = h('form', { class: 'ct-ask-form' }, input, btn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = input.value.trim();
      if (q.length < 2 || !this.session) return;
      input.value = '';
      btn.disabled = true;
      log.appendChild(h('p', { class: 'ct-ask-q' }, q));
      const pending = h('p', { class: 'ct-ask-a' }, this.t('thinking'));
      log.appendChild(pending);
      try {
        const r = await this.client.ask(this.session, q);
        const links = r.citations.map((c) =>
          h(
            'button',
            {
              type: 'button',
              class: 'ct-chip',
              'aria-label': `${this.t('jumpTo')} ${fmtTime(c.start)}`,
              on: { click: () => this.requestSeek(c.start) },
            },
            fmtTime(c.start),
          ),
        );
        pending.replaceChildren(
          r.answer,
          ...(links.length ? [h('span', { class: 'ct-chips' }, ...links)] : []),
        );
      } catch {
        pending.textContent = this.t('askFailed');
      } finally {
        btn.disabled = false;
        log.scrollTop = log.scrollHeight;
      }
    });
    const closeBtn = h(
      'button',
      {
        class: 'ct-ctl',
        type: 'button',
        'aria-label': this.t('close'),
        on: { click: () => this.toggleAsk() },
      },
      icon('close'),
    );
    this.panel = h(
      'aside',
      { class: 'ct-panel', 'aria-label': this.t('askGenie'), 'data-panel': 'ask' },
      h('div', { class: 'ct-panel-head' }, h('span', {}, this.t('askGenie')), closeBtn),
      log,
      form,
    );
    this.root.appendChild(this.panel);
    input.focus();
  }

  private highlightCue(t: number) {
    if (!this.panel) return;
    for (const b of Array.from(this.panel.querySelectorAll<HTMLElement>('button[data-start]'))) {
      const cue = this.cues.find((c) => String(c.start) === b.dataset.start);
      const on = !!cue && t >= cue.start && t < cue.end;
      if (on) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
  }

  // ───────────────────────── keyboard, consent, lifecycle ─────────────────────────

  private bindKeys() {
    this.root.addEventListener('keydown', (e) => {
      const tgt = e.target as HTMLElement;
      if (
        tgt.closest('input,textarea,select,[role=dialog],.ct-menu') ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      )
        return;
      const key = e.key.toLowerCase();
      if (key === ' ' || key === 'k') {
        if (tgt.tagName === 'BUTTON' && key === ' ') return;
        e.preventDefault();
        if (this.media?.paused) void this.play();
        else this.pause();
      } else if (key === 'arrowright' || key === 'arrowleft') {
        if (tgt.getAttribute('role') === 'slider') return;
        e.preventDefault();
        this.requestSeek(this.currentTime + (key === 'arrowright' ? 5 : -5));
      } else if (key === 'm' && this.media) this.media.muted = !this.media.muted;
      else if (key === 'f') this.toggleFullscreen();
      else if (key === 'c') {
        const tracks = this.media?.textTracks() ?? [];
        this.setCaptions(tracks.some((tr) => tr.active) ? null : (tracks[0]?.lang ?? null));
      }
    });
  }

  private consentBanner() {
    const accept = h('button', { class: 'ct-btn', type: 'button' }, this.t('accept'));
    const decline = h('button', { class: 'ct-btn ct-ghost', type: 'button' }, this.t('decline'));
    const banner = h(
      'div',
      { class: 'ct-banner', role: 'region', 'aria-label': this.t('consentText') },
      h('span', {}, this.t('consentText')),
      accept,
      decline,
    );
    accept.addEventListener('click', () => {
      this.tracking = true;
      banner.remove();
    });
    decline.addEventListener('click', () => {
      this.tracking = false;
      this.tracker?.stop();
      banner.remove();
    });
    this.root.appendChild(banner);
  }

  private bindLifecycle() {
    const hide = () => {
      if (document.visibilityState === 'hidden') {
        this.heartbeat();
        this.tracker?.beacon();
      }
    };
    const pagehide = () => {
      this.heartbeat();
      this.tracker?.beacon();
    };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', pagehide);
    this.disposers.push(() => document.removeEventListener('visibilitychange', hide));
    this.disposers.push(() => window.removeEventListener('pagehide', pagehide));
    window.addEventListener('online', () => void this.tracker?.flush());
  }

  // ───────────────────────── events out ─────────────────────────

  private track(type: Parameters<EventTracker['track']>[0], data?: Record<string, unknown>) {
    if (!this.tracker || !this.tracking) return;
    this.tracker.track(type, this.currentTime, data);
  }

  private announce(msg: string) {
    this.live.textContent = '';
    // Re-set after a tick so repeated messages are announced.
    setTimeout(() => (this.live.textContent = msg), 30);
  }

  on(name: string, fn: (d: Record<string, unknown>) => void) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name)!.add(fn);
    return () => this.listeners.get(name)?.delete(fn);
  }

  private emit(name: string, data: Record<string, unknown>) {
    this.o.onEvent?.(name, data);
    for (const fn of this.listeners.get(name) ?? []) fn(data);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.heartbeat();
    this.tracker?.beacon();
    this.tracker?.stop();
    for (const d of this.disposers) d();
    this.media?.destroy();
    this.container.replaceChildren();
  }
}
