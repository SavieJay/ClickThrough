const BUILD_TIME_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';
let browserApiUrl: string | null = null;

/**
 * The API's public URL. The server reads API_PUBLIC_URL at runtime, so one built image serves
 * any domain, and the root layout hands it to the browser in <meta name="ct-api-url">.
 * NEXT_PUBLIC_API_URL (inlined at build time) is the fallback for local development.
 */
export function apiUrl(): string {
  if (typeof window === 'undefined') return process.env.API_PUBLIC_URL || BUILD_TIME_API_URL;
  browserApiUrl ??=
    document.querySelector<HTMLMetaElement>('meta[name="ct-api-url"]')?.content ||
    BUILD_TIME_API_URL;
  return browserApiUrl;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

let csrfToken = '';
let workspaceId = '';

export function setCsrfToken(token: string) {
  csrfToken = token;
}
export function setWorkspaceId(id: string) {
  workspaceId = id;
  if (typeof window !== 'undefined') window.localStorage.setItem('ct_workspace', id);
}
export function storedWorkspaceId(): string | null {
  return typeof window === 'undefined' ? null : window.localStorage.getItem('ct_workspace');
}

export async function api<T = unknown>(
  path: string,
  init: Omit<RequestInit, 'body'> & { body?: unknown } = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !(init.body instanceof FormData))
    headers.set('content-type', 'application/json');
  if (csrfToken) headers.set('x-csrf-token', csrfToken);
  if (workspaceId) headers.set('x-workspace-id', workspaceId);
  const res = await fetch(`${apiUrl()}${path}`, {
    ...init,
    headers,
    credentials: 'include',
    body:
      init.body === undefined
        ? undefined
        : init.body instanceof FormData
          ? init.body
          : JSON.stringify(init.body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (data as { error?: { code: string; message: string; details?: unknown } }).error;
    throw new ApiError(
      res.status,
      err?.code ?? 'error',
      err?.message ?? res.statusText,
      err?.details,
    );
  }
  return data as T;
}

/** Like api() but returns the raw response text (e.g. CSV downloads). */
export async function apiText(path: string, body: unknown): Promise<string> {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (csrfToken) headers.set('x-csrf-token', csrfToken);
  if (workspaceId) headers.set('x-workspace-id', workspaceId);
  const res = await fetch(`${apiUrl()}${path}`, {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    let err: { code?: string; message?: string; details?: unknown } = {};
    try {
      err = (JSON.parse(text) as { error?: typeof err }).error ?? {};
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, err.code ?? 'error', err.message ?? res.statusText, err.details);
  }
  return text;
}

/** GET a file with the session's headers and hand it to the browser as a download. */
export async function apiDownload(path: string, fallbackName: string): Promise<void> {
  const headers = new Headers();
  if (workspaceId) headers.set('x-workspace-id', workspaceId);
  const res = await fetch(`${apiUrl()}${path}`, { headers, credentials: 'include' });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as {
      error?: { code: string; message: string };
    };
    throw new ApiError(
      res.status,
      data.error?.code ?? 'error',
      data.error?.message ?? res.statusText,
    );
  }
  const name =
    /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
