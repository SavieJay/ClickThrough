import type { ExportKind, ScheduledExport } from '@prisma/client';
import { prisma } from '../lib/db';
import { env } from '../lib/env';
import { forWorkspace } from '../lib/tenant';
import { hmacSha256, safeEqual } from '../lib/crypto';
import { safeRequest } from '../lib/safe-fetch';
import { QUEUES, queue } from '../lib/queue';
import { storage } from '../storage';
import type { Mailer } from './mailer';
import { buildCsv } from './reports';
import { emit } from './webhooks';

/** Next run strictly after `after`: daily at hourUtc, or weekly on weekday at hourUtc. */
export function nextRunAt(
  s: Pick<ScheduledExport, 'frequency' | 'hourUtc' | 'weekday'>,
  after: Date,
): Date {
  const d = new Date(
    Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), after.getUTCDate(), s.hourUtc, 0, 0),
  );
  while (d <= after || (s.frequency === 'weekly' && d.getUTCDay() !== (s.weekday ?? 1)))
    d.setUTCDate(d.getUTCDate() + 1);
  return d;
}

export const exportFileKey = (workspaceId: string, runId: string) =>
  `exports/${workspaceId}/${runId}.csv`;

const DOWNLOAD_TTL_SEC = 7 * 24 * 3600;
const sig = (runId: string, exp: number) => hmacSha256(env().MASTER_KEY, `export:${runId}:${exp}`);

/** Signed, expiring link to an export file (for email recipients without an account). */
export function signedExportUrl(runId: string, ttlSec = DOWNLOAD_TTL_SEC): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  return `${env().API_ORIGIN}/v1/exports/download/${runId}?exp=${exp}&sig=${sig(runId, exp)}`;
}
export function verifyExportUrl(runId: string, exp: unknown, s: unknown): boolean {
  const n = Number(exp);
  if (!Number.isInteger(n) || n < Date.now() / 1000 || typeof s !== 'string') return false;
  return safeEqual(s, sig(runId, n));
}

/** Signature header for webhook deliveries: HMAC-SHA256 of `${timestamp}.${body}`. */
export function webhookSignature(workspaceId: string, ts: number, body: string): string {
  return hmacSha256(`${env().MASTER_KEY}:${workspaceId}`, `${ts}.${body}`);
}

/** Generate the CSV for a run and store it. */
export async function generateRun(runId: string): Promise<void> {
  const run = await prisma().exportRun.findUnique({ where: { id: runId } });
  if (!run) return;
  const db = forWorkspace(prisma(), run.workspaceId);
  try {
    const { csv, rows } = await buildCsv(db, run.workspaceId, run.kind, {
      videoId: run.videoId,
      range: run.rangeFrom && run.rangeTo ? { from: run.rangeFrom, to: run.rangeTo } : undefined,
    });
    const key = exportFileKey(run.workspaceId, run.id);
    await storage().putObject(key, Buffer.from(`\uFEFF${csv}`), 'text/csv; charset=utf-8');
    await db.exportRun.update({
      where: { id: run.id },
      data: { status: 'ready', rows, fileKey: key, finishedAt: new Date() },
    });
  } catch (err) {
    await db.exportRun.update({
      where: { id: run.id },
      data: {
        status: 'failed',
        error: (err as Error).message.slice(0, 500),
        finishedAt: new Date(),
      },
    });
    throw err;
  }
}

const KIND_LABEL: Record<ExportKind, string> = {
  responses: 'Responses',
  sessions: 'Sessions',
  viewers: 'Viewers',
};

/** Run one scheduled export: generate the file for the period since the last run, then deliver it. */
export async function runSchedule(
  scheduleId: string,
  mailer: Mailer,
  now = new Date(),
): Promise<string | null> {
  const s = await prisma().scheduledExport.findUnique({ where: { id: scheduleId } });
  if (!s) return null;
  const db = forWorkspace(prisma(), s.workspaceId);
  const period = (s.frequency === 'weekly' ? 7 : 1) * 86_400_000;
  const run = await db.exportRun.create({
    data: {
      workspaceId: s.workspaceId,
      scheduleId: s.id,
      kind: s.kind,
      videoId: s.videoId,
      rangeFrom: s.lastRunAt ?? new Date(now.getTime() - period),
      rangeTo: now,
    },
  });
  await generateRun(run.id);
  await db.scheduledExport.update({ where: { id: s.id }, data: { lastRunAt: now } });
  const done = await db.exportRun.findUniqueOrThrow({ where: { id: run.id } });
  const url = signedExportUrl(run.id);
  const subject = `${s.name}: ${KIND_LABEL[s.kind]} export (${done.rows} rows)`;
  for (const to of s.emails) {
    await mailer.send({
      to,
      subject,
      text: `Your scheduled export "${s.name}" is ready.\n\nDownload (link valid for 7 days):\n${url}\n`,
    });
  }
  if (s.webhookUrl) {
    const body = JSON.stringify({
      event: 'export.ready',
      exportId: s.id,
      runId: run.id,
      kind: s.kind,
      rows: done.rows,
      from: done.rangeFrom,
      to: done.rangeTo,
      url,
    });
    const ts = Math.floor(Date.now() / 1000);
    const res = await safeRequest(s.webhookUrl, {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/json',
        'x-clickthrough-timestamp': String(ts),
        'x-clickthrough-signature': `sha256=${webhookSignature(s.workspaceId, ts, body)}`,
      },
      maxRedirects: 0,
      timeoutMs: 10_000,
    });
    await res.body.dump();
    if (res.statusCode >= 300) throw new Error(`Webhook responded ${res.statusCode}`);
  }
  await emit(s.workspaceId, 'export.ready', {
    export: {
      scheduleId: s.id,
      name: s.name,
      runId: run.id,
      kind: s.kind,
      rows: done.rows,
      from: done.rangeFrom?.toISOString() ?? null,
      to: done.rangeTo?.toISOString() ?? null,
      url,
    },
  });
  return run.id;
}

/**
 * Scheduler tick: claim due schedules (moving nextRunAt first, so two workers never both
 * claim one) and queue a job for each.
 */
export async function enqueueDueExports(now = new Date()): Promise<number> {
  const due = await prisma().scheduledExport.findMany({
    where: { enabled: true, nextRunAt: { lte: now } },
    take: 100,
  });
  let n = 0;
  for (const s of due) {
    const claimed = await prisma().scheduledExport.updateMany({
      where: { id: s.id, nextRunAt: s.nextRunAt },
      data: { nextRunAt: nextRunAt(s, now) },
    });
    if (claimed.count === 1) {
      await queue(QUEUES.exports).add(
        'schedule',
        { scheduleId: s.id },
        { jobId: `exp-${s.id}-${now.getTime()}` },
      );
      n++;
    }
  }
  return n;
}
