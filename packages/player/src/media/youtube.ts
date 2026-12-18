import { Emitter, type MediaController, type MediaEvent } from './types';
import { loadScript, TimePoller } from './util';

interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(s: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  setVolume(v: number): void;
  getVolume(): number;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
  setPlaybackRate(r: number): void;
  getPlaybackRate(): number;
  destroy(): void;
}
declare global {
  interface Window {
    YT?: {
      Player: new (el: HTMLElement, opts: unknown) => YTPlayer;
      PlayerState: Record<string, number>;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiReady: Promise<void> | null = null;
function loadYouTubeApi(): Promise<void> {
  apiReady ??= new Promise<void>((resolve) => {
    if (window.YT?.Player) return resolve();
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    void loadScript('https://www.youtube.com/iframe_api');
  });
  return apiReady;
}

/** YouTube via the official IFrame Player API (privacy-enhanced domain). */
export class YouTubeController implements MediaController {
  readonly kind = 'youtube' as const;
  private emitter = new Emitter();
  private poller: TimePoller;
  private state = -1;
  private constructor(
    readonly element: HTMLElement,
    private player: YTPlayer,
  ) {
    this.poller = new TimePoller(() => this.emitter.emit('timeupdate'));
  }

  static async create(container: HTMLElement, videoId: string): Promise<YouTubeController> {
    await loadYouTubeApi();
    const host = document.createElement('div');
    host.style.width = '100%';
    host.style.height = '100%';
    container.appendChild(host);
    let ctl!: YouTubeController;
    await new Promise<void>((resolve) => {
      const player = new window.YT!.Player(host, {
        host: 'https://www.youtube-nocookie.com',
        videoId,
        width: '100%',
        height: '100%',
        playerVars: {
          controls: 0,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          disablekb: 1,
          iv_load_policy: 3,
          cc_load_policy: 0,
        },
        events: {
          onReady: () => resolve(),
          onStateChange: (e: { data: number }) => ctl?.onState(e.data),
          onError: (e: { data: number }) =>
            ctl?.emitter.emit('error', new Error(`YouTube error ${e.data}`)),
        },
      });
      ctl = new YouTubeController(container.lastElementChild as HTMLElement, player);
    });
    ctl.emitter.emit('durationchange');
    ctl.emitter.emit('ready');
    return ctl;
  }

  private onState(s: number) {
    const prev = this.state;
    this.state = s;
    // -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
    if (s === 1) {
      this.poller.start();
      this.emitter.emit('play');
      this.emitter.emit('playing');
    } else this.poller.stop();
    if (s === 2) this.emitter.emit('pause');
    if (s === 0) this.emitter.emit('ended');
    if (s === 3) this.emitter.emit('waiting');
    if (prev === -1 && s !== -1) this.emitter.emit('durationchange');
  }
  async play() {
    this.player.playVideo();
  }
  pause() {
    this.player.pauseVideo();
  }
  seek(s: number) {
    this.player.seekTo(Math.max(0, s), true);
    setTimeout(() => this.emitter.emit('seeked'), 0);
  }
  get currentTime() {
    return this.player.getCurrentTime() || 0;
  }
  get duration() {
    return this.player.getDuration() || 0;
  }
  get paused() {
    return this.state !== 1 && this.state !== 3;
  }
  get ended() {
    return this.state === 0;
  }
  get volume() {
    return this.player.getVolume() / 100;
  }
  set volume(v: number) {
    this.player.setVolume(Math.round(v * 100));
    this.emitter.emit('volumechange');
  }
  get muted() {
    return this.player.isMuted();
  }
  set muted(m: boolean) {
    if (m) this.player.mute();
    else this.player.unMute();
    this.emitter.emit('volumechange');
  }
  get playbackRate() {
    return this.player.getPlaybackRate();
  }
  set playbackRate(r: number) {
    this.player.setPlaybackRate(r);
    this.emitter.emit('ratechange');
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
    this.player.destroy();
    this.element.remove();
    this.emitter.clear();
  }
}
