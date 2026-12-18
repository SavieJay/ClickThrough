import { prisma } from '../lib/db';
import { env } from '../lib/env';
import { forWorkspace, type TenantDb } from '../lib/tenant';
import { notFound } from '../lib/errors';
import { storage } from '../storage';

/**
 * Data-subject tools: access (export), erasure (delete) and anonymisation, plus retention.
 * Viewer tracking is cookie-less (D24); these cover the data a workspace does hold.
 */

/** Everything held about one viewer, as JSON (GDPR Art. 15 / 20). */
export async function exportViewer(db: TenantDb, viewerId: string) {
  const viewer = await db.viewer.findFirst({ where: { id: viewerId } });
  if (!viewer) throw notFound('Viewer');
  const sessions = await db.viewSession.findMany({
    where: { viewerId },
    orderBy: { startedAt: 'asc' },
    include: {
      video: { select: { id: true, title: true } },
      responses: { orderBy: { createdAt: 'asc' } },
      events: { orderBy: { ts: 'asc' } },
    },
  });
  return {
    exportedAt: new Date().toISOString(),
    viewer: {
      id: viewer.id,
      email: viewer.email,
      name: viewer.name,
      externalId: viewer.externalId,
      attributes: viewer.attributes,
      createdAt: viewer.createdAt,
      updatedAt: viewer.updatedAt,
    },
    sessions: sessions.map((s) => ({
      id: s.id,
      video: s.video,
      startedAt: s.startedAt,
      lastActiveAt: s.lastActiveAt,
      watchedSeconds: s.watchedSeconds,
      maxProgressPct: s.maxProgressPct,
      completed: s.completed,
      score: s.score,
      maxScore: s.maxScore,
      passed: s.passed,
      device: s.device,
      referrer: s.referrer,
      utm: s.utm,
      locale: s.locale,
      responses: s.responses.map((r) => ({
        interactionId: r.interactionId,
        answer: r.answer,
        isCorrect: r.isCorrect,
        score: r.score,
        attemptNo: r.attemptNo,
        timecode: r.timecode,
        createdAt: r.createdAt,
      })),
      events: s.events.map((e) => ({
        type: e.type,
        ts: e.ts,
        timecode: e.timecode,
        data: e.payload,
      })),
    })),
  };
}

async function deleteRecordings(workspaceId: string, sessionIds: string[]) {
  for (const id of sessionIds) await storage().deletePrefix(`recordings/${workspaceId}/${id}/`);
}

/** Erase a viewer and all of their sessions, answers, events and recordings (Art. 17). */
export async function eraseViewer(db: TenantDb, workspaceId: string, viewerId: string) {
  const viewer = await db.viewer.findFirst({ where: { id: viewerId } });
  if (!viewer) throw notFound('Viewer');
  const sessions = await db.viewSession.findMany({ where: { viewerId }, select: { id: true } });
  const ids = sessions.map((s) => s.id);
  await deleteRecordings(workspaceId, ids);
  await prisma().$transaction([
    prisma().viewSession.deleteMany({ where: { workspaceId, id: { in: ids } } }), // cascades responses + events
    prisma().viewer.deleteMany({ where: { workspaceId, id: viewerId } }),
  ]);
  return { sessions: ids.length };
}

const PII_TYPES = [
  'form',
  'gate',
  'question.free_text',
  'question.audio',
  'question.video',
  'question.drawing',
];

/**
 * Keep aggregate numbers (views, scores, completion) but remove what identifies the person:
 * profile fields, free-text/form/gate answers, recordings and referrers.
 */
export async function anonymizeViewer(db: TenantDb, workspaceId: string, viewerId: string) {
  const viewer = await db.viewer.findFirst({ where: { id: viewerId } });
  if (!viewer) throw notFound('Viewer');
  const sessions = await db.viewSession.findMany({ where: { viewerId }, select: { id: true } });
  const ids = sessions.map((s) => s.id);
  await deleteRecordings(workspaceId, ids);
  const piiInteractions = (
    await db.response.findMany({
      where: { sessionId: { in: ids }, interaction: { type: { in: PII_TYPES } } },
      select: { id: true },
    })
  ).map((r) => r.id);
  await prisma().$transaction([
    prisma().response.updateMany({
      where: { workspaceId, id: { in: piiInteractions } },
      data: { answer: { redacted: true } },
    }),
    prisma().viewSession.updateMany({
      where: { workspaceId, id: { in: ids } },
      data: { referrer: null, utm: {} },
    }),
    prisma().viewer.update({
      where: { id: viewer.id },
      data: { email: null, name: null, externalId: null, attributes: {}, anonymized: true },
    }),
  ]);
  return { sessions: ids.length };
}

/**
 * Retention. With `Workspace.retentionDays` set, viewer data (sessions with their answers,
 * events and recordings) older than that is deleted, and so are viewers left with no
 * sessions. Raw player events are always kept at most DEFAULT_EVENT_RETENTION_DAYS.
 */
export async function applyRetention(
  now = new Date(),
): Promise<{ sessions: number; events: number }> {
  let sessionsDeleted = 0;
  let eventsDeleted = 0;
  const workspaces = await prisma().workspace.findMany({
    select: { id: true, retentionDays: true },
  });
  for (const ws of workspaces) {
    const db = forWorkspace(prisma(), ws.id);
    if (ws.retentionDays) {
      const cutoff = new Date(now.getTime() - ws.retentionDays * 86_400_000);
      for (;;) {
        const old = await db.viewSession.findMany({
          where: { startedAt: { lt: cutoff } },
          select: { id: true },
          take: 500,
        });
        if (!old.length) break;
        await deleteRecordings(
          ws.id,
          old.map((s) => s.id),
        );
        const r = await db.viewSession.deleteMany({ where: { id: { in: old.map((s) => s.id) } } });
        sessionsDeleted += r.count;
      }
      await db.viewer.deleteMany({ where: { updatedAt: { lt: cutoff }, sessions: { none: {} } } });
    }
    const days = Math.min(ws.retentionDays ?? Infinity, env().DEFAULT_EVENT_RETENTION_DAYS);
    const eventCutoff = new Date(now.getTime() - days * 86_400_000);
    for (;;) {
      const n = await prisma().$executeRaw`
        DELETE FROM "Event" WHERE id IN (
          SELECT id FROM "Event" WHERE "workspaceId" = ${ws.id} AND ts < ${eventCutoff} LIMIT 5000)`;
      eventsDeleted += n;
      if (n < 5000) break;
    }
  }
  return { sessions: sessionsDeleted, events: eventsDeleted };
}
