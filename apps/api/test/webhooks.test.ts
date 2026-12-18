import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import { defaultInteraction, type Interaction } from '@clickthrough/shared';
import type * as SafeFetch from '../src/lib/safe-fetch';
import { Client, makeApp, resetDb } from './helpers';
import { prisma } from '../src/lib/db';

// Outgoing HTTP is captured; each test decides how the "receiver" answers.
type Sent = { url: string; headers: Record<string, string>; body: string };
const sent: Sent[] = [];
let respond: (s: Sent) => number | Error = () => 200;
vi.mock('../src/lib/safe-fetch', async (orig) => {
  const real = await orig<typeof SafeFetch>();
  return {
    ...real,
    validateUrl: async (raw: string, ...rest: unknown[]) => {
      const { hostname: host, port } = new URL(raw);
      if (/^[\d.]+$|^\[/.test(host) || host === 'localhost' || port)
        return (real.validateUrl as (...a: unknown[]) => unknown)(raw, ...rest);
      return { url: new URL(raw), address: '203.0.113.10' };
    },
    safeRequest: async (url: string, opts: { body?: string; headers?: Record<string, string> }) => {
      const s = { url, headers: opts.headers ?? {}, body: String(opts.body) };
      sent.push(s);
      const r = respond(s);
      if (r instanceof Error) throw r;
      return {
        statusCode: r,
        body: { text: async () => `status ${r}`, dump: async () => undefined },
      };
    },
  };
});

const W = await import('../src/services/webhooks');

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  sent.length = 0;
  respond = () => 200;
  await resetDb();
});

const anon = () => supertest(app.server);
let seq = 0;
const nid = () => `wh_${Date.now().toString(36)}_${++seq}`;

