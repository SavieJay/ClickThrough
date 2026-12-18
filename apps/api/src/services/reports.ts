import { Prisma } from '@prisma/client';
import { isQuestion, toCsv, type Interaction } from '@clickthrough/shared';
import { prisma } from '../lib/db';
import type { TenantDb } from '../lib/tenant';
import { notFound } from '../lib/errors';
import { loadEditorDoc, toInteraction } from './editor';

/**
 * Reporting queries. Every raw SQL statement filters by workspaceId (a bound parameter), the
 * same guarantee the tenant-scoped Prisma client gives the rest of the API.
 */

export interface Range {
  from: Date;
  to: Date;
}

export function parseRange(q: { from?: string; to?: string }): Range {
  const to = q.to && !Number.isNaN(Date.parse(q.to)) ? new Date(q.to) : new Date();
  const from =
    q.from && !Number.isNaN(Date.parse(q.from))
      ? new Date(q.from)
      : new Date(to.getTime() - 30 * 86_400_000);
  // Inclusive of the whole "to" day when a bare date was given.
  if (q.to && /^\d{4}-\d{2}-\d{2}$/.test(q.to)) to.setUTCHours(23, 59, 59, 999);
  if (to.getTime() - from.getTime() > 366 * 86_400_000)
    from.setTime(to.getTime() - 366 * 86_400_000);
  return { from, to };
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

interface Totals {
  views: number;
  viewers: number;
  completions: number;
  avgWatch: number | null;
  avgScore: number | null;
  graded: number;
  passed: number;
}

async function totals(workspaceId: string, videoId: string | null, r: Range): Promise<Totals> {
  const video = videoId ? Prisma.sql`AND s."videoId" = ${videoId}` : Prisma.empty;
  const [t] = await prisma().$queryRaw<Totals[]>`
    SELECT
      COUNT(*)::int AS views,
      COUNT(DISTINCT COALESCE(s."viewerId", s.id))::int AS viewers,
      COUNT(*) FILTER (WHERE s.completed)::int AS completions,
      AVG(s."watchedSeconds")::float AS "avgWatch",
      AVG(s.score / NULLIF(s."maxScore", 0) * 100) FILTER (WHERE s."maxScore" > 0)::float AS "avgScore",
      COUNT(*) FILTER (WHERE s.passed IS NOT NULL)::int AS graded,
      COUNT(*) FILTER (WHERE s.passed)::int AS passed
    FROM "ViewSession" s
    JOIN "Video" v ON v.id = s."videoId" AND v."deletedAt" IS NULL
    WHERE s."workspaceId" = ${workspaceId} ${video}
      AND s."startedAt" BETWEEN ${r.from} AND ${r.to}`;
  return t!;
}

async function daily(workspaceId: string, videoId: string | null, r: Range) {
  const video = videoId ? Prisma.sql`AND "videoId" = ${videoId}` : Prisma.empty;
  const rows = await prisma().$queryRaw<{ day: Date; views: number; completions: number }[]>`
    SELECT date_trunc('day', "startedAt" AT TIME ZONE 'UTC') AS day,
           COUNT(*)::int AS views,
           COUNT(*) FILTER (WHERE completed)::int AS completions
    FROM "ViewSession"
    WHERE "workspaceId" = ${workspaceId} ${video} AND "startedAt" BETWEEN ${r.from} AND ${r.to}
    GROUP BY 1 ORDER BY 1`;
  const byDay = new Map(rows.map((x) => [x.day.toISOString().slice(0, 10), x]));
  const out: { date: string; views: number; completions: number }[] = [];
  const d = new Date(Date.UTC(r.from.getUTCFullYear(), r.from.getUTCMonth(), r.from.getUTCDate()));
  for (; d <= r.to; d.setUTCDate(d.getUTCDate() + 1)) {
    const key = d.toISOString().slice(0, 10);
    const x = byDay.get(key);
    out.push({ date: key, views: x?.views ?? 0, completions: x?.completions ?? 0 });
  }
  return out;
}

function summarize(t: Totals) {
  return {
    views: t.views,
    uniqueViewers: t.viewers,
    completions: t.completions,
    completionRate: pct(t.completions, t.views),
    avgWatchSeconds: t.avgWatch === null ? null : Math.round(t.avgWatch),
    avgScore: t.avgScore === null ? null : Math.round(t.avgScore * 10) / 10,
    passRate: pct(t.passed, t.graded),
  };
}

export async function workspaceDashboard(workspaceId: string, r: Range) {
  const [t, series, top] = await Promise.all([
    totals(workspaceId, null, r),
    daily(workspaceId, null, r),
    prisma().$queryRaw<
      { id: string; title: string; views: number; completions: number; avgScore: number | null }[]
    >`
      SELECT v.id, v.title, COUNT(s.id)::int AS views,
             COUNT(s.id) FILTER (WHERE s.completed)::int AS completions,
             AVG(s.score / NULLIF(s."maxScore", 0) * 100) FILTER (WHERE s."maxScore" > 0)::float AS "avgScore"
      FROM "ViewSession" s JOIN "Video" v ON v.id = s."videoId" AND v."deletedAt" IS NULL
      WHERE s."workspaceId" = ${workspaceId} AND s."startedAt" BETWEEN ${r.from} AND ${r.to}
      GROUP BY v.id, v.title ORDER BY views DESC LIMIT 10`,
  ]);
  return {
    range: r,
    totals: summarize(t),
    series,
    topVideos: top.map((v) => ({
      ...v,
      completionRate: pct(v.completions, v.views),
      avgScore: v.avgScore === null ? null : Math.round(v.avgScore * 10) / 10,
    })),
  };
}

/** Share of views that reached each 5% of the video. */
async function dropoff(workspaceId: string, videoId: string, r: Range) {
  const rows = await prisma().$queryRaw<{ bucket: number; n: number }[]>`
    SELECT LEAST(FLOOR("maxProgressPct" / 5)::int * 5, 100) AS bucket, COUNT(*)::int AS n
    FROM "ViewSession"
    WHERE "workspaceId" = ${workspaceId} AND "videoId" = ${videoId}
      AND "startedAt" BETWEEN ${r.from} AND ${r.to}
    GROUP BY 1`;
  const total = rows.reduce((n, x) => n + x.n, 0);
  const out: { pct: number; viewers: number; share: number | null }[] = [];
  for (let b = 0; b <= 100; b += 5) {
    const reached = rows.filter((x) => x.bucket >= b).reduce((n, x) => n + x.n, 0);
    out.push({ pct: b, viewers: reached, share: pct(reached, total) });
  }
  return out;
}

interface ResponseRow {
  interactionId: string;
  sessionId: string;
  answer: Prisma.JsonValue;
  isCorrect: boolean | null;
  attemptNo: number;
}

/** Latest attempt per (session, interaction). */
async function latestResponses(workspaceId: string, videoId: string, r: Range) {
  return prisma().$queryRaw<ResponseRow[]>`
    SELECT DISTINCT ON (resp."sessionId", resp."interactionId")
      resp."interactionId", resp."sessionId", resp.answer, resp."isCorrect", resp."attemptNo"
    FROM "Response" resp JOIN "ViewSession" s ON s.id = resp."sessionId"
    WHERE resp."workspaceId" = ${workspaceId} AND s."videoId" = ${videoId}
      AND s."startedAt" BETWEEN ${r.from} AND ${r.to}
    ORDER BY resp."sessionId", resp."interactionId", resp."attemptNo" DESC`;
}

async function eventCounts(workspaceId: string, videoId: string, r: Range) {
  return prisma().$queryRaw<{ interactionId: string; type: string; n: number }[]>`
    SELECT e.payload->>'interactionId' AS "interactionId", e.type, COUNT(DISTINCT e."sessionId")::int AS n
    FROM "Event" e JOIN "ViewSession" s ON s.id = e."sessionId"
    WHERE e."workspaceId" = ${workspaceId} AND s."videoId" = ${videoId}
      AND s."startedAt" BETWEEN ${r.from} AND ${r.to}
      AND e.type IN ('interaction.shown', 'click') AND e.payload ? 'interactionId'
    GROUP BY 1, 2`;
}

export function interactionLabel(it: Interaction): string {
  const c = it.config as Record<string, unknown>;
  return String(c.prompt ?? c.label ?? c.heading ?? c.text ?? it.title ?? it.type).slice(0, 200);
}

/** Human-readable answer for reports and CSV. */
export function answerText(it: Interaction | undefined, answer: Prisma.JsonValue): string {
  const a = (answer ?? {}) as Record<string, unknown>;
  if (!it) return JSON.stringify(a);
  const c = it.config as Record<string, unknown>;
  switch (it.type) {
    case 'question.multiple_choice': {
      const opts = (c.options as { id: string; label: string }[]) ?? [];
      return ((a.optionIds as string[]) ?? [])
        .map((id) => opts.find((o) => o.id === id)?.label ?? id)
        .join('; ');
    }
    case 'question.true_false':
      return a.value ? String(c.trueLabel ?? 'True') : String(c.falseLabel ?? 'False');
    case 'question.free_text':
      return String(a.text ?? '');
    case 'question.rating':
      return String(a.value ?? '');
    case 'question.audio':
    case 'question.video':
    case 'question.drawing':
      return a.fileKey ? '[recording]' : '';
    case 'form': {
      if (a.skipped) return '[skipped]';
      const fields = (c.fields as { id: string; label: string }[]) ?? [];
      return Object.entries((a.fields as Record<string, unknown>) ?? {})
        .map(([k, v]) => `${fields.find((f) => f.id === k)?.label ?? k}: ${String(v)}`)
        .join('; ');
    }
    case 'gate':
      return String(a.email ?? (a.paymentSessionId ? '[payment]' : ''));
    case 'calendar':
      return String(a.startTime ?? a.eventUri ?? '[booked]');
    default:
      return JSON.stringify(a);
  }
}

export async function videoReport(db: TenantDb, workspaceId: string, videoId: string, r: Range) {
  const doc = await loadEditorDoc(db, videoId); // 404s for other tenants
  const video = await db.video.findUniqueOrThrow({ where: { id: videoId } });
  const [t, series, curve, responses, events, paths] = await Promise.all([
    totals(workspaceId, videoId, r),
    daily(workspaceId, videoId, r),
    dropoff(workspaceId, videoId, r),
    latestResponses(workspaceId, videoId, r),
    eventCounts(workspaceId, videoId, r),
    prisma().$queryRaw<{ path: string[]; n: number }[]>`
      SELECT path, COUNT(*)::int AS n FROM "ViewSession"
      WHERE "workspaceId" = ${workspaceId} AND "videoId" = ${videoId}
        AND "startedAt" BETWEEN ${r.from} AND ${r.to} AND cardinality(path) > 0
      GROUP BY path ORDER BY n DESC LIMIT 10`,
  ]);
  const evt = (id: string, type: string) =>
    events.find((e) => e.interactionId === id && e.type === type)?.n ?? 0;
  const interactions = doc.interactions.map((it) => {
    const rs = responses.filter((x) => x.interactionId === it.id);
    const graded = rs.filter((x) => x.isCorrect !== null);
    const base = {
      id: it.id,
      type: it.type,
      label: interactionLabel(it),
      startTime: it.startTime,
      shown: evt(it.id, 'interaction.shown'),
      clicks: evt(it.id, 'click'),
      responses: rs.length,
      correctRate: graded.length
        ? pct(graded.filter((x) => x.isCorrect).length, graded.length)
        : null,
    };
    if (it.type === 'question.multiple_choice') {
      const opts = (it.config as { options: { id: string; label: string; correct?: boolean }[] })
        .options;
      return {
        ...base,
        options: opts.map((o) => {
          const n = rs.filter((x) =>
            ((x.answer as { optionIds?: string[] })?.optionIds ?? []).includes(o.id),
          ).length;
          return {
            id: o.id,
            label: o.label,
            correct: !!o.correct,
            count: n,
            share: pct(n, rs.length),
          };
        }),
      };
    }
    if (it.type === 'question.true_false') {
      const n = rs.filter((x) => (x.answer as { value?: boolean })?.value === true).length;
      return {
        ...base,
        options: [
          {
            id: 'true',
            label: 'True',
            correct: (it.config as { correct: boolean | null }).correct === true,
            count: n,
            share: pct(n, rs.length),
          },
          {
            id: 'false',
            label: 'False',
            correct: (it.config as { correct: boolean | null }).correct === false,
            count: rs.length - n,
            share: pct(rs.length - n, rs.length),
          },
        ],
      };
    }
    if (it.type === 'question.rating') {
      const vals = rs
        .map((x) => Number((x.answer as { value?: number })?.value))
        .filter(Number.isFinite);
      return {
        ...base,
        average: vals.length
          ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10
          : null,
      };
    }
    return base;
  });
  const sceneName = new Map(doc.scenes.map((s) => [s.id, s.name]));
  return {
    video: {
      id: video.id,
      title: video.title,
      durationSec: video.durationSec,
      publicId: video.publicId,
    },
    range: r,
    totals: summarize(t),
    series,
    dropoff: curve,
    interactions,
    paths: paths.map((p) => ({
      scenes: p.path.map((id) => sceneName.get(id) ?? 'Deleted scene'),
      count: p.n,
    })),
  };
}

// ───────────────────────────── Sessions & viewers ─────────────────────────────

export interface SessionFilter {
  videoId?: string;
  viewerId?: string;
  completed?: boolean;
  q?: string;
  range?: Range;
  cursor?: string;
  limit?: number;
}

const sessionSummary = (
  s: Prisma.ViewSessionGetPayload<{
    include: { viewer: true; video: { select: { id: true; title: true } } };
  }>,
) => ({
  id: s.id,
  startedAt: s.startedAt,
  lastActiveAt: s.lastActiveAt,
  video: s.video,
  viewer:
    s.viewer && !s.viewer.anonymized
      ? { id: s.viewer.id, name: s.viewer.name, email: s.viewer.email }
      : null,
  watchedSeconds: Math.round(s.watchedSeconds),
  progressPct: Math.round(s.maxProgressPct),
  completed: s.completed,
  scorePct: s.maxScore ? Math.round(((s.score ?? 0) / s.maxScore) * 1000) / 10 : null,
  passed: s.passed,
  device: s.device,
  locale: s.locale,
});

export async function listSessions(db: TenantDb, f: SessionFilter) {
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const where: Prisma.ViewSessionWhereInput = {
    ...(f.videoId ? { videoId: f.videoId } : {}),
    ...(f.viewerId ? { viewerId: f.viewerId } : {}),
    ...(f.completed !== undefined ? { completed: f.completed } : {}),
    ...(f.range ? { startedAt: { gte: f.range.from, lte: f.range.to } } : {}),
    ...(f.q
      ? {
          viewer: {
            OR: [
              { email: { contains: f.q, mode: 'insensitive' } },
              { name: { contains: f.q, mode: 'insensitive' } },
            ],
          },
        }
      : {}),
    video: { deletedAt: null },
  };
  const rows = await db.viewSession.findMany({
    where,
    include: { viewer: true, video: { select: { id: true, title: true } } },
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(f.cursor ? { cursor: { id: f.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, limit);
  return {
    sessions: page.map(sessionSummary),
    nextCursor: rows.length > limit ? page.at(-1)!.id : null,
  };
}

export async function sessionReport(db: TenantDb, sessionId: string) {
  const s = await db.viewSession.findFirst({
    where: { id: sessionId },
    include: { viewer: true, video: { select: { id: true, title: true } } },
  });
  if (!s) throw notFound('Session');
  const [doc, responses, events] = await Promise.all([
    loadEditorDoc(db, s.videoId).catch(() => null),
    db.response.findMany({ where: { sessionId }, orderBy: [{ createdAt: 'asc' }] }),
    db.event.findMany({
      where: { sessionId },
      orderBy: [{ ts: 'asc' }, { receivedAt: 'asc' }],
      take: 2000,
    }),
  ]);
  const byId = new Map((doc?.interactions ?? []).map((i) => [i.id, i]));
  const sceneName = new Map((doc?.scenes ?? []).map((x) => [x.id, x.name]));
  return {
    session: {
      ...sessionSummary(s),
      utm: s.utm,
      referrer: s.referrer,
      score: s.score,
      maxScore: s.maxScore,
    },
    viewerAttributes: s.viewer && !s.viewer.anonymized ? s.viewer.attributes : null,
    path: s.path.map((id) => sceneName.get(id) ?? 'Deleted scene'),
    responses: responses.map((r) => {
      const it = byId.get(r.interactionId);
      return {
        id: r.id,
        interactionId: r.interactionId,
        type: it?.type ?? null,
        label: it ? interactionLabel(it) : 'Deleted element',
        answer: answerText(it, r.answer),
        isCorrect: r.isCorrect,
        score: r.score,
        attemptNo: r.attemptNo,
        timecode: r.timecode,
        at: r.createdAt,
      };
    }),
    events: events.map((e) => ({
      id: e.id,
      type: e.type,
      at: e.ts,
      t: e.timecode,
      detail: eventDetail(e.type, e.payload as Record<string, unknown>, byId, sceneName),
    })),
    eventsTruncated: events.length === 2000,
  };
}

function eventDetail(
  type: string,
  p: Record<string, unknown>,
  byId: Map<string, Interaction>,
  scenes: Map<string, string>,
): string | null {
  const it = typeof p.interactionId === 'string' ? byId.get(p.interactionId) : undefined;
  switch (type) {
    case 'interaction.shown':
    case 'click':
      return it ? interactionLabel(it) : typeof p.cta === 'string' ? `End screen ${p.cta}` : null;
    case 'answer':
      return it
        ? `${interactionLabel(it)}${p.isCorrect === true ? ' (correct)' : p.isCorrect === false ? ' (incorrect)' : ''}`
        : null;
    case 'branch':
      return typeof p.sceneId === 'string'
        ? `→ ${scenes.get(p.sceneId) ?? 'scene'}`
        : typeof p.redirect === 'string'
          ? `→ ${p.redirect}`
          : null;
    case 'seek':
      return typeof p.to === 'number' ? `to ${Math.round(p.to)}s` : null;
    case 'complete':
      return typeof p.score === 'number' ? `score ${Math.round(p.score)}%` : null;
    case 'locale':
      return typeof p.locale === 'string' ? p.locale : null;
    default:
      return null;
  }
}

export async function listViewers(
  db: TenantDb,
  q: { q?: string; cursor?: string; limit?: number },
) {
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
  const rows = await db.viewer.findMany({
    where: {
      anonymized: false,
      ...(q.q
        ? {
            OR: [
              { email: { contains: q.q, mode: 'insensitive' } },
              { name: { contains: q.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    include: { _count: { select: { sessions: true } } },
  });
  const page = rows.slice(0, limit);
  return {
    viewers: page.map((v) => ({
      id: v.id,
      name: v.name,
      email: v.email,
      sessions: v._count.sessions,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
    })),
    nextCursor: rows.length > limit ? page.at(-1)!.id : null,
  };
}

export async function viewerReport(db: TenantDb, viewerId: string) {
  const v = await db.viewer.findFirst({ where: { id: viewerId } });
  if (!v) throw notFound('Viewer');
  const sessions = await listSessions(db, { viewerId, limit: 200 });
  const completed = sessions.sessions.filter((s) => s.completed).length;
  const scores = sessions.sessions.map((s) => s.scorePct).filter((x): x is number => x !== null);
  return {
    viewer: {
      id: v.id,
      name: v.anonymized ? null : v.name,
      email: v.anonymized ? null : v.email,
      externalId: v.anonymized ? null : v.externalId,
      attributes: v.anonymized ? {} : v.attributes,
      anonymized: v.anonymized,
      createdAt: v.createdAt,
    },
    stats: {
      sessions: sessions.sessions.length,
      completed,
      avgScore: scores.length
        ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10
        : null,
      watchedSeconds: sessions.sessions.reduce((n, s) => n + s.watchedSeconds, 0),
    },
    sessions: sessions.sessions,
  };
}

// ───────────────────────────── CSV ─────────────────────────────

export type CsvKind = 'responses' | 'sessions' | 'viewers';

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : '');

/**
 * Build a CSV. `responses` has one row per session and one column per question/form/gate
 * (latest attempt), plus correctness columns for graded questions.
 */
export async function buildCsv(
  db: TenantDb,
  workspaceId: string,
  kind: CsvKind,
  opts: { videoId?: string | null; range?: Range },
): Promise<{ csv: string; rows: number }> {
  if (kind === 'viewers') {
    const viewers = await db.viewer.findMany({
      where: {
        anonymized: false,
        ...(opts.range ? { updatedAt: { gte: opts.range.from, lte: opts.range.to } } : {}),
      },
      orderBy: { createdAt: 'asc' },
      include: { _count: { select: { sessions: true } } },
    });
    const keys = [
      ...new Set(viewers.flatMap((v) => Object.keys((v.attributes as object) ?? {}))),
    ].sort();
    const rows: unknown[][] = [
      ['viewer_id', 'email', 'name', 'external_id', 'sessions', 'created_at', ...keys],
    ];
    for (const v of viewers) {
      const attrs = (v.attributes ?? {}) as Record<string, unknown>;
      rows.push([
        v.id,
        v.email,
        v.name,
        v.externalId,
        v._count.sessions,
        iso(v.createdAt),
        ...keys.map((k) => attrs[k] ?? ''),
      ]);
    }
    return { csv: toCsv(rows), rows: viewers.length };
  }

  const sessions = await db.viewSession.findMany({
    where: {
      ...(opts.videoId ? { videoId: opts.videoId } : {}),
      ...(opts.range ? { startedAt: { gte: opts.range.from, lte: opts.range.to } } : {}),
      video: { deletedAt: null },
    },
    include: { viewer: true, video: { select: { id: true, title: true } } },
    orderBy: { startedAt: 'asc' },
    take: 100_000,
  });
  const head = [
    'session_id',
    'video_id',
    'video_title',
    'started_at',
    'viewer_id',
    'email',
    'name',
    'watched_seconds',
    'progress_pct',
    'completed',
    'completed_at',
    'score',
    'max_score',
    'score_pct',
    'passed',
    'path_length',
    'device',
    'browser',
    'locale',
    'referrer',
    'utm_source',
    'utm_medium',
    'utm_campaign',
  ];
  const base = (s: (typeof sessions)[number]) => {
    const anon = !s.viewer || s.viewer.anonymized;
    const dev = (s.device ?? {}) as Record<string, unknown>;
    const utm = (s.utm ?? {}) as Record<string, unknown>;
    return [
      s.id,
      s.videoId,
      s.video.title,
      iso(s.startedAt),
      anon ? '' : s.viewer!.id,
      anon ? '' : s.viewer!.email,
      anon ? '' : s.viewer!.name,
      Math.round(s.watchedSeconds),
      Math.round(s.maxProgressPct),
      s.completed,
      iso(s.completedAt),
      s.score ?? '',
      s.maxScore ?? '',
      s.maxScore ? Math.round(((s.score ?? 0) / s.maxScore) * 1000) / 10 : '',
      s.passed ?? '',
      s.path.length,
      dev.type ?? '',
      dev.browser ?? '',
      s.locale ?? '',
      s.referrer ?? '',
      utm.utm_source ?? '',
      utm.utm_medium ?? '',
      utm.utm_campaign ?? '',
    ];
  };
  if (kind === 'sessions') {
    return { csv: toCsv([head, ...sessions.map(base)]), rows: sessions.length };
  }

  // responses: needs the question columns, so it is per video (or per video group).
  const videoIds = [...new Set(sessions.map((s) => s.videoId))];
  const interactions = (
    await db.interaction.findMany({
      where: { videoId: { in: videoIds } },
      orderBy: [{ videoId: 'asc' }, { startTime: 'asc' }, { order: 'asc' }],
    })
  )
    .map((row) => ({ ...toInteraction(row), videoId: row.videoId }))
    .filter(
      (i) => isQuestion(i.type) || i.type === 'form' || i.type === 'gate' || i.type === 'calendar',
    );
  const responses = await db.response.findMany({
    where: { sessionId: { in: sessions.map((s) => s.id) } },
    orderBy: { attemptNo: 'asc' },
  });
  const latest = new Map<string, (typeof responses)[number]>();
  for (const r of responses) latest.set(`${r.sessionId}|${r.interactionId}`, r);
  const multiVideo = videoIds.length > 1;
  const cols = interactions.flatMap((it) => {
    const name = `${multiVideo ? `[${sessions.find((s) => s.videoId === it.videoId)?.video.title}] ` : ''}${interactionLabel(it)}`;
    return isQuestion(it.type) && it.type !== 'question.rating'
      ? [
          { it, name, correct: false },
          { it, name: `${name} (correct)`, correct: true },
        ]
      : [{ it, name, correct: false }];
  });
  const rows: unknown[][] = [[...head, ...cols.map((c) => c.name)]];
  for (const s of sessions) {
    rows.push([
      ...base(s),
      ...cols.map(({ it, correct }) => {
        if (it.videoId !== s.videoId) return '';
        const r = latest.get(`${s.id}|${it.id}`);
        if (!r) return '';
        return correct ? (r.isCorrect === null ? '' : r.isCorrect) : answerText(it, r.answer);
      }),
    ]);
  }
  return { csv: toCsv(rows), rows: sessions.length };
}
