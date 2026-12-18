import { Emitter, type MediaController, type MediaEvent } from './types';
import { loadScript, TimePoller } from './util';

interface WistiaVideo {
  play(): void;
  pause(): void;
  time(t?: number): number;
  duration(): number;
  state(): 'beforeplay' | 'playing' | 'paused' | 'ended';
  volume(v?: number): number;
  mute(): void;
  unmute(): void;
  isMuted(): boolean;
  playbackRate(r?: number): number;
  bind(event: string, fn: (...a: unknown[]) => void): void;
  remove(): void;
}
declare global {
  interface Window {
    _wq?: unknown[];
  }
}

/** Wistia via the official E-v1 player API. */
export class WistiaController implements MediaController {
  readonly kind = 'wistia' as const;
  private emitter = new Emitter();
  private poller = new TimePoller(() => this.emitter.emit('timeupdate'));
  private constructor(
    readonly element: HTMLElement,
    private v: WistiaVideo,
  ) {}

  static async create(container: HTMLElement, mediaId: string): Promise<WistiaController> {
    const safeId = mediaId.replace(/[^a-z0-9]/gi, '');
    const host = document.createElement('div');
    host.className = `wistia_embed wistia_async_${safeId} videoFoam=false playbar=false controlsVisibleOnLoad=false playButton=false settingsControl=false fullscreenButton=false volumeControl=false`;
    Object.assign(host.style, { width: '100%', height: '100%' });
    container.appendChild(host);
    window._wq = window._wq || [];
    const video = await new Promise<WistiaVideo>((resolve) => {
      window._wq!.push({ id: safeId, onReady: (v: WistiaVideo) => resolve(v) });
      void loadScript('https://fast.wistia.com/assets/external/E-v1.js');
    });
    const ctl = new WistiaController(host, video);
    video.bind('play', () => {
      ctl.poller.start();
      ctl.emitter.emit('play');
      ctl.emitter.emit('playing');
    });
    video.bind('pause', () => {
      ctl.poller.stop();
      ctl.emitter.emit('pause');
    });
    video.bind('end', () => {
      ctl.poller.stop();
      ctl.emitter.emit('ended');
    });
    video.bind('seek', () => ctl.emitter.emit('seeked'));
    video.bind('volumechange', () => ctl.emitter.emit('volumechange'));
    video.bind('playbackratechange', () => ctl.emitter.emit('ratechange'));
    ctl.emitter.emit('durationchange');
    ctl.emitter.emit('ready');
    return ctl;
  }

  async play() {
    this.v.play();
  }
  pause() {
    this.v.pause();
  }
  seek(s: number) {
    this.v.time(Math.max(0, s));
  }
  get currentTime() {
    return this.v.time();
  }
  get duration() {
    return this.v.duration();
  }
  get paused() {
    return this.v.state() !== 'playing';
  }
  get ended() {
    return this.v.state() === 'ended';
  }
  get volume() {
    return this.v.volume();
  }
  set volume(x: number) {
    this.v.volume(x);
  }
  get muted() {
    return this.v.isMuted();
  }
  set muted(m: boolean) {
    if (m) this.v.mute();
    else this.v.unmute();
  }
  get playbackRate() {
    return this.v.playbackRate();
  }
  set playbackRate(r: number) {
    this.v.playbackRate(r);
  }
  textTracks() {
    return [];
  }
  setTextTrack() {}
  on(event: MediaEvent, fn: (d?: unknown) => void) {
    return this.emitter.on(event, fn);
  }
  destroy() {
    this.poller.stop();
    this.v.remove();
    this.element.remove();
    this.emitter.clear();
  }
}
