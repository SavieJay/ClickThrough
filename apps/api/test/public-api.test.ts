import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SafeFetch from '../src/lib/safe-fetch';
import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import SwaggerParser from '@apidevtools/swagger-parser';
import { API_SCOPES, SCOPE_PERMISSIONS } from '@clickthrough/shared';
import { Client, makeApp, resetDb } from './helpers';
import { prisma } from '../src/lib/db';
import { OPERATIONS, toExpressPath } from '../src/openapi/spec';
import * as S from '../src/openapi/schemas';

// No DNS in the test sandbox: public hostnames resolve to a documentation address; IP literals
// and localhost still go through the real SSRF checks.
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
  };
});

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(resetDb);

async function apiKey(c: Client, scopes: string[]) {
  const res = await c.post('/v1/api-keys', { name: `k-${scopes.join('+')}`, scopes }).expect(201);
  return res.body.key as string;
}
const call = (method: string, url: string, key: string) => {
  const agent = supertest(app.server) as unknown as Record<string, (u: string) => supertest.Test>;
  return agent[method]!(url).set('authorization', `Bearer ${key}`);
};

async function readyVideo(workspaceId: string) {
  return prisma().video.create({
    data: {
      workspaceId,
      publicId: `api${Date.now()}`,
      title: 'API video',
      sourceType: 'url',
      sourceUrl: 'https://cdn.example.com/a.m3u8',
      status: 'ready',
      durationSec: 60,
      hlsManifestUrl: 'hls/master.m3u8',
    },
  });
}

