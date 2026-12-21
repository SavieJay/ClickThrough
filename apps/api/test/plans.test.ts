import './enable-flags';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Client, makeApp, resetDb } from './helpers';
import { prisma } from '../src/lib/db';

// No STRIPE_SECRET_KEY here: the labelled "manual" billing adapter applies plan changes at once.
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

const setPlan = (workspaceId: string, planId: string) =>
  prisma().subscription.update({
    where: { workspaceId },
    data: { planId, status: 'active', trialEndsAt: null },
  });

async function addVideos(workspaceId: string, n: number) {
  await prisma().video.createMany({
    data: Array.from({ length: n }, (_, i) => ({
      workspaceId,
      publicId: `p${Date.now()}${i}`,
      title: `v${i}`,
      sourceType: 'url' as const,
      status: 'ready' as const,
    })),
  });
}

describe('manual billing adapter (no Stripe key, not production)', () => {
  it('applies plan changes immediately and says so', async () => {
    const c = await Client.signup(app, 'man@example.com');
    expect((await c.get('/v1/billing').expect(200)).body.provider).toBe('manual');
    const r = (await c.post('/v1/billing/checkout', { planId: 'core' }).expect(200)).body;
    expect(r.applied).toBe(true);
    const s = (await c.get('/v1/billing').expect(200)).body;
    expect(s.plan.id).toBe('core');
    expect(s.subscription).toMatchObject({ status: 'active', trialEndsAt: null });
    await c.post('/v1/billing/portal').expect(400);
    const log = await prisma().auditLog.findFirst({ where: { action: 'billing.plan_change' } });
    expect(log?.meta).toEqual({ planId: 'core' });
  });
});

describe('plan limits', () => {
  it('caps videos on the plan and explains how to get more', async () => {
    const c = await Client.signup(app, 'lim@example.com');
    await setPlan(c.workspaceId, 'starter');
    await addVideos(c.workspaceId, 10);
    const res = await c
      .post('/v1/videos/uploads', { filename: 'a.mp4', size: 1000, contentType: 'video/mp4' })
      .expect(402);
    expect(res.body.error).toMatchObject({
      code: 'limit_reached',
      details: { limit: 'videos', max: 10, used: 10 },
    });
    await c
      .post('/v1/videos/import', { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' })
      .expect(402);
    // Deleted videos free their slot.
    const one = await prisma().video.findFirstOrThrow({ where: { workspaceId: c.workspaceId } });
    await prisma().video.update({ where: { id: one.id }, data: { deletedAt: new Date() } });
    await c
      .post('/v1/videos/uploads', { filename: 'a.mp4', size: 1000, contentType: 'video/mp4' })
      .expect(201);
  });

  it('caps seats, counting pending invitations', async () => {
    const c = await Client.signup(app, 'seats@example.com');
    await setPlan(c.workspaceId, 'core'); // 3 seats
    await c.post('/v1/invitations', { email: 'a@example.com', role: 'editor' }).expect(201);
    await c.post('/v1/invitations', { email: 'b@example.com', role: 'editor' }).expect(201);
    const full = await c
      .post('/v1/invitations', { email: 'c@example.com', role: 'editor' })
      .expect(402);
    expect(full.body.error.message).toBe(
      'Your Core plan includes 3 seats. Upgrade to invite more people.',
    );
    // Re-sending a pending invitation does not need a new seat.
    await c.post('/v1/invitations', { email: 'a@example.com', role: 'editor' }).expect(201);
    await setPlan(c.workspaceId, 'enterprise');
    await c.post('/v1/invitations', { email: 'c@example.com', role: 'editor' }).expect(201);
  });
});

describe('feature flags', () => {
  it('gates features by plan with an upgrade message', async () => {
    const c = await Client.signup(app, 'feat@example.com');
    await setPlan(c.workspaceId, 'starter');
    const v = await prisma().video.create({
      data: {
        workspaceId: c.workspaceId,
        publicId: `f${Date.now()}`,
        title: 'v',
        sourceType: 'url',
        status: 'ready',
        published: true,
      },
    });
    const lms = await c.get(`/v1/videos/${v.id}/lms-export?format=scorm12`).expect(402);
    expect(lms.body.error).toMatchObject({
      code: 'plan_required',
      message: 'LMS export is available on the Pro plan and above.',
      details: { feature: 'lms_export', plan: 'pro' },
    });
    await c
      .put('/v1/integrations/hubspot', { credentials: { accessToken: 'pat-xxxxxxxxxx' } })
      .expect(402);
    await c
      .post('/v1/zapier/hooks', {
        hookUrl: 'https://hooks.zapier.com/x',
        event: 'session.completed',
      })
      .expect(402);
    // Reading stays available, so nothing disappears after a downgrade.
    await c.get('/v1/webhooks').expect(200);
    await c.get('/v1/integrations').expect(200);

    // Branching is checked at publish.
    await c
      .put(`/v1/videos/${v.id}/editor`, {
        version: 1,
        interactions: [],
        scenes: [
          { id: 'scene_a1', name: 'A', startTime: 0, endTime: 5, isStart: true },
          { id: 'scene_b1', name: 'B', startTime: 5, endTime: 10 },
        ],
        edges: [],
        settings: {},
      })
      .expect(200);
    const pub = await c.post(`/v1/videos/${v.id}/publish`).expect(402);
    expect(pub.body.error.message).toBe('Branching is available on the Core plan and above.');
    await setPlan(c.workspaceId, 'core');
    await c.post(`/v1/videos/${v.id}/publish`).expect(200);
  });

  it('shows a week of audit history below Enterprise and all of it on Enterprise', async () => {
    const c = await Client.signup(app, 'audit@example.com');
    await prisma().auditLog.create({
      data: {
        workspaceId: c.workspaceId,
        action: 'old.thing',
        createdAt: new Date(Date.now() - 30 * 86_400_000),
      },
    });
    let r = (await c.get('/v1/audit-logs?action=old.thing').expect(200)).body;
    expect(r).toMatchObject({ data: [], historyDays: 7 });
    await setPlan(c.workspaceId, 'enterprise');
    r = (await c.get('/v1/audit-logs?action=old.thing').expect(200)).body;
    expect(r.data).toHaveLength(1);
    expect(r.historyDays).toBeNull();
  });
});
