import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import supertest from 'supertest';
import type { FastifyInstance } from 'fastify';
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

describe('auth', () => {
  it('signs up, creates a trial workspace, and returns the session', async () => {
    const c = await Client.signup(app, 'ada@example.com', 'Ada Lovelace');
    const me = await c.get('/v1/auth/me').expect(200);
    expect(me.body.user.email).toBe('ada@example.com');
    expect(me.body.workspaces).toHaveLength(1);
    expect(me.body.workspaces[0].role).toBe('owner');
    const ws = await c.get('/v1/workspace').expect(200);
    expect(ws.body.subscription.status).toBe('trialing');
    expect(ws.body.subscription.planId).toBe('pro');
  });

  it('rejects duplicate emails and weak passwords', async () => {
    await Client.signup(app, 'dup@example.com');
    await supertest(app.server)
      .post('/v1/auth/signup')
      .send({ email: 'DUP@example.com', password: 'correct-horse-battery', name: 'X' })
      .expect(409);
    await supertest(app.server)
      .post('/v1/auth/signup')
      .send({ email: 'weak@example.com', password: 'short', name: 'X' })
      .expect(400);
  });

  it('logs in with the right password only, and stores no plaintext', async () => {
    await Client.signup(app, 'bob@example.com');
    await supertest(app.server)
      .post('/v1/auth/login')
      .send({ email: 'bob@example.com', password: 'wrong-password-123' })
      .expect(401);
    const ok = await supertest(app.server)
      .post('/v1/auth/login')
      .send({ email: 'bob@example.com', password: 'correct-horse-battery' })
      .expect(200);
    expect(ok.headers['set-cookie']?.[0]).toMatch(/ct_session=.*HttpOnly/i);
    const user = await prisma().user.findUniqueOrThrow({ where: { email: 'bob@example.com' } });
    expect(user.passwordHash).toMatch(/^scrypt\$/);
    const sessions = await prisma().authSession.findMany({ where: { userId: user.id } });
    const cookieToken = /ct_session=([^;]+)/.exec(ok.headers['set-cookie']![0]!)![1]!;
    expect(sessions.some((s) => s.tokenHash === cookieToken)).toBe(false);
  });

  it('requires a CSRF token for cookie-authenticated writes', async () => {
    const c = await Client.signup(app, 'csrf@example.com');
    await c.agent.post('/v1/workspaces').send({ name: 'No CSRF' }).expect(403);
    await c.post('/v1/workspaces', { name: 'With CSRF' }).expect(201);
  });

  it('logs out and invalidates the session', async () => {
    const c = await Client.signup(app, 'out@example.com');
    await c.post('/v1/auth/logout').expect(204);
    await c.get('/v1/auth/me').expect(401);
  });

  it('serves health checks', async () => {
    await supertest(app.server).get('/healthz').expect(200);
    const r = await supertest(app.server).get('/readyz').expect(200);
    expect(r.body.checks).toEqual({ db: 'ok', redis: 'ok' });
  });
});
