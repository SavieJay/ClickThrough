import './enable-flags';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import { defaultInteraction, type Interaction } from '@clickthrough/shared';
import { Client, makeApp, resetDb } from './helpers';
import { prisma } from '../src/lib/db';
import { ConsoleMailer } from '../src/services/mailer';
import type * as SafeFetch from '../src/lib/safe-fetch';

// Webhook deliveries are captured instead of leaving the machine. URL validation for IP
// literals (the SSRF guard) still runs for real.
const delivered: { url: string; headers: Record<string, string>; body: string }[] = [];
vi.mock('../src/lib/safe-fetch', async (orig) => {
  const real = await orig<typeof SafeFetch>();
  return {
    ...real,
    validateUrl: async (raw: string, ...rest: unknown[]) => {
      const host = new URL(raw).hostname;
      if (/^[\d.]+$|^\[/.test(host) || host === 'localhost')
        return (real.validateUrl as (...a: unknown[]) => unknown)(raw, ...rest);
      return { url: new URL(raw), address: '203.0.113.10' };
    },
    safeRequest: async (url: string, opts: { body?: string; headers?: Record<string, string> }) => {
      delivered.push({ url, headers: opts.headers ?? {}, body: String(opts.body) });
      return { statusCode: 200, body: { dump: async () => undefined } };
    },
  };
});

const { ingestBatch } = await import('../src/services/ingest');
const { runSchedule, enqueueDueExports, verifyExportUrl, webhookSignature, nextRunAt } =
  await import('../src/services/exports');
const { applyRetention } = await import('../src/services/privacy');

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  delivered.length = 0;
  await resetDb();
});

let seq = 0;
const nid = () => `rp_${Date.now().toString(36)}_${++seq}`;
const anon = () => supertest(app.server);

async function publishedQuiz(c: Client, title = 'Fire safety') {
  const v = await prisma().video.create({
    data: {
      workspaceId: c.workspaceId,
      publicId: `rp${Date.now()}${++seq}`,
      title,
      sourceType: 'url',
      sourceUrl: 'https://cdn.example.com/a.m3u8',
      status: 'ready',
      durationSec: 100,
      hlsManifestUrl: 'hls/master.m3u8',
    },
  });
  const mc = defaultInteraction(
    'question.multiple_choice',
    10,
    nid,
  ) as Interaction<'question.multiple_choice'>;
  mc.config.prompt = 'Which extinguisher for oil fires?';
  mc.config.points = 10;
  mc.config.options[0]!.label = 'Foam';
  mc.config.options[0]!.correct = true;
  mc.config.options[1]!.label = '=HYPERLINK("http://evil")';
  const ft = defaultInteraction('question.free_text', 20, nid) as Interaction<'question.free_text'>;
  ft.config.prompt = 'Any comments?';
  await c
    .put(`/v1/videos/${v.id}/editor`, {
      version: 1,
      interactions: [mc, ft],
      scenes: [],
      edges: [],
      settings: { passingScore: 50 },
    })
    .expect(200);
  await c.post(`/v1/videos/${v.id}/publish`).expect(200);
  return { v, mc, ft };
}

