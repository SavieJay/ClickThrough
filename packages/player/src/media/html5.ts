import type { CaptionTrack } from '@clickthrough/shared';
import { Emitter, type MediaController, type MediaEvent } from './types';

const EVENTS: MediaEvent[] = [
  'play',
  'pause',
  'timeupdate',
  'seeked',
  'ended',
  'durationchange',
  'error',
  'ratechange',
  'volumechange',
  'waiting',
  'playing',
];

/** HTML5 <video> with hls.js loaded on demand for browsers without native HLS. */
export class Html5Controller implements MediaController {
  readonly element: HTMLVideoElement;
  private emitter = new Emitter();
  private hls: { destroy(): void } | null = null;
  private disposers: (() => void)[] = [];

  constructor(
    container: HTMLElement,
    readonly kind: 'hls' | 'mp4',
    url: string,
    opts: { captions?: CaptionTrack[]; poster?: string | null; crossOrigin?: boolean } = {},
  ) {
    const v = document.createElement('video');
    v.playsInline = true;
    v.preload = 'metadata';
    v.setAttribute('webkit-playsinline', '');
    if (opts.crossOrigin !== false) v.crossOrigin = 'anonymous';
    if (opts.poster) v.poster = opts.poster;
    v.style.width = '100%';
    v.style.height = '100%';
    v.style.display = 'block';
    v.style.background = '#000';
    for (const c of opts.captions ?? []) {
      const t = document.createElement('track');
      t.kind = c.kind;
      t.label = c.label;
      t.srclang = c.lang;
      t.src = c.url;
      v.appendChild(t);
    }
    container.appendChild(v);
    this.element = v;
    for (const ev of EVENTS) {
      const fn = () => this.emitter.emit(ev, ev === 'error' ? v.error : undefined);
      v.addEventListener(ev, fn);
      this.disposers.push(() => v.removeEventListener(ev, fn));
    }
    const ready = () => this.emitter.emit('ready');
    v.addEventListener('loadedmetadata', ready, { once: true });

    if (kind === 'mp4' || v.canPlayType('application/vnd.apple.mpegurl')) {
      v.src = url;
    } else {
      void import('hls.js').then(({ default: Hls }) => {
        if (!Hls.isSupported()) {
          this.emitter.emit('error', new Error('HLS is not supported in this browser'));
          return;
        }
        const hls = new Hls({ capLevelToPlayerSize: true, maxBufferLength: 30 });
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (data.fatal) this.emitter.emit('error', new Error(data.details));
        });
        hls.loadSource(url);
        hls.attachMedia(v);
        this.hls = hls;
      });
    }
  }

  play() {
    return this.element.play();
  }
  pause() {
    this.element.pause();
  }
  seek(s: number) {
    const d = this.duration;
    this.element.currentTime = Math.max(0, d ? Math.min(s, d) : s);
  }
  get currentTime() {
    return this.element.currentTime;
  }
  get duration() {
    return Number.isFinite(this.element.duration) ? this.element.duration : 0;
  }
  get paused() {
    return this.element.paused;
  }
  get ended() {
    return this.element.ended;
  }
  get volume() {
    return this.element.volume;
  }
  set volume(v: number) {
    this.element.volume = Math.min(1, Math.max(0, v));
  }
  get muted() {
    return this.element.muted;
  }
  set muted(m: boolean) {
    this.element.muted = m;
  }
  get playbackRate() {
    return this.element.playbackRate;
  }
  set playbackRate(r: number) {
    this.element.playbackRate = r;
  }
  textTracks() {
    return [...this.element.textTracks].map((t) => ({
      lang: t.language,
      label: t.label,
      active: t.mode === 'showing',
    }));
  }
  setTextTrack(lang: string | null) {
    for (const t of this.element.textTracks)
      t.mode = lang && t.language === lang ? 'showing' : 'disabled';
  }
  on(event: MediaEvent, fn: (d?: unknown) => void) {
    return this.emitter.on(event, fn);
  }
  destroy() {
    this.disposers.forEach((d) => d());
    this.hls?.destroy();
    this.element.removeAttribute('src');
    this.element.load();
    this.element.remove();
    this.emitter.clear();
  }
}
