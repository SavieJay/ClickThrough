import { lookupPath, type ClickAction } from '@clickthrough/shared';
import { HttpError } from '../lib/errors';
import { safeRequest } from '../lib/safe-fetch';

type ApiAction = Extract<ClickAction, { type: 'api' }>;
export type VariableValues = Record<string, string | number | boolean>;

const PLACEHOLDER = /\{\{\s*var\.([a-z][a-z0-9_]{0,39})\s*\}\}/g;
const MAX_RESPONSE_BYTES = 64 * 1024;
const TIMEOUT_MS = 5_000;

/** Replace {{var.name}} placeholders; each value goes through `encode`. */
export function fillTemplate(
  template: string,
  vars: VariableValues,
  encode: (v: string) => string,
): string {
  return template.replace(PLACEHOLDER, (_m, name: string) =>
    encode(Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : ''),
  );
}

/**
 * The URL to call: placeholders are percent-encoded, and the result must keep the template's
 * origin, so a viewer's variable values can change the path or query but never the host.
 */
export function requestUrl(action: Pick<ApiAction, 'url'>, vars: VariableValues): string {
  const template = new URL(action.url);
  const filled = new URL(fillTemplate(action.url, vars, encodeURIComponent));
  if (filled.origin !== template.origin)
    throw new HttpError(400, 'bad_request_url', 'The request URL changed host');
  return filled.toString();
}

/** POST body: placeholders become JSON string contents, so values can't break out of strings. */
export function requestBody(action: Pick<ApiAction, 'body'>, vars: VariableValues): string {
  const body = fillTemplate(action.body ?? '', vars, (v) => JSON.stringify(v).slice(1, -1));
  if (body.trim()) {
    try {
      JSON.parse(body);
    } catch {
      throw new HttpError(400, 'bad_request_body', 'The request body is not valid JSON');
    }
  }
  return body;
}

/** Keep only scalars (stringify anything else), capped in size. */
function scalar(v: unknown): string | number | boolean {
  if (typeof v === 'string') return v.slice(0, 500);
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (v === undefined || v === null) return '';
  return JSON.stringify(v).slice(0, 500);
}

/**
 * Run a button's "Send an API request" action on behalf of a viewer. The URL, method and body
 * come from the stored interaction, never from the browser; the viewer only supplies current
 * variable values. The call goes through the SSRF guard (public addresses only, no redirects to
 * private ones), times out after 5 s and reads at most 64 KB. Only the mapped fields are returned.
 */
export async function runApiRequest(
  action: ApiAction,
  vars: VariableValues,
): Promise<{ status: number; values: VariableValues }> {
  const url = requestUrl(action, vars);
  const body = action.method === 'POST' ? requestBody(action, vars) : undefined;
  const res = await safeRequest(url, {
    method: action.method,
    headers: {
      accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body || undefined,
    timeoutMs: TIMEOUT_MS,
    maxRedirects: 2,
  }).catch((err: unknown) => {
    if (err instanceof HttpError) throw err;
    throw new HttpError(502, 'request_failed', 'The service did not respond');
  });
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of res.body) {
      size += (chunk as Buffer).length;
      if (size > MAX_RESPONSE_BYTES) {
        res.body.destroy();
        throw new HttpError(502, 'response_too_large', 'The service replied with too much data');
      }
      chunks.push(chunk as Buffer);
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(502, 'request_failed', 'The service did not respond');
  }
  if (res.statusCode < 200 || res.statusCode >= 300)
    throw new HttpError(502, 'request_failed', `The service replied ${res.statusCode}`);
  let json: unknown = null;
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim()) {
    try {
      json = JSON.parse(text);
    } catch {
      throw new HttpError(502, 'not_json', 'The service did not reply with JSON');
    }
  }
  const values: VariableValues = {};
  for (const m of action.save) values[m.variable] = scalar(lookupPath(json, m.path));
  return { status: res.statusCode, values };
}