/** Watch a video as an anonymous viewer: optionally identify, answer and complete. */
async function watch(
  publicId: string,
  o: {
    email?: string;
    option?: number;
    mc?: Interaction;
    text?: string;
    ft?: Interaction;
    progress?: number;
    complete?: boolean;
  },
) {
  const s = (
    await anon()
      .post('/v1/public/sessions')
      .send({ publicId, params: { utm_source: 'newsletter' } })
      .expect(201)
  ).body as { sessionId: string; sessionToken: string };
  if (o.email)
    await anon()
      .post(`/v1/public/sessions/${s.sessionId}/identify`)
      .send({ sessionToken: s.sessionToken, email: o.email, name: 'Ada Lovelace' })
      .expect(200);
  const t = o.progress ?? 50;
  await anon()
    .post('/v1/events')
    .send({
      sessionToken: s.sessionToken,
      events: [
        { id: nid(), type: 'view.started', ts: Date.now(), t: 0 },
        { id: nid(), type: 'heartbeat', ts: Date.now(), t, data: { watched: 10 } },
        ...(o.mc
          ? [
              {
                id: nid(),
                type: 'interaction.shown',
                ts: Date.now(),
                t: 10,
                data: { interactionId: o.mc.id },
              },
            ]
          : []),
        ...(o.complete ? [{ id: nid(), type: 'complete', ts: Date.now(), t: 100 }] : []),
      ],
    })
    .expect(202);
  const respond = (it: Interaction, answer: object) =>
    anon()
      .post(`/v1/public/sessions/${s.sessionId}/responses`)
      .send({ sessionToken: s.sessionToken, interactionId: it.id, answer, timecode: it.startTime })
      .expect(200);
  if (o.mc && o.option !== undefined) {
    const opt = (o.mc as Interaction<'question.multiple_choice'>).config.options[o.option]!;
    await respond(o.mc, { optionIds: [opt.id] });
  }
  if (o.ft && o.text) await respond(o.ft, { text: o.text });
  return s;
}

describe('event ingestion', () => {
  it('stores queued batches idempotently and recomputes the session from events', async () => {
    const c = await Client.signup(app, 'ing@example.com');
    const { v } = await publishedQuiz(c);
    const s = (await anon().post('/v1/public/sessions').send({ publicId: v.publicId }).expect(201))
      .body as { sessionId: string };
    const job = {
      workspaceId: c.workspaceId,
      sessionId: s.sessionId,
      receivedAt: Date.now(),
      events: [
        { id: nid(), type: 'view.started', ts: Date.now(), t: 0 },
        { id: nid(), type: 'heartbeat', ts: Date.now(), t: 30, data: { watched: 12 } },
        { id: nid(), type: 'heartbeat', ts: Date.now() + 999_999, t: 60, data: { watched: 12 } },
      ],
    };
    // A redelivered job and a concurrent duplicate must not double-count.
    const [a, b] = await Promise.all([ingestBatch(job), ingestBatch(job)]);
    expect(a.accepted + b.accepted).toBe(3);
    expect(a.duplicates + b.duplicates).toBe(3);
    await ingestBatch(job);
    const row = await prisma().viewSession.findUniqueOrThrow({ where: { id: s.sessionId } });
    expect(row.watchedSeconds).toBe(24);
    expect(row.maxProgressPct).toBe(60);
    // Client timestamps from the future are clamped to the receive time.
    const max = await prisma().event.aggregate({
      where: { sessionId: s.sessionId },
      _max: { ts: true },
    });
    expect(max._max.ts!.getTime()).toBeLessThanOrEqual(job.receivedAt);

    // A job naming a session from another workspace is ignored.
    const other = await Client.signup(app, 'ing2@example.com');
    const r = await ingestBatch({
      ...job,
      workspaceId: other.workspaceId,
      events: [{ id: nid(), type: 'view.started', ts: Date.now(), t: 0 }],
    });
    expect(r.accepted).toBe(0);
  });
});

