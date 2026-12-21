import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import { Client, makeApp, resetDb } from './helpers';
import { prisma } from '../src/lib/db';

// Default configuration: BILLING_ENABLED and SSO_ENABLED are both off.
let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb();
});

describe('billing and SSO switched off (default)', () => {
  it('advertises the flags', async () => {
    const r = await supertest(app.server).get('/v1/meta/features').expect(200);
    expect(r.body).toEqual({ billing: false, sso: false });
  });

  it('gives every workspace full access with no limits', async () => {
    const c = await Client.signup(app, 'free@example.com');
    // Even an expired Starter subscription gets everything.
    await prisma().subscription.update({
      where: { workspaceId: c.workspaceId },
      data: { planId: 'starter', status: 'canceled' },
    });
    const ws = (await c.get('/v1/workspace').expect(200)).body;
    expect(ws.features).toEqual(
      expect.arrayContaining([
        'branching',
        'integrations',
        'lms_export',
        'custom_domain',
        'ip_allowlist',
        'audit_log',
      ]),
    );
    await prisma().video.createMany({
      data: Array.from({ length: 12 }, (_, i) => ({
        workspaceId: c.workspaceId,
        publicId: `free${i}xyz`,
        title: `v${i}`,
        sourceType: 'url' as const,
        status: 'ready' as const,
      })),
    });
    await c
      .post('/v1/videos/uploads', { filename: 'a.mp4', size: 1000, contentType: 'video/mp4' })
      .expect(201);
    for (const e of ['a', 'b', 'c'])
      await c.post('/v1/invitations', { email: `${e}@example.com`, role: 'editor' }).expect(201);
    await c.put('/v1/security/custom-domain', { domain: 'videos.example.com' }).expect(200);
  });

  it('hides billing and SSO routes and ignores SSO enforcement', async () => {
    const c = await Client.signup(app, 'owner@acme.test');
    await c.get('/v1/billing').expect(404);
    await c.get('/v1/sso').expect(404);
    await c.get('/v1/domains').expect(404);
    await c.get('/v1/scim/tokens').expect(404);
    await supertest(app.server).get('/v1/auth/sso/discover?email=a@acme.test').expect(404);
    await supertest(app.server).get('/scim/v2/Users').expect(404);
    // Leftover enforced SSO config in the database has no effect.
    await prisma().verifiedDomain.create({
      data: { workspaceId: c.workspaceId, domain: 'acme.test', token: 't', verifiedAt: new Date() },
    });
    await prisma().ssoConnection.create({
      data: { workspaceId: c.workspaceId, type: 'oidc', enabled: true, enforce: true },
    });
    const member = await Client.signup(app, 'pat@acme.test');
    await prisma().membership.create({
      data: { workspaceId: c.workspaceId, userId: member.userId, role: 'editor' },
    });
    await supertest(app.server)
      .post('/v1/auth/login')
      .send({ email: 'pat@acme.test', password: 'correct-horse-battery' })
      .expect(200);
  });
});
