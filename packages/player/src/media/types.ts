import type { PlayableSource } from '@clickthrough/shared';

export type MediaEvent =
  | 'ready'
  | 'play'
  | 'pause'
  | 'timeupdate'
  | 'seeked'
  | 'ended'
  | 'durationchange'
  | 'error'
  | 'ratechange'
  | 'volumechange'
  | 'waiting'
  | 'playing';

/**
 * Uniform control surface over every playback technology (HTML5/HLS, YouTube, Vimeo, Wistia).
 * The player and editor only talk to this interface.
 */
export interface MediaController {
  readonly kind: PlayableSource['kind'];
  readonly element: HTMLElement;
  play(): Promise<void>;
  pause(): void;
  seek(seconds: number): void;
  readonly currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly ended: boolean;
  volume: number;
  muted: boolean;
  playbackRate: number;
  /** Caption track languages the adapter can toggle (HTML5 only). */
  textTracks(): { lang: string; label: string; active: boolean }[];
  setTextTrack(lang: string | null): void;
  on(event: MediaEvent, fn: (detail?: unknown) => void): () => void;
  destroy(): void;
}

export class Emitter {
  private handlers = new Map<string, Set<(d?: unknown) => void>>();
  on(event: string, fn: (d?: unknown) => void): () => void {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(fn);
    return () => this.handlers.get(event)?.delete(fn);
  }
  emit(event: string, detail?: unknown): void {
    for (const fn of this.handlers.get(event) ?? []) {
      try {
        fn(detail);
      } catch (err) {
        console.error(err);
      }
    }
  }
  clear(): void {
    this.handlers.clear();
  }
}