describe('reports', () => {
  it('builds dashboards, a video report, session and viewer reports', async () => {
    const c = await Client.signup(app, 'rep@example.com');
    const { v, mc, ft } = await publishedQuiz(c);
    await watch(v.publicId, {
      email: 'ada@example.com',
      mc,
      option: 0,
      ft,
      text: 'Great',
      progress: 100,
      complete: true,
    });
    await watch(v.publicId, { mc, option: 1, progress: 40 });
    const s3 = await watch(v.publicId, { progress: 10 });

    const overview = (await c.get('/v1/reports/overview').expect(200)).body;
    expect(overview.totals).toMatchObject({
      views: 3,
      uniqueViewers: 3,
      completions: 1,
      completionRate: 33.3,
    });
    expect(overview.series.at(-1).views).toBe(3);
    expect(overview.topVideos[0]).toMatchObject({ id: v.id, views: 3 });

    const rep = (await c.get(`/v1/reports/videos/${v.id}`).expect(200)).body;
    expect(rep.totals.views).toBe(3);
    expect(rep.dropoff.length).toBeGreaterThan(0);
    expect(rep.dropoff[0].viewers).toBe(3);
    const q = rep.interactions.find((i: { id: string }) => i.id === mc.id);
    expect(q).toMatchObject({ shown: 2, responses: 2, correctRate: 50 });
    expect(q.options.map((o: { count: number }) => o.count)).toEqual(
      [1, 1, 0, 0].slice(0, q.options.length),
    );

    const list = (await c.get(`/v1/reports/sessions?videoId=${v.id}`).expect(200)).body;
    expect(list.sessions).toHaveLength(3);
    const ada = list.sessions.find((x: { viewer: unknown }) => x.viewer);
    expect(ada.viewer.email).toBe('ada@example.com');
    expect((await c.get(`/v1/reports/sessions?q=ada`).expect(200)).body.sessions).toHaveLength(1);
    expect(
      (await c.get(`/v1/reports/sessions?completed=true`).expect(200)).body.sessions,
    ).toHaveLength(1);

    const detail = (await c.get(`/v1/reports/sessions/${ada.id}`).expect(200)).body;
    expect(
      detail.responses.map((r: { label: string; answer: string }) => [r.label, r.answer]),
    ).toEqual([
      ['Which extinguisher for oil fires?', 'Foam'],
      ['Any comments?', 'Great'],
    ]);
    expect(detail.events.map((e: { type: string }) => e.type)).toContain('complete');
    expect(
      (await c.get(`/v1/reports/sessions/${s3.sessionId}`).expect(200)).body.session.viewer,
    ).toBeNull();

    const viewers = (await c.get('/v1/reports/viewers').expect(200)).body.viewers;
    expect(viewers).toHaveLength(1);
    const vr = (await c.get(`/v1/reports/viewers/${viewers[0].id}`).expect(200)).body;
    expect(vr.stats).toMatchObject({ sessions: 1, completed: 1, avgScore: 100 });
  });

  it('exports CSV with question columns and neutralises formulas', async () => {
    const c = await Client.signup(app, 'csv@example.com');
    const { v, mc, ft } = await publishedQuiz(c);
    await watch(v.publicId, { email: 'ada@example.com', mc, option: 1, ft, text: '@SUM(A1)' });
    const res = await c.get(`/v1/reports/csv?kind=responses&videoId=${v.id}`).expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(
      /attachment; filename="Fire-safety-responses\.csv"/,
    );
    const text = res.text.replace(/^\uFEFF/, '');
    const [head, row] = text.trim().split(/\r?\n/);
    expect(head).toContain(
      'Which extinguisher for oil fires?,Which extinguisher for oil fires? (correct),Any comments?',
    );
    expect(row).toContain('ada@example.com');
    expect(row).toContain(`"'=HYPERLINK(""http://evil"")",false,'@SUM(A1)`);

    const viewers = await c.get('/v1/reports/csv?kind=viewers').expect(200);
    expect(viewers.text).toContain('ada@example.com');
    const audit = await prisma().auditLog.findFirst({
      where: { workspaceId: c.workspaceId, action: 'report.export' },
    });
    expect(audit).not.toBeNull();
    await c.get('/v1/reports/csv?kind=bogus').expect(400);
  });

  it('keeps reports tenant-isolated and gated by role', async () => {
    const a = await Client.signup(app, 'ta@example.com');
    const b = await Client.signup(app, 'tb@example.com');
    const { v } = await publishedQuiz(a);
    const s = await watch(v.publicId, { email: 'secret@example.com' });
    const viewer = await prisma().viewer.findFirstOrThrow({
      where: { workspaceId: a.workspaceId },
    });
    await b.get(`/v1/reports/videos/${v.id}`).expect(404);
    await b.get(`/v1/reports/sessions/${s.sessionId}`).expect(404);
    await b.get(`/v1/reports/viewers/${viewer.id}`).expect(404);
    await b.delete(`/v1/viewers/${viewer.id}`).expect(404);
    expect((await b.get('/v1/reports/overview').expect(200)).body.totals.views).toBe(0);
    expect((await b.get('/v1/reports/csv?kind=viewers').expect(200)).text).not.toContain('secret@');
    expect((await b.get('/v1/reports/sessions').expect(200)).body.sessions).toHaveLength(0);
  });
});

