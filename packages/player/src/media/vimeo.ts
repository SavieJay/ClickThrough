import { Emitter, type MediaController, type MediaEvent } from './types';

/**
 * Vimeo via its documented postMessage player API (no SDK download needed).
 * State is mirrored from events because the API is asynchronous.
 */
export class VimeoController implements MediaController {
  readonly kind = 'vimeo' as const;
  private emitter = new Emitter();
  private time = 0;
  private dur = 0;
  private isPaused = true;
  private isEnded = false;
  private vol = 1;
  private mute = false;
  private rate = 1;
  private origin = 'https://player.vimeo.com';
  private onMessage = (e: MessageEvent) => this.handle(e);

  private constructor(readonly element: HTMLIFrameElement) {}

  static async create(
    container: HTMLElement,
    videoId: string,
    hash?: string,
  ): Promise<VimeoController> {
    const iframe = document.createElement('iframe');
    const params = new URLSearchParams({
      controls: '0',
      dnt: '1',
      playsinline: '1',
      title: '0',
      byline: '0',
      portrait: '0',
      api: '1',
    });
    if (hash) params.set('h', hash);
    iframe.src = `https://player.vimeo.com/video/${encodeURIComponent(videoId)}?${params}`;
    iframe.allow = 'autoplay; fullscreen; picture-in-picture';
    iframe.title = 'Video';
    Object.assign(iframe.style, { width: '100%', height: '100%', border: '0', display: 'block' });
    container.appendChild(iframe);
    const ctl = new VimeoController(iframe);
    window.addEventListener('message', ctl.onMessage);
    await new Promise<void>((resolve) => {
      const off = ctl.emitter.on('ready', () => {
        off();
        resolve();
      });
    });
    return ctl;
  }

  private post(method: string, value?: unknown) {
    this.element.contentWindow?.postMessage(
      JSON.stringify(value === undefined ? { method } : { method, value }),
      this.origin,
    );
  }

  private handle(e: MessageEvent) {
    if (e.origin !== this.origin || e.source !== this.element.contentWindow) return;
    let data: { event?: string; method?: string; value?: unknown; data?: Record<string, number> };
    try {
      data = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
    } catch {
      return;
    }
    if (data.event === 'ready') {
      for (const ev of [
        'play',
        'pause',
        'ended',
        'timeupdate',
        'seeked',
        'volumechange',
        'playbackratechange',
        'bufferstart',
        'error',
      ]) {
        this.post('addEventListener', ev);
      }
      this.post('getDuration');
      this.emitter.emit('ready');
      return;
    }
    if (data.method === 'getDuration') {
      this.dur = Number(data.value) || 0;
      this.emitter.emit('durationchange');
      return;
    }
    const d = data.data ?? {};
    switch (data.event) {
      case 'timeupdate':
        this.time = d.seconds ?? this.time;
        if (d.duration && d.duration !== this.dur) {
          this.dur = d.duration;
          this.emitter.emit('durationchange');
        }
        this.emitter.emit('timeupdate');
        break;
      case 'play':
        this.isPaused = false;
        this.isEnded = false;
        this.emitter.emit('play');
        this.emitter.emit('playing');
        break;
      case 'pause':
        this.isPaused = true;
        this.emitter.emit('pause');
        break;
      case 'ended':
        this.isPaused = true;
        this.isEnded = true;
        this.emitter.emit('ended');
        break;
      case 'seeked':
        this.time = d.seconds ?? this.time;
        this.emitter.emit('seeked');
        break;
      case 'volumechange':
        this.vol = d.volume ?? this.vol;
        this.emitter.emit('volumechange');
        break;
      case 'playbackratechange':
        this.rate = d.playbackRate ?? this.rate;
        this.emitter.emit('ratechange');
        break;
      case 'bufferstart':
        this.emitter.emit('waiting');
        break;
      case 'error':
        this.emitter.emit('error', new Error('Vimeo playback error'));
        break;
    }
  }

  async play() {
    this.post('play');
  }
  pause() {
    this.post('pause');
  }
  seek(s: number) {
    this.time = Math.max(0, s);
    this.post('setCurrentTime', this.time);
  }
  get currentTime() {
    return this.time;
  }
  get duration() {
    return this.dur;
  }
  get paused() {
    return this.isPaused;
  }
  get ended() {
    return this.isEnded;
  }
  get volume() {
    return this.vol;
  }
  set volume(v: number) {
    this.vol = v;
    this.post('setVolume', v);
  }
  get muted() {
    return this.mute;
  }
  set muted(m: boolean) {
    this.mute = m;
    this.post('setMuted', m);
  }
  get playbackRate() {
    return this.rate;
  }
  set playbackRate(r: number) {
    this.rate = r;
    this.post('setPlaybackRate', r);
  }
  textTracks() {
    return [];
  }
  setTextTrack() {}
  on(event: MediaEvent, fn: (d?: unknown) => void) {
    return this.emitter.on(event, fn);
  }
  destroy() {
    window.removeEventListener('message', this.onMessage);
    this.element.remove();
    this.emitter.clear();
  }
}
