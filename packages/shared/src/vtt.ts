export interface Cue {
  start: number;
  end: number;
  text: string;
}

const ts = (s: string) => {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/.exec(s);
  if (!m) return NaN;
  return (
    Number(m[1] ?? 0) * 3600 +
    Number(m[2]) * 60 +
    Number(m[3]) +
    Number(m[4]!.padEnd(3, '0')) / 1000
  );
};

/** Parse WebVTT into plain-text cues (tags stripped). */
export function parseVtt(text: string): Cue[] {
  const cues: Cue[] = [];
  for (const block of text.replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i]!.split('-->');
    const start = ts(a ?? '');
    const end = ts(b ?? '');
    const body = lines
      .slice(i + 1)
      .join(' ')
      .replace(/<[^>]*>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .trim();
    if (!Number.isNaN(start) && !Number.isNaN(end) && body) cues.push({ start, end, text: body });
  }
  return cues;
}

const pad = (n: number, w = 2) => String(Math.floor(n)).padStart(w, '0');
const stamp = (t: number) => {
  const ms = Math.round(t * 1000);
  return `${pad(ms / 3_600_000)}:${pad((ms / 60_000) % 60)}:${pad((ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
};
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Serialize cues as WebVTT. Text is escaped, so cue markup cannot be injected. */
export function toVtt(cues: Cue[]): string {
  const body = cues
    .map((c) => `${stamp(c.start)} --> ${stamp(c.end)}\n${escape(c.text.replace(/\n+/g, ' '))}`)
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}

/**
 * Turn an untimed plain-text transcript into cues by spreading its sentences across the
 * video in proportion to their length. Timings are approximate.
 */
export function textToCues(text: string, durationSec: number): Cue[] {
  const sentences = text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const total = sentences.reduce((n, s) => n + s.length, 0) || 1;
  const cues: Cue[] = [];
  let t = 0;
  for (const s of sentences) {
    const d = (s.length / total) * Math.max(durationSec, 1);
    cues.push({ start: t, end: t + d, text: s });
    t += d;
  }
  return cues;
}

/** Accept WebVTT (or SRT) when it has timings, otherwise treat the input as plain text. */
export function parseTranscript(input: string, durationSec: number): Cue[] {
  if (input.includes('-->')) return parseVtt(input);
  return textToCues(input, durationSec);
}
