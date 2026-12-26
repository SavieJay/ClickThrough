import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import { defaultInteraction, type ClickAction, type Interaction } from '@clickthrough/shared';

/** A stand-in for the author's own API, reached through the SSRF guard's operator allowlist. */
const seen: { method: string; url: string; body: string }[] = [];
const read = (req: IncomingMessage) =>
  new Promise<string>((r) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => r(s));
  });
const service = createServer(async (req, res) => {
  seen.push({ method: req.method!, url: req.url!, body: await read(req) });
  if (req.url!.startsWith('/big')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ pad: 'x'.repeat(70_000) }));
  }
  if (req.url!.startsWith('/fail')) {
    res.writeHead(500);
    return res.end('oops');
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ data: { tier: 'gold', seats: 12, tags: ['a', 'b'] } }));
});
await new Promise<void>((r) => service.listen(0, '127.0.0.1', r));
const port = (service.address() as AddressInfo).port;
process.env.SSRF_ALLOWED_HOSTS = `127.0.0.1:${port}`;

const { Client, makeApp, resetDb } = await import('./helpers');
const { prisma } = await import('../src/lib/db');
const { requestBody, requestUrl } = await import('../src/services/button-actions');

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  await app.close();
  service.close();
});
beforeEach(async () => {
  seen.length = 0;
  await resetDb();
});

const anon = () => supertest(app.server);
let seq = 0;
const nid = () => `bt_${Date.now().toString(36)}_${++seq}`;

function button(action: ClickAction, extra: Record<string, unknown> = {}) {
  const b = defaultInteraction('button', 5, nid) as Interaction<'button'>;
  b.config = { ...b.config, label: 'Book a call', action, ...extra } as typeof b.config;
  return b;
}

async function video(c: InstanceType<typeof Client>, interactions: Interaction[], publish = true) {
  const v = await prisma().video.create({
    data: {
      workspaceId: c.workspaceId,
      publicId: `bt${Date.now()}${++seq}`,
      title: 'Sales demo',
      sourceType: 'url',
      sourceUrl: 'https://cdn.example.com/a.m3u8',
      status: 'ready',
      durationSec: 100,
      hlsManifestUrl: 'hls/master.m3u8',
    },
  });
  await c
    .put(`/v1/videos/${v.id}/editor`, {
      version: 1,
      interactions,
      scenes: [],
      edges: [],
      settings: {},
    })
    .expect(200);
  if (publish) await c.post(`/v1/videos/${v.id}/publish`).expect(200);
  return v;
}

async function start(publicId: string) {
  const r = await anon().post('/v1/public/sessions').send({ publicId }).expect(201);
  return r.body as { sessionId: string; sessionToken: string };
}

