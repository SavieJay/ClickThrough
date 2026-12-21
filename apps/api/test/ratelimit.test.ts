import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';

// This file gets its own module registry, so the env can turn rate limiting on.
process.env.RATE_LIMIT_DISABLED = 'false';
process.env.API_KEY_RATE_LIMIT = '3';
const { Client, makeApp, resetDb } = await import('./helpers');
const { prisma } = await import('../src/lib/db');

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
  await resetDb();
});
afterAll(async () => {
  await app.close();
});

describe('API key rate limits', () => {
  it('limits each key separately and reports the budget', async () => {
    const c = await Client.signup(app, 'rl@example.com');
    const mk = async () =>
      (await c.post('/v1/api-keys', { name: 'rl', scopes: ['videos:read'] }).expect(201)).body
        .key as string;
    const [a, b] = [await mk(), await mk()];
    const get = (k: string) =>
      supertest(app.server).get('/v1/videos').set('authorization', `Bearer ${k}`);
    const first = await get(a).expect(200);
    expect(first.headers['x-ratelimit-limit']).toBe('3');
    await get(a).expect(200);
    await get(a).expect(200);
    const limited = await get(a).expect(429);
    expect(limited.body.error.code).toBe('rate_limited');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    await get(b).expect(200); // other key unaffected
  });
});

describe('viewer limits', () => {
  it('limits event batches per session, not per IP', async () => {
    const c = await Client.signup(app, 'rl-viewer@example.com');
    const v = await prisma().video.create({
      data: {
        workspaceId: c.workspaceId,
        publicId: `rl${Date.now()}`,
        title: 'v',
        sourceType: 'url',
        status: 'ready',
        published: true,
      },
    });
    const start = async () =>
      (
        await supertest(app.server)
          .post('/v1/public/sessions')
          .send({ publicId: v.publicId })
          .expect(201)
      ).body.sessionToken as string;
    const [a, b] = [await start(), await start()];
    let n = 0;
    const send = (token: string) =>
      supertest(app.server)
        .post('/v1/events')
        .send({
          sessionToken: token,
          events: [{ id: `evt${String(++n).padStart(8, '0')}`, type: 'heartbeat', ts: Date.now() }],
        });
    // Both viewers share one IP; 240 batches from it would have hit the old per-IP limit.
    for (let i = 0; i < 120; i++) {
      expect((await send(a)).status).toBe(202);
      expect((await send(b)).status).toBe(202);
    }
    expect((await send(a)).status).toBe(429);
    expect((await send(b)).status).toBe(429);
    const c2 = await start();
    expect((await send(c2)).status).toBe(202);
  }, 60_000);
});
