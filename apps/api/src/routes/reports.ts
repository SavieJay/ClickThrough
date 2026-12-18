import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { TenantDb } from '../lib/tenant';
import { prisma } from '../lib/db';
import { emailSchema } from '@clickthrough/shared';
import { z } from 'zod';
import { parse } from '../lib/validate';
import { HttpError, notFound } from '../lib/errors';
import { validateUrl } from '../lib/safe-fetch';
import { QUEUES, queue } from '../lib/queue';
import { auditActor, requireWorkspace } from '../plugins/auth';
import { audit } from '../services/audit';
import { hasFeature } from '../services/entitlements';
import {
  buildCsv,
  listSessions,
  listViewers,
  parseRange,
  sessionReport,
  videoReport,
  viewerReport,
  workspaceDashboard,
} from '../services/reports';
import { anonymizeViewer, eraseViewer, exportViewer } from '../services/privacy';
import { exportFileKey, nextRunAt, verifyExportUrl } from '../services/exports';
import { storage } from '../storage';

type RangeQ = { from?: string; to?: string };
const listQ = z.object({
  videoId: z.string().max(64).optional(),
  viewerId: z.string().max(64).optional(),
  q: z.string().trim().max(200).optional(),
  completed: z.enum(['true', 'false']).optional(),
  from: z.string().max(40).optional(),
  to: z.string().max(40).optional(),
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
const csvQ = z.object({
  kind: z.enum(['responses', 'sessions', 'viewers']),
  videoId: z.string().max(64).optional(),
  from: z.string().max(40).optional(),
  to: z.string().max(40).optional(),
});
const scheduleSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    kind: z.enum(['responses', 'sessions', 'viewers']),
    videoId: z.string().max(64).nullable().default(null),
    frequency: z.enum(['daily', 'weekly']),
    hourUtc: z.number().int().min(0).max(23).default(6),
    weekday: z.number().int().min(0).max(6).nullable().default(null),
    emails: z.array(emailSchema).max(20).default([]),
    webhookUrl: z.string().url().max(2048).nullable().default(null),
    enabled: z.boolean().default(true),
  })
  .refine((s) => s.emails.length > 0 || s.webhookUrl, {
    message: 'Add at least one email address or a webhook URL',
  });

const csvName = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 60) || 'export';

