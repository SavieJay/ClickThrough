import type * as IntegrationsModule from '../src/services/integrations';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import { defaultInteraction, type Interaction } from '@clickthrough/shared';

/** A small stand-in for the HubSpot API that records every call. */
interface Call {
  method: string;
  path: string;
  auth: string;
  body: Record<string, unknown>;
}
const calls: Call[] = [];
const props = new Set<string>();
let override:
  ((c: Call) => { status: number; body?: object; headers?: Record<string, string> } | null) | null =
  null;
const GOOD = 'pat-na1-good-token-0001';

const read = (req: IncomingMessage) =>
  new Promise<string>((r) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => r(s));
  });
const fake = createServer(async (req, res) => {
  const c: Call = {
    method: req.method!,
    path: req.url!,
    auth: req.headers.authorization ?? '',
    body: JSON.parse((await read(req)) || '{}'),
  };
  calls.push(c);
  const send = (status: number, body: object = {}, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
  const o = override?.(c);
  if (o) return send(o.status, o.body, o.headers);
  if (c.auth !== `Bearer ${GOOD}`)
    return send(401, { message: 'Authentication credentials not found.' });
  if (c.path === '/account-info/v3/details') return send(200, { portalId: 4242 });
  if (c.path === '/crm/v3/properties/contacts') {
    const name = String(c.body.name);
    if (props.has(name)) return send(409, { message: 'Property already exists' });
    props.add(name);
    return send(201, { name });
  }
  if (c.path === '/crm/v3/objects/contacts/batch/upsert')
    return send(200, { results: [{ id: '501' }] });
  if (c.path === '/crm/v3/objects/notes') return send(201, { id: '9001' });
  send(404, { message: 'nope' });
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
process.env.HUBSPOT_API_BASE = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

const { Client, makeApp, resetDb } = await import('./helpers');
const { prisma } = await import('../src/lib/db');
const { queue, QUEUES } = await import('../src/lib/queue');
const { processIntegrationJob } = await import('../src/services/integrations');
type IntegrationJob = IntegrationsModule.IntegrationJob;

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  await app.close();
  fake.close();
});
beforeEach(async () => {
  calls.length = 0;
  props.clear();
  override = null;
  await resetDb();
  await queue(QUEUES.integrations).obliterate({ force: true });
});

const anon = () => supertest(app.server);
let seq = 0;
const nid = () => `in_${Date.now().toString(36)}_${++seq}`;

/** Run queued integration jobs for one workspace, as the worker would. */
async function drain(workspaceId: string) {
  const jobs = await queue(QUEUES.integrations).getJobs(['waiting', 'delayed', 'prioritized']);
  const results = [];
  for (const j of jobs.reverse()) {
    const data = j.data as IntegrationJob;
    if (data.workspaceId !== workspaceId) continue;
    results.push(
      await processIntegrationJob(data).catch((e: Error) => ({
        status: 'error',
        detail: e.message,
      })),
    );
    await j.remove();
  }
  return results;
}

function connect(c: InstanceType<typeof Client>, config: object = {}) {
  return c.put('/v1/integrations/hubspot', { credentials: { accessToken: GOOD }, config });
}

async function formVideo(c: InstanceType<typeof Client>) {
  const v = await prisma().video.create({
    data: {
      workspaceId: c.workspaceId,
      publicId: `in${Date.now()}${++seq}`,
      title: 'Product tour',
      sourceType: 'url',
      sourceUrl: 'https://cdn.example.com/a.m3u8',
      status: 'ready',
      durationSec: 100,
      hlsManifestUrl: 'hls/master.m3u8',
    },
  });
  const form = defaultInteraction('form', 5, nid) as Interaction<'form'>;
  form.config.fields.push({
    id: 'co',
    type: 'text',
    label: 'Company',
    required: false,
    attribute: 'company',
  });
  await c
    .put(`/v1/videos/${v.id}/editor`, {
      version: 1,
      interactions: [form],
      scenes: [],
      edges: [],
      settings: {},
    })
    .expect(200);
  await c.post(`/v1/videos/${v.id}/publish`).expect(200);
  return { v, form };
}

describe('integrations catalogue and connection', () => {
  it('lists providers, refuses scaffolds and bad tokens, stores credentials encrypted', async () => {
    const c = await Client.signup(app, 'int1@example.com');
    const list = (await c.get('/v1/integrations').expect(200)).body.integrations;
    expect(list.map((p: { id: string }) => p.id)).toEqual(
      expect.arrayContaining(['hubspot', 'zapier', 'salesforce', 'slack']),
    );
    expect(list.find((p: { id: string }) => p.id === 'slack').status).toBe('coming_soon');

    expect(
      (await c.put('/v1/integrations/slack', { credentials: {} }).expect(501)).body.error.code,
    ).toBe('not_implemented');
    await c.put('/v1/integrations/zapier', {}).expect(501);
    await c.put('/v1/integrations/nope', {}).expect(404);
    await c.put('/v1/integrations/hubspot', { credentials: {} }).expect(400);

    const bad = await c
      .put('/v1/integrations/hubspot', { credentials: { accessToken: 'pat-na1-wrong-token' } })
      .expect(400);
    expect(bad.body.error.message).toMatch(/rejected the access token/);
    expect(await prisma().integration.count()).toBe(0);

    const ok = (await connect(c, { fieldMap: { company: 'company' } }).expect(200)).body;
    expect(ok).toMatchObject({
      provider: 'hubspot',
      status: 'connected',
      account: 'HubSpot portal 4242',
    });
    expect(ok.config.fieldMap).toEqual({ company: 'company' });
    expect(JSON.stringify(ok)).not.toContain(GOOD);
    const row = await prisma().integration.findFirstOrThrow();
    expect(row.credentialsEnc).toBeTruthy();
    expect(JSON.stringify(row)).not.toContain(GOOD);
    expect([...props]).toContain('clickthrough_last_video');

    // Reconnecting tolerates existing properties; updating settings keeps the token.
    await connect(c).expect(200);
    calls.length = 0;
    const upd = (
      await c.put('/v1/integrations/hubspot', { config: { createNotes: false } }).expect(200)
    ).body;
    expect(upd.config.createNotes).toBe(false);
    expect(upd.account).toBe('HubSpot portal 4242');
    expect(calls).toHaveLength(0);
    await c
      .put('/v1/integrations/hubspot', { config: { fieldMap: { company: 'Not Valid' } } })
      .expect(400);

    // Only admins, never API keys, and nothing leaks across workspaces.
    const key = (
      await c.post('/v1/api-keys', { name: 'k', scopes: ['webhooks:write'] }).expect(201)
    ).body.key;
    await supertest(app.server)
      .get('/v1/integrations')
      .set('authorization', `Bearer ${key}`)
      .expect(403);
    const other = await Client.signup(app, 'int1b@example.com');
    const theirs = (await other.get('/v1/integrations').expect(200)).body.integrations;
    expect(theirs.find((p: { id: string }) => p.id === 'hubspot').connection).toBeNull();
    await other.delete('/v1/integrations/hubspot').expect(404);

    await c.patch('/v1/integrations/hubspot', { active: false }).expect(200);
    await c.delete('/v1/integrations/hubspot').expect(204);
    expect(await prisma().integration.count()).toBe(0);
  });
});

describe('HubSpot sync', () => {
  it('upserts the contact through the viewer journey and notes the completion', async () => {
    const c = await Client.signup(app, 'int2@example.com');
    await connect(c, { fieldMap: { company: 'company' } }).expect(200);
    const { v, form } = await formVideo(c);
    calls.length = 0;

    const s = (await anon().post('/v1/public/sessions').send({ publicId: v.publicId }).expect(201))
      .body;
    await anon()
      .post(`/v1/public/sessions/${s.sessionId}/responses`)
      .send({
        sessionToken: s.sessionToken,
        interactionId: form.id,
        answer: {
          fields: { name: 'Ada Lovelace', email: 'Ada@Example.com', co: 'Analytical Ltd' },
        },
        timecode: 5,
      })
      .expect(200);
    const done = {
      sessionToken: s.sessionToken,
      events: [{ id: nid(), type: 'complete', ts: Date.now(), t: 100 }],
    };
    await anon().post('/v1/events').send(done).expect(202);

    const results = await drain(c.workspaceId);
    // Only the events HubSpot syncs are queued: viewer.identified, the form and the completion.
    expect(results.map((r) => r.status)).toEqual(['success', 'success', 'success']);

    const upserts = calls.filter((x) => x.path === '/crm/v3/objects/contacts/batch/upsert');
    expect(upserts).toHaveLength(3);
    const input = (
      upserts.at(-1)!.body.inputs as {
        idProperty: string;
        id: string;
        properties: Record<string, string>;
      }[]
    )[0]!;
    expect(input).toMatchObject({ idProperty: 'email', id: 'ada@example.com' });
    expect(input.properties).toMatchObject({
      email: 'ada@example.com',
      firstname: 'Ada',
      lastname: 'Lovelace',
      company: 'Analytical Ltd',
      clickthrough_last_video: 'Product tour',
      clickthrough_last_progress: '100',
    });
    const notes = calls.filter((x) => x.path === '/crm/v3/objects/notes');
    expect(notes).toHaveLength(1);
    expect(JSON.stringify(notes[0]!.body)).toContain('"associationTypeId":202');
    expect(String((notes[0]!.body.properties as Record<string, string>).hs_note_body)).toContain(
      'Product tour',
    );

    const logs = (await c.get('/v1/integrations/hubspot/logs').expect(200)).body.logs;
    expect(logs).toHaveLength(3);
    const row = await prisma().integration.findFirstOrThrow({
      where: { workspaceId: c.workspaceId },
    });
    expect(row.lastSyncAt).not.toBeNull();
    const other = await Client.signup(app, 'int2b@example.com');
    expect((await other.get('/v1/integrations/hubspot/logs').expect(200)).body.logs).toEqual([]);
  });

  it('notes button clicks for buttons that ask for HubSpot, after capturing the lead', async () => {
    const c = await Client.signup(app, 'int4@example.com');
    await connect(c, { events: ['session.completed'] }).expect(200);
    const v = await prisma().video.create({
      data: {
        workspaceId: c.workspaceId,
        publicId: `in${Date.now()}${++seq}`,
        title: 'Pricing walkthrough',
        sourceType: 'url',
        sourceUrl: 'https://cdn.example.com/a.m3u8',
        status: 'ready',
        durationSec: 100,
        hlsManifestUrl: 'hls/master.m3u8',
      },
    });
    const mk = (hubspot: boolean) => {
      const b = defaultInteraction('button', 5, nid) as Interaction<'button'>;
      b.config = {
        ...b.config,
        label: hubspot ? 'Book a call' : 'Not synced',
        captureLead: true,
        integrations: { hubspot, clickfunnels: false, webhooks: false },
      };
      return b;
    };
    const [on, off] = [mk(true), mk(false)];
    await c
      .put(`/v1/videos/${v.id}/editor`, {
        version: 1,
        interactions: [on, off],
        scenes: [],
        edges: [],
        settings: {},
      })
      .expect(200);
    await c.post(`/v1/videos/${v.id}/publish`).expect(200);
    calls.length = 0;
    const s = (await anon().post('/v1/public/sessions').send({ publicId: v.publicId }).expect(201))
      .body;
    await anon()
      .post(`/v1/public/sessions/${s.sessionId}/responses`)
      .send({
        sessionToken: s.sessionToken,
        interactionId: on.id,
        answer: { lead: { name: 'Grace Hopper', email: 'grace@example.com' } },
      })
      .expect(200);
    const click = (b: Interaction) => ({
      id: nid(),
      type: 'click',
      ts: Date.now(),
      t: 65,
      data: { interactionId: b.id, type: 'button', action: 'link' },
    });
    await anon()
      .post('/v1/events')
      .send({ sessionToken: s.sessionToken, events: [click(on), click(off)] })
      .expect(202);

    // Only the HubSpot button's click is queued (the workspace syncs completions only).
    const results = await drain(c.workspaceId);
    expect(results.map((r) => r.status)).toEqual(['success']);
    const notes = calls.filter((x) => x.path === '/crm/v3/objects/notes');
    expect(notes).toHaveLength(1);
    const body = String((notes[0]!.body.properties as Record<string, string>).hs_note_body);
    expect(body).toContain('Clicked <b>Book a call</b> in <b>Pricing walkthrough</b> at 1:05.');
    const upsert = calls.find((x) => x.path === '/crm/v3/objects/contacts/batch/upsert')!;
    expect(JSON.stringify(upsert.body)).toContain('grace@example.com');
  });

  it('waits out short rate limits, flags revoked tokens and skips anonymous viewers', async () => {
    const c = await Client.signup(app, 'int3@example.com');
    await connect(c).expect(200);
    const integration = await prisma().integration.findFirstOrThrow({
      where: { workspaceId: c.workspaceId },
    });
    const job = (data: Record<string, unknown>, type = 'viewer.identified'): IntegrationJob => ({
      integrationId: integration.id,
      workspaceId: c.workspaceId,
      event: {
        id: `evt_${++seq}`,
        type: type as 'viewer.identified',
        createdAt: new Date().toISOString(),
        data,
      },
    });
    const viewer = { email: 'grace@example.com', name: 'Grace', attributes: {} };

    expect((await processIntegrationJob(job({ viewer: null }))).status).toBe('skipped');

    let limited = 0;
    override = (x) =>
      x.path.includes('upsert') && limited++ === 0
        ? { status: 429, headers: { 'retry-after': '1' } }
        : null;
    expect((await processIntegrationJob(job({ viewer }))).status).toBe('success');
    expect(limited).toBe(2);

    // A long Retry-After is left to the queue's backoff while attempts remain.
    override = (x) =>
      x.path.includes('upsert') ? { status: 429, headers: { 'retry-after': '120' } } : null;
    await expect(processIntegrationJob(job({ viewer }), 1, 5)).rejects.toThrow(/rate limit/);
    await expect(processIntegrationJob(job({ viewer }), 5, 5)).rejects.toMatchObject({
      name: 'UnrecoverableError',
    });

    override = () => ({ status: 401, body: { message: 'expired' } });
    await expect(processIntegrationJob(job({ viewer }), 1, 5)).rejects.toMatchObject({
      name: 'UnrecoverableError',
    });
    const flagged = await prisma().integration.findUniqueOrThrow({ where: { id: integration.id } });
    expect(flagged.status).toBe('error');
    expect(flagged.lastError).toMatch(/rejected the access token/);
    const listed = (await c.get('/v1/integrations').expect(200)).body.integrations;
    expect(listed.find((p: { id: string }) => p.id === 'hubspot').connection.status).toBe('error');

    // Turning it back on clears the error; turning it off stops syncing.
    override = null;
    await c.patch('/v1/integrations/hubspot', { active: true }).expect(200);
    await c.patch('/v1/integrations/hubspot', { active: false }).expect(200);
    expect((await processIntegrationJob(job({ viewer }))).status).toBe('skipped');
    const statuses = (
      await prisma().integrationLog.findMany({ orderBy: { createdAt: 'asc' } })
    ).map((l) => l.status);
    expect(statuses).toEqual(['skipped', 'success', 'retrying', 'failed', 'failed']);
  });
});
