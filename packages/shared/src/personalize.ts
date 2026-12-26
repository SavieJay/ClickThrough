import { lookupPath } from './rules-engine';

/**
 * Merge tags: `{{viewer.first_name}}`, `{{account.company | your team}}`, `{{param.utm_source}}`.
 * The text after `|` is the fallback when the value is missing. Output is plain
 * text; renderers must insert it as text (or call escapeHtml) — never as HTML.
 */
export interface MergeContext {
  viewer?: Record<string, unknown>;
  account?: Record<string, unknown>;
  param?: Record<string, unknown>;
  video?: Record<string, unknown>;
  /** Session variables. */
  var?: Record<string, unknown>;
}

const TAG = /\{\{\s*([a-z]+)\.([A-Za-z0-9_.]{1,100})\s*(?:\|\s*([^}]{0,200}?))?\s*\}\}/g;
const ROOTS = new Set(['viewer', 'account', 'param', 'video', 'var']);

export function renderMergeTags(template: string, ctx: MergeContext): string {
  return template.replace(TAG, (whole, root: string, path: string, fallback?: string) => {
    if (!ROOTS.has(root)) return whole;
    const value = lookupPath(ctx[root as keyof MergeContext] ?? {}, path);
    if (value === undefined || value === null || value === '' || typeof value === 'object') {
      return fallback?.trim() ?? '';
    }
    return String(value);
  });
}

export function hasMergeTags(text: string): boolean {
  TAG.lastIndex = 0;
  return TAG.test(text);
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Build the merge context for a playback. Precedence for viewer fields:
 * identified viewer record < CRM attributes < URL parameters (ct_ prefixed or bare).
 */
export function buildMergeContext(input: {
  viewer?: {
    email?: string | null;
    name?: string | null;
    attributes?: Record<string, unknown>;
  } | null;
  params?: Record<string, string>;
  account?: Record<string, unknown>;
}): MergeContext {
  const params = input.params ?? {};
  const viewer: Record<string, unknown> = { ...(input.viewer?.attributes ?? {}) };
  if (input.viewer?.email) viewer.email = input.viewer.email;
  if (input.viewer?.name) viewer.name = input.viewer.name;
  for (const [k, v] of Object.entries(params)) {
    const key = k.startsWith('ct_') ? k.slice(3) : k;
    if (['email', 'name', 'first_name', 'last_name', 'company'].includes(key)) viewer[key] = v;
  }
  if (typeof viewer.name === 'string' && !viewer.first_name) {
    viewer.first_name = viewer.name.trim().split(/\s+/)[0];
  }
  if (typeof viewer.name === 'string' && !viewer.last_name) {
    const parts = viewer.name.trim().split(/\s+/);
    if (parts.length > 1) viewer.last_name = parts.slice(1).join(' ');
  }
  const account: Record<string, unknown> = { ...(input.account ?? {}) };
  if (!account.company && viewer.company) account.company = viewer.company;
  return { viewer, account, param: params };
}

/** Parse CSV text (RFC 4180: quoted fields, escaped quotes, CRLF). */
export function parseCsv(text: string, maxRows = 10_000): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
      if (rows.length > maxRows) throw new Error(`CSV has more than ${maxRows} rows`);
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f !== '')) rows.push(row);
  return rows;
}

/** Quote a CSV cell; also neutralises spreadsheet formula injection. */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: unknown[][]): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