const reportRoutes: FastifyPluginAsync = async (app) => {
  // ── Dashboards ───────────────────────────────────────────────────────
  app.get<{ Querystring: RangeQ }>(
    '/reports/overview',
    { preHandler: requireWorkspace('report:read') },
    async (req) => workspaceDashboard(req.ctx.workspaceId, parseRange(req.query)),
  );

  app.get<{ Params: { id: string }; Querystring: RangeQ }>(
    '/reports/videos/:id',
    { preHandler: requireWorkspace('report:read') },
    async (req) =>
      videoReport(req.ctx.db, req.ctx.workspaceId, req.params.id, parseRange(req.query)),
  );

  // ── Sessions & viewers ───────────────────────────────────────────────
  app.get('/reports/sessions', { preHandler: requireWorkspace('report:read') }, async (req) => {
    const q = parse(listQ, req.query);
    return listSessions(req.ctx.db, {
      ...q,
      completed: q.completed === undefined ? undefined : q.completed === 'true',
      range: q.from || q.to ? parseRange(q) : undefined,
    });
  });

  app.get<{ Params: { id: string } }>(
    '/reports/sessions/:id',
    { preHandler: requireWorkspace('report:read') },
    async (req) => sessionReport(req.ctx.db, req.params.id),
  );

  app.get('/reports/viewers', { preHandler: requireWorkspace('report:read') }, async (req) =>
    listViewers(req.ctx.db, parse(listQ, req.query)),
  );

  app.get<{ Params: { id: string } }>(
    '/reports/viewers/:id',
    { preHandler: requireWorkspace('report:read') },
    async (req) => viewerReport(req.ctx.db, req.params.id),
  );

  // ── CSV (on demand) ──────────────────────────────────────────────────
  app.get('/reports/csv', { preHandler: requireWorkspace('report:export') }, async (req, reply) => {
    const q = parse(csvQ, req.query);
    let label: string = q.kind;
    if (q.videoId) {
      const v = await req.ctx.db.video.findFirst({ where: { id: q.videoId, deletedAt: null } });
      if (!v) throw notFound('Video');
      label = `${v.title}-${q.kind}`;
    }
    const { csv, rows } = await buildCsv(req.ctx.db, req.ctx.workspaceId, q.kind, {
      videoId: q.videoId,
      range: q.from || q.to ? parseRange(q) : undefined,
    });
    await audit(
      auditActor(req),
      'report.export',
      q.videoId ? { type: 'video', id: q.videoId } : null,
      {
        kind: q.kind,
        rows,
      },
    );
    return reply
      .type('text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${csvName(label)}.csv"`)
      .header('cache-control', 'no-store')
      .send(`\uFEFF${csv}`);
  });

  // ── Privacy (data-subject requests) ──────────────────────────────────
  app.get<{ Params: { id: string } }>(
    '/viewers/:id/export',
    { preHandler: requireWorkspace('viewer:privacy') },
    async (req, reply) => {
      const data = await exportViewer(req.ctx.db, req.params.id);
      await audit(auditActor(req), 'viewer.export', { type: 'viewer', id: req.params.id });
      return reply
        .header('content-disposition', `attachment; filename="viewer-${req.params.id}.json"`)
        .header('cache-control', 'no-store')
        .send(data);
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/viewers/:id',
    { preHandler: requireWorkspace('viewer:privacy') },
    async (req) => {
      const r = await eraseViewer(req.ctx.db, req.ctx.workspaceId, req.params.id);
      await audit(auditActor(req), 'viewer.erase', { type: 'viewer', id: req.params.id }, r);
      return { erased: true, ...r };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/viewers/:id/anonymize',
    { preHandler: requireWorkspace('viewer:privacy') },
    async (req) => {
      const r = await anonymizeViewer(req.ctx.db, req.ctx.workspaceId, req.params.id);
      await audit(auditActor(req), 'viewer.anonymize', { type: 'viewer', id: req.params.id }, r);
      return { anonymized: true, ...r };
    },
  );

  // ── Scheduled exports ────────────────────────────────────────────────
  const assertScheduling = async (workspaceId: string) => {
    if (!(await hasFeature(workspaceId, 'scheduled_exports')))
      throw new HttpError(
        402,
        'plan_required',
        'Scheduled exports are available on the Core plan and above.',
      );
  };
  const checkSchedule = async (db: TenantDb, s: z.infer<typeof scheduleSchema>) => {
    if (s.videoId && !(await db.video.findFirst({ where: { id: s.videoId, deletedAt: null } })))
      throw notFound('Video');
    if (s.webhookUrl) await validateUrl(s.webhookUrl); // SSRF: public http(s) hosts only
  };

  app.get('/exports/schedules', { preHandler: requireWorkspace('report:export') }, async (req) => ({
    schedules: await req.ctx.db.scheduledExport.findMany({ orderBy: { createdAt: 'desc' } }),
  }));

  app.post(
    '/exports/schedules',
    { preHandler: requireWorkspace('report:export') },
    async (req, reply) => {
      const body = parse(scheduleSchema, req.body);
      await assertScheduling(req.ctx.workspaceId);
      await checkSchedule(req.ctx.db, body);
      const s = await req.ctx.db.scheduledExport.create({
        data: {
          ...body,
          workspaceId: req.ctx.workspaceId,
          nextRunAt: nextRunAt(body, new Date()),
          createdById: req.principal?.kind === 'user' ? req.principal.user.id : null,
        },
      });
      await audit(auditActor(req), 'export.schedule.create', { type: 'export', id: s.id });
      return reply.code(201).send(s);
    },
  );

  app.put<{ Params: { id: string } }>(
    '/exports/schedules/:id',
    { preHandler: requireWorkspace('report:export') },
    async (req) => {
      const body = parse(scheduleSchema, req.body);
      const s = await req.ctx.db.scheduledExport.findFirst({ where: { id: req.params.id } });
      if (!s) throw notFound('Scheduled export');
      await checkSchedule(req.ctx.db, body);
      return req.ctx.db.scheduledExport.update({
        where: { id: s.id },
        data: { ...body, nextRunAt: nextRunAt(body, new Date()) },
      });
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/exports/schedules/:id',
    { preHandler: requireWorkspace('report:export') },
    async (req, reply) => {
      const r = await req.ctx.db.scheduledExport.deleteMany({ where: { id: req.params.id } });
      if (!r.count) throw notFound('Scheduled export');
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string } }>(
    '/exports/schedules/:id/run',
    { preHandler: requireWorkspace('report:export') },
    async (req, reply) => {
      await assertScheduling(req.ctx.workspaceId);
      const s = await req.ctx.db.scheduledExport.findFirst({ where: { id: req.params.id } });
      if (!s) throw notFound('Scheduled export');
      await queue(QUEUES.exports).add(
        'schedule',
        { scheduleId: s.id },
        { jobId: `exp-${s.id}-now-${Date.now()}` },
      );
      return reply.code(202).send({ queued: true });
    },
  );

  app.get('/exports/runs', { preHandler: requireWorkspace('report:export') }, async (req) => ({
    runs: await req.ctx.db.exportRun.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }),
  }));

  const sendRun = async (
    run: { id: string; workspaceId: string; status: string; kind: string },
    reply: FastifyReply,
  ) => {
    if (run.status !== 'ready') throw new HttpError(409, 'not_ready', 'This export is not ready');
    const obj = await storage().getObject(exportFileKey(run.workspaceId, run.id));
    if (!obj) throw notFound('Export file');
    return reply
      .type('text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${run.kind}-${run.id}.csv"`)
      .header('cache-control', 'no-store')
      .send(obj.stream);
  };

  app.get<{ Params: { id: string } }>(
    '/exports/runs/:id/download',
    { preHandler: requireWorkspace('report:export') },
    async (req, reply) => {
      const run = await req.ctx.db.exportRun.findFirst({ where: { id: req.params.id } });
      if (!run) throw notFound('Export');
      return sendRun(run, reply);
    },
  );

  /** Signed link from export emails: no session needed, expires after 7 days. */
  app.get<{ Params: { id: string }; Querystring: { exp?: string; sig?: string } }>(
    '/exports/download/:id',
    { config: { csrf: false, rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      if (!verifyExportUrl(req.params.id, req.query.exp, req.query.sig))
        throw new HttpError(403, 'forbidden', 'This download link is invalid or has expired');
      const run = await prisma().exportRun.findUnique({ where: { id: req.params.id } });
      if (!run) throw notFound('Export');
      return sendRun(run, reply);
    },
  );
};

export default reportRoutes;
