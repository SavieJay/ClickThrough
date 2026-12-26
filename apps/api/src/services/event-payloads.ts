import type { Response, Video, ViewSession, Viewer } from '@prisma/client';
import { prisma } from '../lib/db';
import { env } from '../lib/env';
import { answerText, interactionLabel } from './reports';
import { toInteraction } from './editor';
import type { Interaction } from '@clickthrough/shared';

/**
 * Event payloads shared by webhooks, Zapier and the CRM integrations. Flat, stable field
 * names; identity fields are null for anonymised viewers.
 */
export function videoRef(v: Pick<Video, 'id' | 'title' | 'publicId'>) {
  return {
    id: v.id,
    title: v.title,
    publicId: v.publicId,
    shareUrl: `${env().WEB_ORIGIN}/v/${v.publicId}`,
  };
}

export function viewerRef(v: Viewer | null) {
  if (!v || v.anonymized) return null;
  return {
    id: v.id,
    email: v.email,
    name: v.name,
    externalId: v.externalId,
    attributes: (v.attributes ?? {}) as Record<string, unknown>,
  };
}

export function sessionRef(s: ViewSession) {
  return {
    id: s.id,
    startedAt: s.startedAt.toISOString(),
    completed: s.completed,
    completedAt: s.completedAt?.toISOString() ?? null,
    watchedSeconds: Math.round(s.watchedSeconds),
    progressPct: Math.round(s.maxProgressPct),
    score: s.score,
    maxScore: s.maxScore,
    scorePct: s.maxScore ? Math.round(((s.score ?? 0) / s.maxScore) * 1000) / 10 : null,
    passed: s.passed,
    locale: s.locale,
    referrer: s.referrer,
    utm: (s.utm ?? {}) as Record<string, string>,
    reportUrl: `${env().WEB_ORIGIN}/app/reports/sessions/${s.id}`,
  };
}

async function loadSession(sessionId: string) {
  return prisma().viewSession.findUnique({
    where: { id: sessionId },
    include: { video: true, viewer: true },
  });
}

/** session.started / session.completed / viewer.identified */
export async function sessionEventData(sessionId: string) {
  const s = await loadSession(sessionId);
  if (!s) return null;
  return { session: sessionRef(s), video: videoRef(s.video), viewer: viewerRef(s.viewer) };
}

/** response.submitted */
export async function responseEventData(response: Response) {
  const [s, row] = await Promise.all([
    loadSession(response.sessionId),
    prisma().interaction.findUnique({ where: { id: response.interactionId } }),
  ]);
  if (!s || !row) return null;
  const it = toInteraction(row);
  return {
    response: {
      id: response.id,
      interactionId: it.id,
      type: it.type,
      label: interactionLabel(it),
      answer: answerText(it, response.answer),
      rawAnswer: response.answer,
      isCorrect: response.isCorrect,
      score: response.score,
      attemptNo: response.attemptNo,
      timecode: response.timecode,
      createdAt: response.createdAt.toISOString(),
    },
    session: sessionRef(s),
    video: videoRef(s.video),
    viewer: viewerRef(s.viewer),
  };
}

/** button.clicked */
export async function clickEventData(
  sessionId: string,
  it: Interaction,
  click: { ts: number; t?: number },
) {
  const s = await loadSession(sessionId);
  if (!s) return null;
  const action = (it.config as { action?: { type?: string } }).action;
  return {
    click: {
      interactionId: it.id,
      type: it.type,
      label: interactionLabel(it),
      action: action?.type ?? null,
      timecode: click.t ?? null,
      clickedAt: new Date(click.ts).toISOString(),
    },
    session: sessionRef(s),
    video: videoRef(s.video),
    viewer: viewerRef(s.viewer),
  };
}