describe('privacy', () => {
  it('exports, anonymises and erases a viewer', async () => {
    const c = await Client.signup(app, 'priv@example.com');
    const { v, mc, ft } = await publishedQuiz(c);
    const s = await watch(v.publicId, {
      email: 'ada@example.com',
      mc,
      option: 0,
      ft,
      text: 'Call me on 555',
    });
    const viewer = await prisma().viewer.findFirstOrThrow({
      where: { workspaceId: c.workspaceId },
    });

    const dump = await c.get(`/v1/viewers/${viewer.id}/export`).expect(200);
    expect(dump.headers['content-disposition']).toContain('attachment');
    expect(dump.body.viewer.email).toBe('ada@example.com');
    expect(dump.body.sessions[0].responses).toHaveLength(2);

    await c.post(`/v1/viewers/${viewer.id}/anonymize`).expect(200);
    const after = await prisma().viewer.findUniqueOrThrow({ where: { id: viewer.id } });
    expect(after).toMatchObject({ email: null, name: null, anonymized: true });
    const answers = await prisma().response.findMany({ where: { sessionId: s.sessionId } });
    expect(answers.find((r) => r.interactionId === ft.id)!.answer).toEqual({ redacted: true });
    expect(answers.find((r) => r.interactionId === mc.id)!.answer).not.toEqual({ redacted: true });
    expect((await c.get('/v1/reports/viewers').expect(200)).body.viewers).toHaveLength(0);
    // Aggregates survive anonymisation.
    expect((await c.get(`/v1/reports/videos/${v.id}`).expect(200)).body.totals.views).toBe(1);

    await c.delete(`/v1/viewers/${viewer.id}`).expect(200);
    expect(await prisma().viewer.count({ where: { id: viewer.id } })).toBe(0);
    expect(await prisma().viewSession.count({ where: { id: s.sessionId } })).toBe(0);
    expect(await prisma().event.count({ where: { sessionId: s.sessionId } })).toBe(0);
    const actions = (
      await prisma().auditLog.findMany({ where: { workspaceId: c.workspaceId } })
    ).map((x) => x.action);
    expect(actions).toEqual(
      expect.arrayContaining(['viewer.export', 'viewer.anonymize', 'viewer.erase']),
    );
  });

  it('applies the workspace retention window', async () => {
    const c = await Client.signup(app, 'ret@example.com');
    const { v } = await publishedQuiz(c);
    const old = await watch(v.publicId, { email: 'old@example.com' });
    const fresh = await watch(v.publicId, {});
    await prisma().viewSession.update({
      where: { id: old.sessionId },
      data: {
        startedAt: new Date(Date.now() - 40 * 86_400_000),
        lastActiveAt: new Date(Date.now() - 40 * 86_400_000),
      },
    });
    // Viewers untouched for longer than the window, with no sessions left, go too.
    await prisma()
      .$executeRaw`UPDATE "Viewer" SET "updatedAt" = now() - interval '40 days' WHERE "workspaceId" = ${c.workspaceId}`;
    await c.patch('/v1/workspace', { retentionDays: 30 }).expect(200);
    const r = await applyRetention();
    expect(r.sessions).toBe(1);
    expect(await prisma().viewSession.count({ where: { id: old.sessionId } })).toBe(0);
    expect(await prisma().viewSession.count({ where: { id: fresh.sessionId } })).toBe(1);
    expect(await prisma().viewer.count({ where: { workspaceId: c.workspaceId } })).toBe(0);
  });
});

