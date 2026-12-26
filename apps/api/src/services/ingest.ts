import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/db';
import { QUEUES, queue } from '../lib/queue';
import { env } from '../lib/env';
import { emit } from './webhooks';
import { clickEventData, sessionEventData } from './event-payloads';
import { toInteraction } from './editor';

export interface IncomingEvent {
  id: string;
  type: string;
  ts: number;
  t?: number;
  data?: Record<string, unknown>;
}

export interface EventBatchJob {
  workspaceId: string;
  sessionId: string;
  receivedAt: number;
  events: IncomingEvent[];
}

/**
 * Queue a validated batch. The job id is derived from the event ids, so a client retrying the
 * same batch while it is still queued does not create a second job; the database insert is
 * idempotent anyway (event ids are primary keys).
 */
export async function enqueueEvents(job: EventBatchJob): Promise<void> {
  const ids = job.events
    .map((e) => e.id)
    .sort()
    .join(',');
  const jobId = `ev-${job.sessionId}-${createHash('sha1').update(ids).digest('hex')}`;
  await queue(QUEUES.events).add('batch', job, { jobId, attempts: 8 });
}

export const ingestMode = () => env().EVENT_INGEST;

/**
 * Store a batch and recompute the session's aggregates from all of its stored events.
 * Runs under a per-session advisory lock, so concurrent batches for one session are
 * serialized and every recompute sees every committed event. Recomputing (rather than
 * incrementing) makes retries and duplicates harmless.
 */
export async function ingestBatch(
  job: EventBatchJob,
): Promise<{ accepted: number; duplicates: number }> {
  const unique = job.events.filter((e, i, a) => a.findIndex((x) => x.id === e.id) === i);
  const { completedNow, newClicks, ...result } = await prisma().$transaction(
    async (tx) => {
      // Lock and read in one round trip (the lock is taken before the row is read).
      const [session] = await tx.$queryRaw<
        { id: string; workspaceId: string; completed: boolean; durationSec: number | null }[]
      >`
        WITH l AS (SELECT pg_advisory_xact_lock(hashtext(${job.sessionId})))
        SELECT s.id, s."workspaceId", s.completed, v."durationSec"
        FROM l, "ViewSession" s JOIN "Video" v ON v.id = s."videoId"
        WHERE s.id = ${job.sessionId}`;
      if (!session || session.workspaceId !== job.workspaceId)
        return { accepted: 0, duplicates: 0, completedNow: false, newClicks: [] };

      // Clicks seen for the first time (a retried batch must not notify twice).
      const clicks = unique.filter(
        (e) => e.type === 'click' && typeof e.data?.interactionId === 'string',
      );
      const known = clicks.length
        ? new Set(
            (
              await tx.event.findMany({
                where: { id: { in: clicks.map((c) => c.id) } },
                select: { id: true },
              })
            ).map((r) => r.id),
          )
        : new Set<string>();
      const newClicks = clicks.filter((c) => !known.has(c.id));

      // Clamp clock skew: never after receipt, at most a day before it.
      const now = job.receivedAt;
      const created = await tx.event.createMany({
        skipDuplicates: true,
        data: unique.map((e) => ({
          id: e.id,
          workspaceId: session.workspaceId,
          sessionId: session.id,
          type: e.type,
          timecode: e.t ?? null,
          payload: (e.data ?? {}) as Prisma.InputJsonValue,
          ts: new Date(Math.min(now, Math.max(e.ts, now - 86_400_000))),
        })),
      });
      let completedNow = false;
      if (created.count > 0) {
        const completed = await recomputeSession(tx, session.id, session.durationSec ?? 0);
        completedNow = completed && !session.completed;
      }
      return {
        accepted: created.count,
        duplicates: job.events.length - created.count,
        completedNow,
        newClicks,
      };
    },
    { timeout: 20_000 },
  );
  if (completedNow)
    await emit(job.workspaceId, 'session.completed', () => sessionEventData(job.sessionId));
  if (newClicks.length) await notifyClicks(job.workspaceId, job.sessionId, newClicks);
  return result;
}

/**
 * Send button clicks where each button's Integrations settings say: webhooks (`button.clicked`)
 * and/or HubSpot. Buttons using the legacy "Trigger webhook" action count as webhooks on.
 */
async function notifyClicks(workspaceId: string, sessionId: string, clicks: IncomingEvent[]) {
  const session = await prisma().viewSession.findUnique({
    where: { id: sessionId },
    select: { videoId: true },
  });
  if (!session) return;
  const ids = [...new Set(clicks.map((c) => String(c.data!.interactionId)))].slice(0, 50);
  const rows = await prisma().interaction.findMany({
    where: { id: { in: ids }, workspaceId, videoId: session.videoId },
  });
  const byId = new Map(rows.map((r) => [r.id, toInteraction(r)]));
  for (const c of clicks) {
    const it = byId.get(String(c.data!.interactionId));
    if (!it) continue;
    const cfg = it.config as {
      action?: { type?: string };
      integrations?: { webhooks?: boolean; hubspot?: boolean };
    };
    const webhooks = !!cfg.integrations?.webhooks || cfg.action?.type === 'webhook';
    const providers = cfg.integrations?.hubspot ? ['hubspot'] : [];
    if (!webhooks && !providers.length) continue;
    await emit(workspaceId, 'button.clicked', () => clickEventData(sessionId, it, c), undefined, {
      webhooks,
      providers,
    });
  }
}

type Tx = Prisma.TransactionClient;

/** Recompute a session's aggregates from all of its stored events. Returns `completed`. */
export async function recomputeSession(
  tx: Tx,
  sessionId: string,
  durationSec: number,
): Promise<boolean> {
  const [agg] = await tx.$queryRaw<
    {
      watched: number | null;
      maxT: number | null;
      completed: boolean | null;
      last: Date | null;
      completedAt: Date | null;
      scenes: string[] | null;
    }[]
  >`
    SELECT
      SUM(LEAST(GREATEST(
        CASE WHEN payload->>'watched' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (payload->>'watched')::float ELSE 0 END,
      0), 15)) FILTER (WHERE type = 'heartbeat') AS watched,
      MAX(timecode) AS "maxT",
      BOOL_OR(type = 'complete') AS completed,
      MAX(ts) AS last,
      MIN(ts) FILTER (WHERE type = 'complete') AS "completedAt",
      ARRAY_AGG(payload->>'sceneId' ORDER BY ts, "receivedAt", id) FILTER (
        WHERE type IN ('branch', 'view.started') AND jsonb_typeof(payload->'sceneId') = 'string'
      ) AS scenes
    FROM "Event" WHERE "sessionId" = ${sessionId}`;
  const path: string[] = [];
  for (const scene of agg?.scenes ?? []) {
    if (path.length >= 500) break;
    if (path[path.length - 1] !== scene) path.push(scene.slice(0, 64));
  }
  const maxPct =
    durationSec > 0 && agg?.maxT != null
      ? Math.min(100, Math.max(0, (agg.maxT / durationSec) * 100))
      : 0;
  const updated = await tx.viewSession.update({
    where: { id: sessionId },
    select: { completed: true },
    data: {
      watchedSeconds: agg?.watched ?? 0,
      maxProgressPct: maxPct,
      path,
      lastActiveAt: agg?.last ?? undefined,
      ...(agg?.completed ? { completed: true, completedAt: agg.completedAt ?? new Date() } : {}),
    },
  });
  return updated.completed;
}
