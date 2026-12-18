import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import { defaultInteraction, type Interaction } from '@clickthrough/shared';
import { Client, makeApp, resetDb } from './helpers';
import { prisma } from '../src/lib/db';

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(resetDb);

let seq = 0;
const nid = () => `pb_${Date.now().toString(36)}_${++seq}`;
const anon = () => supertest(app.server);

/** A published video with a graded MC question, a free-text question and a lead form. */
async function publishedQuiz(c: Client, settings: Record<string, unknown> = {}) {
  const v = await prisma().video.create({
    data: {
      workspaceId: c.workspaceId,
      publicId: `pub${Date.now()}${++seq}`,
      title: 'Safety basics',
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
  mc.config.points = 10;
  mc.config.retryLimit = 1;
  mc.config.showCorrectAnswer = true;
  mc.config.feedbackCorrect = 'Nice!';
  mc.config.options[0]!.correct = true;
  mc.config.options[1]!.feedback = 'Not quite.';
  const ft = defaultInteraction('question.free_text', 20, nid) as Interaction<'question.free_text'>;
  ft.config.points = 10;
  ft.config.acceptedAnswers = ['Helmet'];
  const form = defaultInteraction('form', 30, nid) as Interaction<'form'>;
  form.config.fields.push({
    id: 'company',
    type: 'text',
    label: 'Company',
    required: false,
    attribute: 'company',
  });
  form.config.consent = { required: true, label: 'OK to contact me' };
  await c
    .put(`/v1/videos/${v.id}/editor`, {
      version: 1,
      interactions: [mc, ft, form],
      scenes: [],
      edges: [],
      settings: { passingScore: 50, certificate: { enabled: true }, ...settings },
    })
    .expect(200);
  await c.post(`/v1/videos/${v.id}/publish`).expect(200);
  return { v, mc, ft, form };
}

async function start(publicIdValue: string, extra: object = {}) {
  const res = await anon()
    .post('/v1/public/sessions')
    .send({
      publicId: publicIdValue,
      params: { utm_source: 'mail', ct_first_name: 'Ada' },
      ...extra,
    })
    .expect(201);
  return res.body as { sessionId: string; sessionToken: string };
}

describe('public manifest', () => {
  it('serves published videos without answer keys and hides unpublished ones', async () => {
    const c = await Client.signup(app, 'pm@example.com');
    const { v, mc, ft } = await publishedQuiz(c);
    const m = (await anon().get(`/v1/public/videos/${v.publicId}`).expect(200)).body;
    expect(m.video).toMatchObject({ title: 'Safety basics', publicId: v.publicId });
    expect(m.video.playback).toMatchObject({ kind: 'hls' });
    const q = m.interactions.find((i: Interaction) => i.id === mc.id);
    expect(q.config.options.some((o: { correct?: boolean }) => 'correct' in o)).toBe(false);
    expect(q.config.feedbackCorrect).toBeUndefined();
    expect(m.interactions.find((i: Interaction) => i.id === ft.id).config.acceptedAnswers).toEqual(
      [],
    );
    expect(JSON.stringify(m)).not.toContain('Helmet');
    expect(m.settings.domainWhitelist).toBeUndefined();

    await c.post(`/v1/videos/${v.id}/unpublish`).expect(200);
    await anon().get(`/v1/public/videos/${v.publicId}`).expect(404);
    await anon().post('/v1/public/sessions').send({ publicId: v.publicId }).expect(404);
  });

  it('enforces passwords, expiry, link identity and exposes the embed policy', async () => {
    const c = await Client.signup(app, 'pw@example.com');
    const { v } = await publishedQuiz(c, { domainWhitelist: ['example.com'] });
    await c.put(`/v1/videos/${v.id}/password`, { password: 'open-sesame' }).expect(200);
    const locked = await anon().get(`/v1/public/videos/${v.publicId}`).expect(401);
    expect(locked.body.error.code).toBe('password_required');
    await anon()
      .post(`/v1/public/videos/${v.publicId}/unlock`)
      .send({ password: 'nope' })
      .expect(401);
    const { accessToken } = (
      await anon()
        .post(`/v1/public/videos/${v.publicId}/unlock`)
        .send({ password: 'open-sesame' })
        .expect(200)
    ).body;
    await anon().get(`/v1/public/videos/${v.publicId}?at=${accessToken}`).expect(200);
    await anon().post('/v1/public/sessions').send({ publicId: v.publicId }).expect(401);
    await anon()
      .post('/v1/public/sessions')
      .send({ publicId: v.publicId, accessToken })
      .expect(201);

    const policy = (await anon().get(`/v1/public/videos/${v.publicId}/embed-policy`).expect(200))
      .body;
    expect(policy.frameAncestors).toEqual(['example.com']);

    await prisma().video.update({
      where: { id: v.id },
      data: { settings: { ...(v.settings as object), expiresAt: '2020-01-01T00:00:00.000Z' } },
    });
    expect((await anon().get(`/v1/public/videos/${v.publicId}`).expect(410)).body.error.code).toBe(
      'expired',
    );
  });

  it('identifies viewers from personalized links and requires them when configured', async () => {
    const c = await Client.signup(app, 'pl@example.com');
    const { v } = await publishedQuiz(c, { requireIdentity: 'link', maxAttempts: 1 });
    const csv = (
      await c
        .post(`/v1/videos/${v.id}/personalized-links`, {
          csv: 'email,name,company\nada@acme.test,Ada Lovelace,Acme\n',
        })
        .expect(200)
    ).text;
    const vt = new URL(csv.trim().split('\n')[1]!.split(',').pop()!).searchParams.get('vt')!;
    await anon().get(`/v1/public/videos/${v.publicId}`).expect(403);
    const m = (
      await anon()
        .get(`/v1/public/videos/${v.publicId}?vt=${encodeURIComponent(vt)}`)
        .expect(200)
    ).body;
    expect(m.viewer).toMatchObject({
      name: 'Ada Lovelace',
      email: 'ada@acme.test',
      attributes: { company: 'Acme' },
    });
    await anon()
      .get(`/v1/public/videos/${v.publicId}?vt=${encodeURIComponent(vt)}x`)
      .expect(403);

    const s = await start(v.publicId, { viewerToken: vt });
    await anon()
      .post('/v1/events')
      .send({
        sessionToken: s.sessionToken,
        events: [{ id: nid(), type: 'complete', ts: Date.now(), t: 100 }],
      })
      .expect(202);
    const again = await anon()
      .post('/v1/public/sessions')
      .send({ publicId: v.publicId, viewerToken: vt })
      .expect(403);
    expect(again.body.error.code).toBe('attempts_exhausted');
  });
});

describe('sessions, events and responses', () => {
  it('ingests events idempotently and aggregates progress', async () => {
    const c = await Client.signup(app, 'ev@example.com');
    const { v } = await publishedQuiz(c);
    const s = await start(v.publicId);
    const session0 = await prisma().viewSession.findUniqueOrThrow({ where: { id: s.sessionId } });
    expect(session0.utm).toEqual({ utm_source: 'mail' });

    const events = [
      { id: nid(), type: 'view.started', ts: Date.now(), t: 0 },
      { id: nid(), type: 'heartbeat', ts: Date.now(), t: 5, data: { watched: 5 } },
      { id: nid(), type: 'heartbeat', ts: Date.now(), t: 40, data: { watched: 500 } }, // capped
    ];
    const r1 = await anon()
      .post('/v1/events')
      .send({ sessionToken: s.sessionToken, events })
      .expect(202);
    expect(r1.body).toEqual({ accepted: 3, duplicates: 0 });
    // sendBeacon-style text/plain retry of the same batch is a no-op.
    const r2 = await anon()
      .post('/v1/events')
      .set('content-type', 'text/plain;charset=UTF-8')
      .send(JSON.stringify({ sessionToken: s.sessionToken, events }))
      .expect(202);
    expect(r2.body).toEqual({ accepted: 0, duplicates: 3 });
    const session = await prisma().viewSession.findUniqueOrThrow({ where: { id: s.sessionId } });
    expect(session.watchedSeconds).toBe(20);
    expect(session.maxProgressPct).toBe(40);
    expect(await prisma().event.count({ where: { sessionId: s.sessionId } })).toBe(3);

    await anon()
      .post('/v1/events')
      .send({ sessionToken: `${s.sessionId}.forged`, events })
      .expect(403);
    await anon()
      .post('/v1/events')
      .send({ sessionToken: s.sessionToken, events: [{ id: nid(), type: 'hack', ts: Date.now() }] })
      .expect(400);
  });

  it('grades answers on the server, limits attempts and scores the session', async () => {
    const c = await Client.signup(app, 'gr@example.com');
    const { v, mc, ft } = await publishedQuiz(c);
    const s = await start(v.publicId);
    const url = `/v1/public/sessions/${s.sessionId}/responses`;
    const [right, wrong] = mc.config.options.map((o) => o.id);

    const miss = (
      await anon()
        .post(url)
        .send({
          sessionToken: s.sessionToken,
          interactionId: mc.id,
          answer: { optionIds: [wrong] },
          timecode: 10,
        })
        .expect(200)
    ).body;
    expect(miss).toMatchObject({
      isCorrect: false,
      feedback: 'Not quite.',
      attemptsLeft: 1,
      correctAnswer: null,
    });
    const hit = (
      await anon()
        .post(url)
        .send({
          sessionToken: s.sessionToken,
          interactionId: mc.id,
          answer: { optionIds: [right] },
        })
        .expect(200)
    ).body;
    expect(hit).toMatchObject({
      isCorrect: true,
      feedback: 'Nice!',
      attemptsLeft: 0,
      correctAnswer: { optionIds: [right] },
    });
    await anon()
      .post(url)
      .send({ sessionToken: s.sessionToken, interactionId: mc.id, answer: { optionIds: [right] } })
      .expect(409);
    await anon()
      .post(url)
      .send({
        sessionToken: s.sessionToken,
        interactionId: mc.id,
        answer: { optionIds: ['bogus'] },
      })
      .expect(409);

    const ftRes = (
      await anon()
        .post(url)
        .send({ sessionToken: s.sessionToken, interactionId: ft.id, answer: { text: '  helmet ' } })
        .expect(200)
    ).body;
    expect(ftRes.isCorrect).toBe(true);
    expect(ftRes.session).toMatchObject({ score: 20, maxScore: 20, percent: 100, passed: true });

    // Another session's token can't answer for this session.
    const other = await start(v.publicId);
    await anon()
      .post(url)
      .send({ sessionToken: other.sessionToken, interactionId: ft.id, answer: { text: 'x' } })
      .expect(403);
  });

  it('captures leads from forms, merging into an existing viewer by email', async () => {
    const c = await Client.signup(app, 'lead@example.com');
    const { v, form } = await publishedQuiz(c);
    const existing = await prisma().viewer.create({
      data: { workspaceId: c.workspaceId, email: 'grace@navy.test', attributes: { tier: 'gold' } },
    });
    const s = await start(v.publicId);
    const url = `/v1/public/sessions/${s.sessionId}/responses`;
    const fields = { name: 'Grace Hopper', email: 'Grace@Navy.test', company: 'Navy' };
    const noConsent = await anon()
      .post(url)
      .send({ sessionToken: s.sessionToken, interactionId: form.id, answer: { fields } })
      .expect(400);
    expect(noConsent.body.error.message).toMatch(/accept/);
    await anon()
      .post(url)
      .send({
        sessionToken: s.sessionToken,
        interactionId: form.id,
        answer: { fields: { ...fields, email: 'nope' }, consent: true },
      })
      .expect(400);
    const ok = (
      await anon()
        .post(url)
        .send({
          sessionToken: s.sessionToken,
          interactionId: form.id,
          answer: { fields, consent: true },
        })
        .expect(200)
    ).body;
    expect(ok.viewer).toMatchObject({
      id: existing.id,
      name: 'Grace Hopper',
      email: 'grace@navy.test',
      attributes: { tier: 'gold', company: 'Navy', consent: true },
    });
    const session = await prisma().viewSession.findUniqueOrThrow({ where: { id: s.sessionId } });
    expect(session.viewerId).toBe(existing.id);
  });

  it('stores recordings with type checks and issues a certificate after passing', async () => {
    const c = await Client.signup(app, 'rec@example.com');
    const { v, mc } = await publishedQuiz(c);
    const audio = defaultInteraction('question.audio', 40, nid);
    const doc = (await c.get(`/v1/videos/${v.id}/editor`).expect(200)).body;
    await c
      .put(`/v1/videos/${v.id}/editor`, { ...doc, interactions: [...doc.interactions, audio] })
      .expect(200);
    const s = await start(v.publicId);
    const rec = `/v1/public/sessions/${s.sessionId}/recordings?token=${encodeURIComponent(s.sessionToken)}&interactionId=${audio.id}`;
    const webm = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 1)]);
    await anon()
      .post(rec)
      .set('content-type', 'audio/webm')
      .send(Buffer.from('not a webm file at all'))
      .expect(400);
    const { fileKey } = (
      await anon().post(rec).set('content-type', 'audio/webm').send(webm).expect(201)
    ).body;
    expect(fileKey).toMatch(new RegExp(`^recordings/${c.workspaceId}/${s.sessionId}/`));
    const url = `/v1/public/sessions/${s.sessionId}/responses`;
    await anon()
      .post(url)
      .send({
        sessionToken: s.sessionToken,
        interactionId: audio.id,
        answer: { fileKey: 'recordings/other/x.webm' },
      })
      .expect(400);
    await anon()
      .post(url)
      .send({ sessionToken: s.sessionToken, interactionId: audio.id, answer: { fileKey } })
      .expect(200);

    const cert = `/v1/public/sessions/${s.sessionId}/certificate?token=${encodeURIComponent(s.sessionToken)}`;
    await anon().get(cert).expect(403); // not completed
    await anon()
      .post(url)
      .send({
        sessionToken: s.sessionToken,
        interactionId: mc.id,
        answer: { optionIds: [mc.config.options[0]!.id] },
      })
      .expect(200);
    await anon()
      .post('/v1/events')
      .send({
        sessionToken: s.sessionToken,
        events: [{ id: nid(), type: 'complete', ts: Date.now(), t: 100 }],
      })
      .expect(202);
    const pdf = await anon()
      .get(cert)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (d: Buffer) => chunks.push(d));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    const text = (pdf.body as Buffer).toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('Certificate of Completion');
    expect(text).toContain('Safety basics');
  });
});