describe('button answers', () => {
  it('stores feedback and a captured lead as one response and identifies the viewer', async () => {
    const c = await Client.signup(app, 'btn1@example.com');
    const fb = button({ type: 'feedback', prompt: 'What did you think?' }, { captureLead: true });
    const plain = button({ type: 'none' });
    const v = await video(c, [fb, plain]);
    const s = await start(v.publicId);
    const answer = (interactionId: string, a: object) =>
      anon()
        .post(`/v1/public/sessions/${s.sessionId}/responses`)
        .send({ sessionToken: s.sessionToken, interactionId, answer: a });

    const lead = await answer(fb.id, { lead: { name: 'Ada Lovelace', email: 'Ada@Example.com' } });
    expect(lead.status).toBe(200);
    expect(lead.body.viewer).toMatchObject({ email: 'ada@example.com', name: 'Ada Lovelace' });
    await answer(fb.id, { feedback: 'Very clear, thanks' }).expect(200);
    const rows = await prisma().response.findMany({ where: { sessionId: s.sessionId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.answer).toMatchObject({
      feedback: 'Very clear, thanks',
      lead: { email: 'Ada@Example.com' },
    });
    const session = await prisma().viewSession.findUniqueOrThrow({ where: { id: s.sessionId } });
    expect(session.viewerId).not.toBeNull();

    // A button without a feedback action or lead capture accepts neither.
    await answer(plain.id, { feedback: 'hi' }).expect(400);
    await answer(plain.id, { lead: { email: 'x@example.com' } }).expect(400);
  });
});

describe('API request action', () => {
  it('calls the stored URL from the server and returns only the mapped fields', async () => {
    const c = await Client.signup(app, 'btn2@example.com');
    const get = button({
      type: 'api',
      method: 'GET',
      url: `http://127.0.0.1:${port}/lookup?key=SECRET&email={{var.email}}`,
      save: [
        { path: 'data.tier', variable: 'tier' },
        { path: 'data.tags', variable: 'tags' },
        { path: 'data.missing', variable: 'nothing' },
      ],
    });
    const post = button({
      type: 'api',
      method: 'POST',
      url: `http://127.0.0.1:${port}/score`,
      body: '{"name":"{{var.name}}","fixed":1}',
      save: [{ path: 'data.seats', variable: 'seats' }],
    });
    const broken = button({
      type: 'api',
      method: 'GET',
      url: `http://127.0.0.1:${port}/fail`,
      save: [],
    });
    const big = button({
      type: 'api',
      method: 'GET',
      url: `http://127.0.0.1:${port}/big`,
      save: [],
    });
    const other = button({ type: 'none' });
    const v = await video(c, [get, post, broken, big, other]);

    // The player never sees the URL or body.
    const manifest = await anon().get(`/v1/public/videos/${v.publicId}`).expect(200);
    expect(JSON.stringify(manifest.body)).not.toContain('SECRET');
    expect(JSON.stringify(manifest.body)).not.toContain('/score');

    const s = await start(v.publicId);
    const call = (id: string, variables: object) =>
      anon()
        .post(`/v1/public/sessions/${s.sessionId}/interactions/${id}/request`)
        .send({ sessionToken: s.sessionToken, variables });

    const r = await call(get.id, { email: 'a b&c@example.com' }).expect(200);
    expect(r.body.values).toEqual({ tier: 'gold', tags: '["a","b"]', nothing: '' });
    expect(seen[0]!.url).toBe('/lookup?key=SECRET&email=a%20b%26c%40example.com');

    await call(post.id, { name: 'Ada "the first"' }).expect(200);
    expect(seen[1]!.method).toBe('POST');
    expect(JSON.parse(seen[1]!.body)).toEqual({ name: 'Ada "the first"', fixed: 1 });

    expect((await call(broken.id, {})).status).toBe(502);
    expect((await call(big.id, {})).body.error.code).toBe('response_too_large');
    await call(other.id, {}).expect(404);
    await anon()
      .post(`/v1/public/sessions/${s.sessionId}/interactions/${get.id}/request`)
      .send({ sessionToken: 'forged', variables: {} })
      .expect(403);
  });

  it('keeps viewer values out of the host and out of JSON syntax', () => {
    expect(() =>
      requestUrl({ url: 'https://api.example.com/{{var.p}}' }, { p: '..%2F@evil.com' }),
    ).not.toThrow();
    expect(
      new URL(requestUrl({ url: 'https://api.example.com/x/{{var.p}}' }, { p: '@evil.com/' })).host,
    ).toBe('api.example.com');
    expect(requestBody({ body: '{"a":"{{var.x}}"}' }, { x: '","admin":true,"b":"' })).toBe(
      '{"a":"\\",\\"admin\\":true,\\"b\\":\\""}',
    );
    expect(() => requestBody({ body: '{"a":{{var.x}}}' }, { x: '1}' })).toThrow(/valid JSON/);
  });
});

describe('certificate and video buttons', () => {
  it('gives a certificate from a certificate button before the video is finished', async () => {
    const c = await Client.signup(app, 'btn3@example.com');
    const cert = button({ type: 'certificate' });
    const other = button({ type: 'none' });
    const v = await video(c, [cert, other]);
    const s = await start(v.publicId);
    const url = (q: string) =>
      `/v1/public/sessions/${s.sessionId}/certificate?token=${encodeURIComponent(s.sessionToken)}${q}`;
    // The end-of-video certificate is off and the video unfinished…
    await anon().get(url('')).expect(404);
    // …but the button gives one.
    const pdf = await anon()
      .get(url(`&via=${cert.id}`))
      .expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    await anon()
      .get(url(`&via=${other.id}`))
      .expect(404);
  });

  it('links to another published video in the workspace and refuses unknown videos', async () => {
    const c = await Client.signup(app, 'btn4@example.com');
    const target = await video(c, []);
    const draft = await video(c, [], false);
    const go = button({ type: 'switch_video', videoId: target.id, time: 12 });
    const toDraft = button({ type: 'switch_video', videoId: draft.id, time: 0 });
    const v = await video(c, [go, toDraft]);
    const m = await anon().get(`/v1/public/videos/${v.publicId}`).expect(200);
    const actions = Object.fromEntries(
      (m.body.interactions as Interaction<'button'>[]).map((i) => [i.id, i.config.action]),
    );
    expect(actions[go.id]).toMatchObject({ publicId: target.publicId, time: 12 });
    expect(actions[toDraft.id]).not.toHaveProperty('publicId');

    const other = await Client.signup(app, 'btn5@example.com');
    const foreign = await video(other, []);
    const bad = await c
      .put(`/v1/videos/${v.id}/editor`, {
        version: 2,
        interactions: [button({ type: 'switch_video', videoId: foreign.id, time: 0 })],
        scenes: [],
        edges: [],
        settings: {},
      })
      .expect(400);
    expect(JSON.stringify(bad.body)).toContain('Unknown video');
  });
});

describe('button clicks to webhooks', () => {
  it('sends button.clicked only for buttons that ask for it, once per click', async () => {
    const c = await Client.signup(app, 'btn6@example.com');
    // Created directly: this file keeps the real SSRF guard, and the hook's host doesn't resolve.
    const { sealSecret } = await import('../src/services/webhooks');
    await prisma().webhook.create({
      data: {
        workspaceId: c.workspaceId,
        url: 'https://hooks.example.com/clicks',
        events: ['button.clicked'],
        secretEnc: sealSecret('whsec_test'),
      },
    });
    const on = button({ type: 'none' }, { integrations: { webhooks: true } });
    const legacy = button({ type: 'webhook', event: 'button.clicked' });
    const off = button({ type: 'none' });
    const v = await video(c, [on, legacy, off]);
    const s = await start(v.publicId);
    const click = (interactionId: string, id: string) => ({
      id,
      type: 'click',
      ts: Date.now(),
      t: 7.5,
      data: { interactionId, type: 'button', action: 'none' },
    });
    const batch = {
      sessionToken: s.sessionToken,
      events: [
        click(on.id, 'clk_on_000001'),
        click(legacy.id, 'clk_legacy_01'),
        click(off.id, 'clk_off_00001'),
      ],
    };
    await anon().post('/v1/events').send(batch).expect(202);
    await anon().post('/v1/events').send(batch).expect(202); // a retry
    const deliveries = await prisma().webhookDelivery.findMany({
      where: { workspaceId: c.workspaceId, event: 'button.clicked' },
    });
    expect(deliveries).toHaveLength(2);
    const payloads = deliveries.map(
      (d) => (d.payload as { data: { click: { interactionId: string } } }).data.click,
    );
    expect(payloads.map((p) => p.interactionId).sort()).toEqual([on.id, legacy.id].sort());
    expect(payloads.find((p) => p.interactionId === on.id)).toMatchObject({
      label: 'Book a call',
      timecode: 7.5,
    });
  });
});
