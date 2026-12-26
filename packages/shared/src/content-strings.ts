/**
 * Viewer-facing text inside interactions and settings, addressed by dotted JSON paths.
 * Used to translate a video without touching ids, URLs, answer keys or geometry.
 */

/** Object keys whose string values are shown to viewers. Anything else is left alone. */
const TEXT_KEYS = new Set([
  'prompt',
  'label',
  'text',
  'feedback',
  'feedbackCorrect',
  'feedbackIncorrect',
  'submitLabel',
  'trueLabel',
  'falseLabel',
  'placeholder',
  'lowLabel',
  'highLabel',
  'heading',
  'description',
  'successMessage',
  'title',
  'body',
  'productName',
  'ctaLabel',
  'alt',
  'greeting',
  'tooltip',
  'caption',
  'linkLabel',
  'subject',
]);
/** Arrays of plain strings that are shown to viewers (select-field choices). */
const TEXT_ARRAY_KEYS = new Set(['options']);

export type StringMap = Record<string, string>;

function walk(node: unknown, path: string, key: string | null, out: StringMap): void {
  if (typeof node === 'string') {
    if (key !== null && TEXT_KEYS.has(key) && node.trim()) out[path] = node;
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((v, i) => {
      const p = `${path}.${i}`;
      if (typeof v === 'string') {
        if (key !== null && TEXT_ARRAY_KEYS.has(key) && v.trim()) out[p] = v;
      } else walk(v, p, null, out);
    });
    return;
  }
  if (node && typeof node === 'object') {
    // A server-side API request is configuration (and may hold keys), never viewer text.
    if ((node as { type?: unknown }).type === 'api') return;
    for (const [k, v] of Object.entries(node)) walk(v, path ? `${path}.${k}` : k, k, out);
  }
}

/** Translatable strings of one interaction's config, keyed by path (e.g. `options.1.label`). */
export function collectConfigStrings(config: unknown): StringMap {
  const out: StringMap = {};
  walk(config, '', null, out);
  return out;
}

/** Translatable strings in video settings (end screen, chapters, Genie greeting). */
export function collectSettingsStrings(settings: {
  endScreen?: unknown;
  chapters?: unknown;
  genie?: unknown;
}): StringMap {
  const out: StringMap = {};
  walk({ endScreen: settings.endScreen, genie: settings.genie }, '', null, out);
  if (Array.isArray(settings.chapters)) {
    settings.chapters.forEach((c: unknown, i) => {
      const t = (c as { title?: unknown })?.title;
      if (typeof t === 'string' && t.trim()) out[`chapters.${i}.title`] = t;
    });
  }
  return out;
}

const SAFE_SEGMENT = /^[A-Za-z0-9_]+$/;

/**
 * Return a copy of `target` with the given paths replaced. A path is applied only when it
 * already points at a string, so a translation can never add keys or change types.
 */
export function applyStrings<T>(target: T, strings: StringMap | undefined): T {
  if (!strings) return target;
  const copy = structuredClone(target) as unknown;
  for (const [path, value] of Object.entries(strings)) {
    if (typeof value !== 'string') continue;
    const parts = path.split('.');
    if (!parts.every((p) => SAFE_SEGMENT.test(p) && p !== '__proto__' && p !== 'constructor'))
      continue;
    let node: unknown = copy;
    for (const p of parts.slice(0, -1)) {
      node = node && typeof node === 'object' ? (node as Record<string, unknown>)[p] : undefined;
    }
    const last = parts[parts.length - 1]!;
    if (
      node &&
      typeof node === 'object' &&
      typeof (node as Record<string, unknown>)[last] === 'string'
    ) {
      (node as Record<string, unknown>)[last] = value;
    }
  }
  return copy as T;
}