describe('OpenAPI document', () => {
  it('is a valid OpenAPI 3.1 document', async () => {
    const res = await supertest(app.server).get('/v1/openapi.json').expect(200);
    expect(res.body.openapi).toBe('3.1.0');
    await expect(SwaggerParser.validate(structuredClone(res.body))).resolves.toBeTruthy();
    expect(Object.keys(res.body.paths).length).toBeGreaterThan(30);
  });

  it('documents only routes that exist, each reachable with exactly its documented scope', async () => {
    const c = await Client.signup(app, 'contract@example.com');
    const keys = new Map<string, string>();
    for (const op of OPERATIONS) {
      const url = `/v1${toExpressPath(op.path)}`;
      expect(
        app.hasRoute({ method: op.method.toUpperCase() as 'GET', url }),
        `${op.method} ${url}`,
      ).toBe(true);
      const scope = op.scope === 'any' ? 'videos:read' : op.scope;
      if (!keys.has(scope)) keys.set(scope, await apiKey(c, [scope]));
      const concrete = op.path
        .replace(/\{event\}/, 'session.completed')
        .replace(/\{\w+\}/g, 'missing');
      const res = await call(op.method, `/v1${concrete}`, keys.get(scope)!).send(
        op.method === 'get' || op.method === 'delete' ? undefined : {},
      );
      expect(
        [401, 403],
        `${op.method} ${op.path} with ${scope} → ${res.status} ${JSON.stringify(res.body)}`,
      ).not.toContain(res.status);

      // A key holding every scope that shares no permission with the documented one is refused.
      if (op.scope === 'any') continue;
      const mine = SCOPE_PERMISSIONS[op.scope];
      const others = API_SCOPES.filter((s) => !SCOPE_PERMISSIONS[s].some((p) => mine.includes(p)));
      const otherKey = others.join(' ');
      if (!keys.has(otherKey)) keys.set(otherKey, await apiKey(c, others));
      const denied = await call(op.method, `/v1${concrete}`, keys.get(otherKey)!).send(
        op.method === 'get' || op.method === 'delete' ? undefined : {},
      );
      expect(denied.status, `${op.method} ${op.path} without ${op.scope}`).toBe(403);
    }
  });

  it('rejects keys without the scope', async () => {
    const c = await Client.signup(app, 'noscope@example.com');
    const key = await apiKey(c, ['reports:read']);
    const res = await call('post', '/v1/webhooks', key).send({
      url: 'https://example.com/h',
      events: ['session.completed'],
    });
    expect(res.status).toBe(403);
    await call('get', '/v1/videos', key).expect(403);
    await call('get', '/v1/videos', 'ctk_notarealkey000000').expect(401);
  });

  it('returns responses that match the documented schemas', async () => {
    const c = await Client.signup(app, 'shapes@example.com');
    const v = await readyVideo(c.workspaceId);
    const key = await apiKey(c, [
      'videos:read',
      'videos:write',
      'reports:read',
      'viewers:read',
      'webhooks:write',
    ]);
    const check = async (
      schema: { parse: (x: unknown) => unknown },
      method: string,
      url: string,
      body?: object,
    ) => {
      const res = await call(method, url, key).send(body);
      expect(res.status, `${url}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
      schema.parse(res.body);
      return res.body;
    };
    await check(S.ApiKeyInfoSchema, 'get', '/v1/api-key');
    await check(S.VideoPageSchema, 'get', '/v1/videos');
    await check(S.VideoSchema, 'get', `/v1/videos/${v.id}`);
    await check(S.VideoSchema, 'patch', `/v1/videos/${v.id}`, { title: 'Renamed' });
    await check(S.OverviewSchema, 'get', '/v1/reports/overview');
    await check(S.VideoReportSchema, 'get', `/v1/reports/videos/${v.id}`);
    await check(S.SessionPageSchema, 'get', '/v1/reports/sessions');
    await check(S.ViewerPageSchema, 'get', '/v1/reports/viewers');
    const hook = await check(S.WebhookWithSecretSchema, 'post', '/v1/webhooks', {
      url: 'https://hooks.example.com/ct',
      events: ['session.completed'],
    });
    await check(S.WebhookSchema, 'get', `/v1/webhooks/${hook.id}`);
  });
});

describe('Idempotency-Key', () => {
  it('replays the stored response, rejects reuse with a different body, and is scoped per key', async () => {
    const c = await Client.signup(app, 'idem@example.com');
    const key = await apiKey(c, ['webhooks:write']);
    const body = { url: 'https://hooks.example.com/a', events: ['session.completed'] };
    const first = await call('post', '/v1/webhooks', key)
      .set('idempotency-key', 'abc-123')
      .send(body)
      .expect(201);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    const again = await call('post', '/v1/webhooks', key)
      .set('idempotency-key', 'abc-123')
      .send(body)
      .expect(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body).toEqual(first.body);
    expect(await prisma().webhook.count({ where: { workspaceId: c.workspaceId } })).toBe(1);

    const other = await call('post', '/v1/webhooks', key)
      .set('idempotency-key', 'abc-123')
      .send({ ...body, url: 'https://hooks.example.com/b' })
      .expect(422);
    expect(other.body.error.code).toBe('idempotency_key_reused');

    // Another API key may use the same value independently.
    const key2 = await apiKey(c, ['webhooks:write']);
    await call('post', '/v1/webhooks', key2)
      .set('idempotency-key', 'abc-123')
      .send(body)
      .expect(201);
    expect(await prisma().webhook.count({ where: { workspaceId: c.workspaceId } })).toBe(2);

    // Validation errors are stored too (the same request gives the same answer)...
    await call('post', '/v1/webhooks', key)
      .set('idempotency-key', 'bad-1')
      .send({ url: 'nope' })
      .expect(400);
    const bad = await call('post', '/v1/webhooks', key)
      .set('idempotency-key', 'bad-1')
      .send({ url: 'nope' })
      .expect(400);
    expect(bad.headers['idempotent-replayed']).toBe('true');
    // ...but not authorization failures.
    const weak = await apiKey(c, ['reports:read']);
    await call('post', '/v1/webhooks', weak).set('idempotency-key', 'z').send(body).expect(403);
    expect(
      await prisma().idempotencyKey.count({ where: { path: '/v1/webhooks', statusCode: 403 } }),
    ).toBe(0);

    await call('post', '/v1/webhooks', key)
      .set('idempotency-key', 'x'.repeat(300))
      .send(body)
      .expect(400);
  });

  it('works for signed-in users too', async () => {
    const c = await Client.signup(app, 'idem2@example.com');
    const body = { url: 'https://hooks.example.com/u', events: ['video.published'] };
    const a = await c.post('/v1/webhooks', body).set('idempotency-key', 'u-1').expect(201);
    const b = await c.post('/v1/webhooks', body).set('idempotency-key', 'u-1').expect(201);
    expect(b.body.id).toBe(a.body.id);
  });
});

describe('Zapier app samples', () => {
  it('match the API event samples', async () => {
    const { SAMPLE_EVENTS } = await import('../src/services/event-samples');
    const { readFile } = await import('node:fs/promises');
    const file = JSON.parse(
      await readFile(new URL('../../../packages/zapier-app/samples.json', import.meta.url), 'utf8'),
    );
    for (const [event, data] of Object.entries(SAMPLE_EVENTS))
      expect(file[event], `regenerate packages/zapier-app/samples.json (${event})`).toMatchObject({
        event,
        ...data,
      });
    expect(Object.keys(file).sort()).toEqual(Object.keys(SAMPLE_EVENTS).sort());
  });
});
