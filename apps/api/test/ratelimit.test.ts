import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';

// This file gets its own module registry, so the env can turn rate limiting on.
process.env.RATE_LIMIT_DISABLED = 'false';
process.env.API_KEY_RATE_LIMIT = '3';
const { Client, makeApp, resetDb } = await import('./helpers');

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
