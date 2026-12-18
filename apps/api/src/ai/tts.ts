/**
 * Text-to-speech for dubbing. ADAPTER STUB: no TTS vendor is wired up yet, so the default
 * provider reports itself unavailable and dubbing requests are recorded as `unavailable`.
 * To add one (e.g. ElevenLabs, Azure, Polly), implement `synthesize` to return audio for
 * each caption cue, mix it into a new audio rendition, and select it in `ttsProvider()`.
 */
export interface TtsProvider {
  readonly name: string;
  readonly available: boolean;
  synthesize(text: string, opts: { lang: string; voice?: string }): Promise<Buffer>;
}

export class StubTtsProvider implements TtsProvider {
  readonly name = 'none';
  readonly available = false;
  async synthesize(): Promise<Buffer> {
    throw new Error('No text-to-speech provider is configured');
  }
}

let provider: TtsProvider = new StubTtsProvider();
export const ttsProvider = () => provider;
export const setTtsProvider = (p: TtsProvider) => {
  provider = p;
};