async function quiz(c: Client) {
  const v = await prisma().video.create({
    data: {
      workspaceId: c.workspaceId,
      publicId: `wh${Date.now()}${++seq}`,
      title: 'Hooked video',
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
  mc.config.prompt = 'Pick one';
  mc.config.options[0]!.label = 'Alpha';
  mc.config.options[0]!.correct = true;
  await c
    .put(`/v1/videos/${v.id}/editor`, {
      version: 1,
      interactions: [mc],
      scenes: [],
      edges: [],
      settings: {},
    })
    .expect(200);
  return { v, mc };
}

async function hook(c: Client, events: string[], url = 'https://hooks.example.com/in') {
  return (await c.post('/v1/webhooks', { url, events }).expect(201)).body as {
    id: string;
    secret: string;
  };
}

/** Run every pending delivery once (what the worker does). */
async function drain() {
  const pending = await prisma().webhookDelivery.findMany({ where: { status: 'pending' } });
  for (const d of pending) await W.deliver(d.id);
  return pending.length;
}

describe('webhook endpoints', () => {
  it('creates endpoints with a one-time secret and refuses private targets', async () => {
    const c = await Client.signup(app, 'wh1@example.com');
    const h = await hook(c, ['session.completed']);
    expect(h.secret).toMatch(/^whsec_/);
    const got = (await c.get(`/v1/webhooks/${h.id}`).expect(200)).body;
    expect(got.secret).toBeUndefined();
    expect(
      JSON.stringify(await prisma().webhook.findUniqueOrThrow({ where: { id: h.id } })),
    ).not.toContain(h.secret);

    for (const url of [
      'http://127.0.0.1/x',
      'http://10.1.2.3/x',
      'http://localhost/x',
      'https://hooks.example.com:8443/x',
    ])
      await c.post('/v1/webhooks', { url, events: ['session.completed'] }).expect(400);
    await c
      .post('/v1/webhooks', { url: 'ftp://example.com/x', events: ['session.completed'] })
      .expect(400);
    await c
      .post('/v1/webhooks', { url: 'https://hooks.example.com/x', events: ['nope'] })
      .expect(400);

    const rotated = (await c.post(`/v1/webhooks/${h.id}/rotate-secret`).expect(200)).body.secret;
    expect(rotated).not.toBe(h.secret);
    const catalog = (await c.get('/v1/webhook-events').expect(200)).body.events;
    expect(catalog.map((e: { type: string }) => e.type)).toContain('response.submitted');

    const other = await Client.signup(app, 'wh1b@example.com');
    await other.get(`/v1/webhooks/${h.id}`).expect(404);
    await other.delete(`/v1/webhooks/${h.id}`).expect(404);
  });
});

describe('events and deliveries', () => {
  it('emits signed events for the viewer journey', async () => {
    const c = await Client.signup(app, 'wh2@example.com');
    const { v, mc } = await quiz(c);
    const h = await hook(c, [
      'video.published',
      'session.started',
      'response.submitted',
      'viewer.identified',
      'session.completed',
    ]);
    await hook(c, ['export.ready'], 'https://hooks.example.com/other'); // not subscribed to these

    await c.post(`/v1/videos/${v.id}/publish`).expect(200);
    const s = (await anon().post('/v1/public/sessions').send({ publicId: v.publicId }).expect(201))
      .body;
    await anon()
      .post(`/v1/public/sessions/${s.sessionId}/responses`)
      .send({
        sessionToken: s.sessionToken,
        interactionId: mc.id,
        answer: { optionIds: [mc.config.options[0]!.id] },
        timecode: 10,
      })
      .expect(200);
    await anon()
      .post(`/v1/public/sessions/${s.sessionId}/identify`)
      .send({ sessionToken: s.sessionToken, email: 'ada@example.com', name: 'Ada' })
      .expect(200);
    const complete = {
      sessionToken: s.sessionToken,
      events: [{ id: nid(), type: 'complete', ts: Date.now(), t: 100 }],
    };
    await anon().post('/v1/events').send(complete).expect(202);
    await anon()
      .post('/v1/events')
      .send({ ...complete, events: [{ id: nid(), type: 'complete', ts: Date.now(), t: 100 }] })
      .expect(202); // completing twice emits once

    expect(await drain()).toBe(5);
    expect(sent.map((x) => x.headers['x-clickthrough-event'])).toEqual([
      'video.published',
      'session.started',
      'response.submitted',
      'viewer.identified',
      'session.completed',
    ]);
    for (const x of sent) {
      expect(x.url).toBe('https://hooks.example.com/in');
      expect(W.verifySignature(h.secret, x.headers['x-clickthrough-signature']!, x.body)).toBe(
        true,
      );
      expect(W.verifySignature('whsec_wrong', x.headers['x-clickthrough-signature']!, x.body)).toBe(
        false,
      );
    }
    const resp = JSON.parse(sent[2]!.body);
    expect(resp).toMatchObject({
      type: 'response.submitted',
      data: {
        response: { label: 'Pick one', answer: 'Alpha', isCorrect: true },
        video: { id: v.id },
      },
    });
    expect(resp.id).toMatch(/^evt_/);
    expect(JSON.parse(sent[4]!.body).data.viewer.email).toBe('ada@example.com');
    expect(await prisma().webhookDelivery.count({ where: { status: 'success' } })).toBe(5);
    // A tampered body fails verification.
    expect(
      W.verifySignature(
        h.secret,
        sent[0]!.headers['x-clickthrough-signature']!,
        sent[0]!.body.replace('Hooked', 'Hacked'),
      ),
    ).toBe(false);
  });

  it('retries on a schedule, then gives up; replays keep the event id', async () => {
    const c = await Client.signup(app, 'wh3@example.com');
    const { v } = await quiz(c);
    const h = await hook(c, ['video.published']);
    respond = () => 503;
    await c.post(`/v1/videos/${v.id}/publish`).expect(200);
    const d0 = await prisma().webhookDelivery.findFirstOrThrow({ where: { webhookId: h.id } });
    const first = (await W.deliver(d0.id))!;
    expect(first).toMatchObject({
      status: 'failed',
      attempts: 1,
      responseCode: 503,
      error: 'HTTP 503',
    });
    expect(first.nextRetryAt!.getTime() - Date.now()).toBeGreaterThan(55_000);
    for (let i = 1; i < W.MAX_ATTEMPTS; i++) await W.deliver(d0.id);
    const dead = await prisma().webhookDelivery.findUniqueOrThrow({ where: { id: d0.id } });
    expect(dead).toMatchObject({ status: 'dead', attempts: W.MAX_ATTEMPTS, nextRetryAt: null });
    expect((await prisma().webhook.findUniqueOrThrow({ where: { id: h.id } })).failureStreak).toBe(
      1,
    );
    // Further attempts on a dead delivery do nothing.
    sent.length = 0;
    await W.deliver(d0.id);
    expect(sent).toHaveLength(0);

    // Replay from the log once the receiver is fixed.
    respond = () => 200;
    const log = (await c.get(`/v1/webhooks/${h.id}/deliveries?status=dead`).expect(200)).body
      .deliveries;
    expect(log).toHaveLength(1);
    const detail = (await c.get(`/v1/webhook-deliveries/${d0.id}`).expect(200)).body;
    expect(detail.responseBody).toBe('status 503');
    const { deliveryId } = (await c.post(`/v1/webhook-deliveries/${d0.id}/replay`).expect(202))
      .body;
    const replayed = (await W.deliver(deliveryId))!;
    expect(replayed).toMatchObject({ status: 'success', eventId: d0.eventId, replayOfId: d0.id });
    expect(JSON.parse(sent.at(-1)!.body).id).toBe(d0.eventId);
    expect((await prisma().webhook.findUniqueOrThrow({ where: { id: h.id } })).failureStreak).toBe(
      0,
    );
  });

  it('treats network errors as retryable and 410 Gone as unsubscribe', async () => {
    const c = await Client.signup(app, 'wh4@example.com');
    const { v } = await quiz(c);
    const h = await hook(c, ['video.published']);
    respond = () => new Error('connect ECONNREFUSED');
    await c.post(`/v1/videos/${v.id}/publish`).expect(200);
    const d = await prisma().webhookDelivery.findFirstOrThrow({ where: { webhookId: h.id } });
    expect(await W.deliver(d.id)).toMatchObject({
      status: 'failed',
      error: 'connect ECONNREFUSED',
      responseCode: null,
    });

    respond = () => 410;
    await W.deliver(d.id);
    const after = await prisma().webhook.findUniqueOrThrow({ where: { id: h.id } });
    expect(after.active).toBe(false);
    expect(after.disabledReason).toMatch(/410/);
    // Disabled endpoints get nothing new; re-enabling clears the reason.
    await c.post(`/v1/videos/${v.id}/unpublish`).expect(200);
    await c.post(`/v1/videos/${v.id}/publish`).expect(200);
    expect(await prisma().webhookDelivery.count({ where: { webhookId: h.id } })).toBe(1);
    const re = (await c.patch(`/v1/webhooks/${h.id}`, { active: true }).expect(200)).body;
    expect(re).toMatchObject({ active: true, disabledReason: null });
  });

  it('sends a test ping and lists deliveries per endpoint only', async () => {
    const c = await Client.signup(app, 'wh5@example.com');
    const h = await hook(c, ['session.completed']);
    const { deliveryId } = (await c.post(`/v1/webhooks/${h.id}/test`).expect(202)).body;
    expect(await W.deliver(deliveryId)).toMatchObject({ status: 'success', event: 'webhook.test' });
    expect(sent[0]!.headers['x-clickthrough-event']).toBe('webhook.test');
    const other = await Client.signup(app, 'wh5b@example.com');
    await other.get(`/v1/webhook-deliveries/${deliveryId}`).expect(404);
    await other.post(`/v1/webhook-deliveries/${deliveryId}/replay`).expect(404);
  });
});

describe('Zapier REST hooks', () => {
  it('subscribes, delivers flat samples and unsubscribes', async () => {
    const c = await Client.signup(app, 'zap@example.com');
    const key = (
      await c.post('/v1/api-keys', { name: 'Zapier', scopes: ['webhooks:write'] }).expect(201)
    ).body.key;
    const z = (path: string) => ({ authorization: `Bearer ${key}`, path });
    const me = await anon()
      .get('/v1/api-key')
      .set('authorization', z('').authorization)
      .expect(200);
    expect(me.body.workspace.id).toBe(c.workspaceId);

    const sample = await anon()
      .get('/v1/zapier/samples/session.completed')
      .set('authorization', `Bearer ${key}`)
      .expect(200);
    expect(sample.body[0]).toMatchObject({
      id: 'evt_sample',
      event: 'session.completed',
      video: { title: expect.any(String) },
    });
    await anon().get('/v1/zapier/samples/bogus').set('authorization', `Bearer ${key}`).expect(400);

    const sub = await anon()
      .post('/v1/zapier/hooks')
      .set('authorization', `Bearer ${key}`)
      .send({ hookUrl: 'https://hooks.zapier.com/hooks/standard/1/abc', event: 'video.published' })
      .expect(201);
    const { v } = await quiz(c);
    await c.post(`/v1/videos/${v.id}/publish`).expect(200);
    await drain();
    expect(sent[0]!.url).toBe('https://hooks.zapier.com/hooks/standard/1/abc');
    const real = await anon()
      .get('/v1/zapier/samples/video.published')
      .set('authorization', `Bearer ${key}`)
      .expect(200);
    expect(real.body[0]).toMatchObject({ event: 'video.published', video: { id: v.id } });

    // Zapier answers 410 once the Zap is deleted: the hook goes away.
    respond = () => 410;
    await c.post(`/v1/videos/${v.id}/unpublish`).expect(200);
    await c.post(`/v1/videos/${v.id}/publish`).expect(200);
    await drain();
    expect(await prisma().webhook.count({ where: { id: sub.body.id } })).toBe(0);
    await anon()
      .delete(`/v1/zapier/hooks/${sub.body.id}`)
      .set('authorization', `Bearer ${key}`)
      .expect(404);
  });
});
