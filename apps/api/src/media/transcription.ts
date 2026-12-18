/**
 * Pluggable speech-to-text. Implementations return WebVTT. The default stub
 * returns null (no captions). Wire a real provider (e.g. Whisper, Deepgram,
 * AssemblyAI) by implementing this interface and selecting it in `transcriber()`.
 */
export interface TranscriptionProvider {
  readonly name: string;
  transcribe(
    audioFile: string,
    opts: { language?: string },
  ): Promise<{ lang: string; vtt: string } | null>;
}

export class NoopTranscriptionProvider implements TranscriptionProvider {
  readonly name = 'none';
  async transcribe(): Promise<null> {
    return null;
  }
}

let provider: TranscriptionProvider = new NoopTranscriptionProvider();
export function transcriber(): TranscriptionProvider {
  return provider;
}
export function setTranscriber(p: TranscriptionProvider): void {
  provider = p;
}