describe('scheduled exports', () => {
  it('computes the next run time', () => {
    const at = new Date('2026-12-18T10:00:00Z'); // a Friday
    expect(nextRunAt({ frequency: 'daily', hourUtc: 6, weekday: null }, at).toISOString()).toBe(
      '2026-12-19T06:00:00.000Z',
    );
    expect(nextRunAt({ frequency: 'daily', hourUtc: 12, weekday: null }, at).toISOString()).toBe(
      '2026-12-18T12:00:00.000Z',
    );
    expect(nextRunAt({ frequency: 'weekly', hourUtc: 6, weekday: 1 }, at).toISOString()).toBe(
      '2026-12-21T06:00:00.000Z',
    );
  });

  it('validates, runs, emails a signed link and signs the webhook', async () => {
    const c = await Client.signup(app, 'sch@example.com');
    const { v, mc } = await publishedQuiz(c);
    await watch(v.publicId, { email: 'ada@example.com', mc, option: 0 });

    const base = {
      name: 'Weekly quiz',
      kind: 'responses',
      videoId: v.id,
      frequency: 'weekly',
      weekday: 1,
    };
    await c.post('/v1/exports/schedules', { ...base }).expect(400); // no destination
    await c
      .post('/v1/exports/schedules', { ...base, webhookUrl: 'http://127.0.0.1:9/hook' })
      .expect(400);
    await c.post('/v1/exports/schedules', { ...base, emails: ['not-an-email'] }).expect(400);
    const created = (
      await c
        .post('/v1/exports/schedules', {
          ...base,
          emails: ['ops@example.com'],
          webhookUrl: 'https://hooks.example.com/in',
        })
        .expect(201)
    ).body;
    expect(new Date(created.nextRunAt).getUTCDay()).toBe(1);

    // Make it due and let the scheduler claim it exactly once.
    await prisma().scheduledExport.update({
      where: { id: created.id },
      data: { nextRunAt: new Date(Date.now() - 1000) },
    });
    const [n1, n2] = await Promise.all([enqueueDueExports(), enqueueDueExports()]);
    expect(n1 + n2).toBe(1);

    const mailer = new ConsoleMailer();
    const runId = (await runSchedule(created.id, mailer))!;
    const run = await prisma().exportRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({ status: 'ready', rows: 1 });

    expect(mailer.outbox).toHaveLength(1);
    const link = /https?:\/\/\S+/.exec(mailer.outbox[0]!.text)![0];
    const u = new URL(link);
    expect(verifyExportUrl(runId, u.searchParams.get('exp'), u.searchParams.get('sig'))).toBe(true);
    const file = await anon().get(`${u.pathname}${u.search}`).expect(200);
    expect(file.text).toContain('ada@example.com');
    await anon()
      .get(`${u.pathname}?exp=${u.searchParams.get('exp')}&sig=deadbeef`)
      .expect(403);
    await anon()
      .get(`${u.pathname}?exp=1&sig=${u.searchParams.get('sig')}`)
      .expect(403);

    expect(delivered).toHaveLength(1);
    const hook = delivered[0]!;
    expect(hook.url).toBe('https://hooks.example.com/in');
    const ts = Number(hook.headers['x-clickthrough-timestamp']);
    expect(hook.headers['x-clickthrough-signature']).toBe(
      `sha256=${webhookSignature(c.workspaceId, ts, hook.body)}`,
    );
    expect(JSON.parse(hook.body)).toMatchObject({ event: 'export.ready', runId, rows: 1 });

    // Authenticated download and the runs list.
    expect((await c.get('/v1/exports/runs').expect(200)).body.runs).toHaveLength(1);
    await c.get(`/v1/exports/runs/${runId}/download`).expect(200);
    const other = await Client.signup(app, 'sch2@example.com');
    await other.get(`/v1/exports/runs/${runId}/download`).expect(404);
    await other.delete(`/v1/exports/schedules/${created.id}`).expect(404);
    await c.delete(`/v1/exports/schedules/${created.id}`).expect(204);
  });

  it('requires a plan with scheduled exports', async () => {
    const c = await Client.signup(app, 'sch3@example.com');
    await prisma().subscription.update({
      where: { workspaceId: c.workspaceId },
      data: { planId: 'starter', status: 'active' },
    });
    const res = await c
      .post('/v1/exports/schedules', {
        name: 'x',
        kind: 'sessions',
        frequency: 'daily',
        emails: ['a@example.com'],
      })
      .expect(402);
    expect(res.body.error.code).toBe('plan_required');
  });
});
