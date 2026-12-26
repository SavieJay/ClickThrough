import type { ManifestViewer, PlayerManifest } from '@clickthrough/shared/manifest';

export class PlayerApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface AnswerResult {
  isCorrect: boolean | null;
  score: number;
  feedback: string | null;
  correctAnswer: Record<string, unknown> | null;
  attemptsLeft: number;
  session: {
    score: number;
    maxScore: number;
    percent: number | null;
    passed: boolean | null;
  } | null;
  viewer: ManifestViewer | null;
}

export interface SessionInfo {
  sessionId: string;
  sessionToken: string;
  attempt: number;
  viewer: ManifestViewer | null;
}

/** Thin client for the public playback API. */
export class PlayerClient {
  constructor(readonly base: string) {}

  private async req<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${this.base}${path}`, { credentials: 'omit', ...init });
    const body = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      const err = (body as { error?: { code: string; message: string } } | null)?.error;
      throw new PlayerApiError(res.status, err?.code ?? 'error', err?.message ?? res.statusText);
    }
    return body as T;
  }

  private post<T>(path: string, body: unknown) {
    return this.req<T>(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  manifest(publicId: string, q: { vt?: string | null; at?: string | null; lang?: string | null }) {
    const p = new URLSearchParams();
    if (q.vt) p.set('vt', q.vt);
    if (q.at) p.set('at', q.at);
    if (q.lang) p.set('lang', q.lang);
    const qs = p.toString();
    return this.req<PlayerManifest>(
      `/v1/public/videos/${encodeURIComponent(publicId)}${qs ? `?${qs}` : ''}`,
    );
  }

  unlock(publicId: string, password: string) {
    return this.post<{ accessToken: string }>(
      `/v1/public/videos/${encodeURIComponent(publicId)}/unlock`,
      { password },
    );
  }

  start(body: {
    publicId: string;
    accessToken?: string | null;
    viewerToken?: string | null;
    params: Record<string, string>;
    locale: string;
    referrer?: string;
    embedded: boolean;
  }) {
    const clean = Object.fromEntries(
      Object.entries(body).filter(([, v]) => v !== null && v !== undefined && v !== ''),
    );
    return this.post<SessionInfo>('/v1/public/sessions', clean);
  }

  answer(s: SessionInfo, interactionId: string, answer: unknown, timecode: number) {
    return this.post<AnswerResult>(`/v1/public/sessions/${s.sessionId}/responses`, {
      sessionToken: s.sessionToken,
      interactionId,
      answer,
      timecode,
    });
  }

  async upload(s: SessionInfo, interactionId: string, blob: Blob): Promise<string> {
    const type = (blob.type || 'application/octet-stream').split(';')[0]!;
    const q = new URLSearchParams({ token: s.sessionToken, interactionId });
    const r = await this.req<{ fileKey: string }>(
      `/v1/public/sessions/${s.sessionId}/recordings?${q}`,
      {
        method: 'POST',
        headers: { 'content-type': type },
        body: blob,
      },
    );
    return r.fileKey;
  }

  ask(s: SessionInfo, question: string) {
    return this.post<{
      found: boolean;
      answer: string;
      citations: { start: number; end: number }[];
    }>(`/v1/public/sessions/${s.sessionId}/ask`, { sessionToken: s.sessionToken, question });
  }

  /** `via`: the id of a "give a certificate" button, which skips the end-of-video checks. */
  certificateUrl(s: SessionInfo, via?: string) {
    const q = new URLSearchParams({ token: s.sessionToken });
    if (via) q.set('via', via);
    return `${this.base}/v1/public/sessions/${s.sessionId}/certificate?${q}`;
  }

  /** Run a button's stored API request on the server; resolves to the variables it sets. */
  request(s: SessionInfo, interactionId: string, variables: Record<string, string | number>) {
    return this.post<{ values: Record<string, string> }>(
      `/v1/public/sessions/${s.sessionId}/interactions/${encodeURIComponent(interactionId)}/request`,
      { sessionToken: s.sessionToken, variables },
    );
  }

  get eventsUrl() {
    return `${this.base}/v1/events`;
  }
}
