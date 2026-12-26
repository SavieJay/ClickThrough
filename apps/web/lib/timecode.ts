/** 75.5 → "1:15.5" (tenths of a second; minutes keep counting past an hour). */
export function formatTimecode(sec: number): string {
  const t = Math.max(0, Math.round(sec * 10) / 10);
  const m = Math.floor(t / 60);
  const s = (t - m * 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}

/** "1:15.5", "75.5" or "1:02:03" → seconds (to a tenth); null when unreadable. */
export function parseTimecode(text: string): number | null {
  const v = text.trim();
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(v)) return null;
  const parts = v.split(':').map(Number);
  // Seconds and minutes after the first part must be under 60 ("1:75" is a typo, not 2:15).
  if (parts.slice(1).some((n) => n >= 60)) return null;
  const sec = parts.reduce((acc, n) => acc * 60 + n, 0);
  return Number.isFinite(sec) ? Math.round(sec * 10) / 10 : null;
}
