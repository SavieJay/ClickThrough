import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/db';
import { QUEUES, queue } from '../lib/queue';
import { env } from '../lib/env';
import { emit } from './webhooks';
import { sessionEventData } from './event-payloads';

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
  const { completedNow, ...result } = await prisma().$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${job.sessionId}))`;
      const session = await tx.viewSession.findUnique({
        where: { id: job.sessionId },
        include: { video: { select: { durationSec: true } } },
      });
      if (!session || session.workspaceId !== job.workspaceId)
        return { accepted: 0, duplicates: 0, completedNow: false };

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
        await recomputeSession(tx, session.id, session.video.durationSec ?? 0);
        if (!session.completed)
          completedNow = !!(
            await tx.viewSession.findUnique({
              where: { id: session.id },
              select: { completed: true },
            })
          )?.completed;
      }
      return {
        accepted: created.count,
        duplicates: job.events.length - created.count,
        completedNow,
      };
    },
    { timeout: 20_000 },
  );
  if (completedNow)
    await emit(job.workspaceId, 'session.completed', () => sessionEventData(job.sessionId));
  return result;
}

type Tx = Prisma.TransactionClient;

export async function recomputeSession(tx: Tx, sessionId: string, durationSec: number) {
  const [agg] = await tx.$queryRaw<
    {
      watched: number | null;
      maxT: number | null;
      completed: boolean | null;
      last: Date | null;
      completedAt: Date | null;
    }[]
  >`
    SELECT
      SUM(LEAST(GREATEST(
        CASE WHEN payload->>'watched' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (payload->>'watched')::float ELSE 0 END,
      0), 15)) FILTER (WHERE type = 'heartbeat') AS watched,
      MAX(timecode) AS "maxT",
      BOOL_OR(type = 'complete') AS completed,
      MAX(ts) AS last,
      MIN(ts) FILTER (WHERE type = 'complete') AS "completedAt"
    FROM "Event" WHERE "sessionId" = ${sessionId}`;
  const scenes = await tx.$queryRaw<{ scene: string }[]>`
    SELECT payload->>'sceneId' AS scene FROM "Event"
    WHERE "sessionId" = ${sessionId} AND type IN ('branch', 'view.started')
      AND jsonb_typeof(payload->'sceneId') = 'string'
    ORDER BY ts, "receivedAt", id`;
  const path: string[] = [];
  for (const { scene } of scenes) {
    if (path.length >= 500) break;
    if (path[path.length - 1] !== scene) path.push(scene.slice(0, 64));
  }
  const maxPct =
    durationSec > 0 && agg?.maxT != null
      ? Math.min(100, Math.max(0, (agg.maxT / durationSec) * 100))
      : 0;
  await tx.viewSession.update({
    where: { id: sessionId },
    data: {
      watchedSeconds: agg?.watched ?? 0,
      maxProgressPct: maxPct,
      path,
      lastActiveAt: agg?.last ?? undefined,
      ...(agg?.completed ? { completed: true, completedAt: agg.completedAt ?? new Date() } : {}),
    },
  });
}
