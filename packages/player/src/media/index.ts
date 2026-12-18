import type { CaptionTrack, PlayableSource } from '@clickthrough/shared';
import { Html5Controller } from './html5';
import type { MediaController } from './types';

export type { MediaController, MediaEvent } from './types';
export { Emitter } from './types';

export interface CreateMediaOptions {
  captions?: CaptionTrack[];
  poster?: string | null;
}

/**
 * Create the right controller for a playable source. Third-party providers are
 * loaded lazily so their SDK code never ships to viewers of hosted videos.
 */
export async function createMediaController(
  container: HTMLElement,
  source: PlayableSource,
  opts: CreateMediaOptions = {},
): Promise<MediaController> {
  switch (source.kind) {
    case 'hls':
    case 'mp4':
      return new Html5Controller(container, source.kind, source.url, opts);
    case 'youtube': {
      const { YouTubeController } = await import('./youtube');
      return YouTubeController.create(container, source.videoId);
    }
    case 'vimeo': {
      const { VimeoController } = await import('./vimeo');
      return VimeoController.create(container, source.videoId, source.hash);
    }
    case 'wistia': {
      const { WistiaController } = await import('./wistia');
      return WistiaController.create(container, source.mediaId);
    }
  }
}
