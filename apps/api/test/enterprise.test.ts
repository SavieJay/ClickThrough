import './enable-flags';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import { Client, makeApp, resetDb } from './helpers';
import { prisma } from '../src/lib/db';
import { setTxtResolver } from '../src/lib/dns-verify';

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  setTxtResolver(null);
  await app.close();
});
beforeEach(async () => {
  await resetDb();
  setTxtResolver(null);
});

const setPlan = (workspaceId: string, planId: string) =>
  prisma().subscription.update({
    where: { workspaceId },
    data: { planId, status: 'active', trialEndsAt: null },
  });

/** Answer every TXT lookup with the given records. */
const txt = (...values: string[]) => setTxtResolver(async () => values.map((v) => [v]));

async function enterpriseWithDomain() {
  const c = await Client.signup(app, 'owner@acme.test', 'Olive Owner');
  await setPlan(c.workspaceId, 'enterprise');
  const d = (await c.post('/v1/domains', { domain: 'acme.test' }).expect(201)).body;
  txt(d.record.value);
  await c.post(`/v1/domains/${d.id}/verify`).expect(200);
  return c;
}

describe('SCIM 2.0', () => {
  async function scimSetup() {
    const c = await enterpriseWithDomain();
    const t = (await c.post('/v1/scim/tokens', { name: 'Okta' }).expect(201)).body;
    expect(t.token).toMatch(/^ctscim_/);
    expect(t.baseUrl).toBe('http://localhost:4000/scim/v2');
    const listed = (await c.get('/v1/scim/tokens').expect(200)).body.tokens;
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(t.token);
    const scim = supertest(app.server);
    const auth = (r: supertest.Test) =>
      r.set('authorization', `Bearer ${t.token}`).set('content-type', 'application/scim+json');
    return {
      c,
      token: t,
      get: (u: string) => auth(scim.get(`/scim/v2${u}`)),
      post: (u: string, b: object) => auth(scim.post(`/scim/v2${u}`)).send(JSON.stringify(b)),
      put: (u: string, b: object) => auth(scim.put(`/scim/v2${u}`)).send(JSON.stringify(b)),
      patch: (u: string, b: object) => auth(scim.patch(`/scim/v2${u}`)).send(JSON.stringify(b)),
      del: (u: string) => auth(scim.delete(`/scim/v2${u}`)),
    };
  }

  it('provisions, updates and deprovisions users', async () => {
    const s = await scimSetup();
    await s
      .get('/ServiceProviderConfig')
      .expect(200)
      .expect('content-type', /scim\+json/);
    await s.get('/ResourceTypes').expect(200);

    const created = await s
      .post('/Users', {
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
        userName: 'Grace@Acme.test',
        externalId: '00u1',
        name: { givenName: 'Grace', familyName: 'Hopper' },
        emails: [{ value: 'grace@acme.test', primary: true }],
        active: true,
      })
      .expect(201);
    const user = created.body;
    expect(user).toMatchObject({
      userName: 'grace@acme.test',
      externalId: '00u1',
      displayName: 'Grace Hopper',
      active: true,
    });
    expect(created.headers.location).toBe(`http://localhost:4000/scim/v2/Users/${user.id}`);
    const m = await prisma().membership.findUniqueOrThrow({ where: { id: user.id } });
    expect(m).toMatchObject({
      role: 'viewer',
      provisionedBy: 'scim',
      workspaceId: s.c.workspaceId,
    });

    // Duplicates are reported as a uniqueness conflict.
    const dup = await s.post('/Users', { userName: 'grace@acme.test' }).expect(409);
    expect(dup.body).toMatchObject({ status: '409', scimType: 'uniqueness' });

    // Filters used by IdPs to look people up.
    const byName = await s
      .get('/Users?filter=' + encodeURIComponent('userName eq "grace@acme.test"'))
      .expect(200);
    expect(byName.body).toMatchObject({ totalResults: 1, Resources: [{ id: user.id }] });
    const none = await s
      .get('/Users?filter=' + encodeURIComponent('userName eq "x@acme.test"'))
      .expect(200);
    expect(none.body.totalResults).toBe(0);
    await s.get('/Users?filter=' + encodeURIComponent('title co "x"')).expect(400);
    const all = await s.get('/Users?startIndex=1&count=1').expect(200);
    expect(all.body).toMatchObject({ totalResults: 2, itemsPerPage: 1 });

    // Okta-style and Azure-style PATCH payloads.
    await s
      .patch(`/Users/${user.id}`, {
        schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
        Operations: [{ op: 'replace', value: { active: false } }],
      })
      .expect(200)
      .expect((r) => expect(r.body.active).toBe(false));
    await s
      .patch(`/Users/${user.id}`, {
        schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
        Operations: [
          { op: 'Replace', path: 'active', value: 'True' },
          { op: 'replace', path: 'name.familyName', value: 'Murray' },
        ],
      })
      .expect(200)
      .expect((r) => expect(r.body).toMatchObject({ active: true, displayName: 'Grace Murray' }));

    // Deactivated people lose access to the workspace immediately.
    const grace = new Client(app);
    const pw = await prisma().user.update({
      where: { email: 'grace@acme.test' },
      data: {
        passwordHash: (
          await prisma().user.findUniqueOrThrow({ where: { email: 'owner@acme.test' } })
        ).passwordHash,
      },
    });
    const login = await grace.agent
      .post('/v1/auth/login')
      .send({ email: pw.email, password: 'correct-horse-battery' })
      .expect(200);
    grace.csrf = login.body.csrfToken;
    grace.workspaceId = s.c.workspaceId;
    await grace.get('/v1/videos').expect(200);
    await s.del(`/Users/${user.id}`).expect(204);
    await grace.get('/v1/videos').expect(403);
    expect((await grace.get('/v1/auth/me').expect(200)).body.memberships ?? []).toHaveLength(0);
    expect((await s.get(`/Users/${user.id}`).expect(200)).body.active).toBe(false);

    // PUT replaces; userName is immutable.
    await s.put(`/Users/${user.id}`, { userName: 'other@acme.test' }).expect(400);
    await s.put(`/Users/${user.id}`, { userName: 'grace@acme.test', active: true }).expect(200);

    const actions = (
      await prisma().auditLog.findMany({ where: { action: { startsWith: 'scim.' } } })
    ).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'scim.token_create',
        'scim.user_create',
        'scim.user_deactivate',
        'scim.user_reactivate',
      ]),
    );
  });

  it('refuses outside domains, owners, other workspaces and bad tokens', async () => {
    const s = await scimSetup();
    const outside = await s.post('/Users', { userName: 'someone@gmail.test' }).expect(400);
    expect(outside.body.detail).toMatch(/not a verified domain/);

    const owner = (
      await s.get('/Users?filter=' + encodeURIComponent('userName eq "owner@acme.test"'))
    ).body.Resources[0];
    const r = await s.patch(`/Users/${owner.id}`, {
      Operations: [{ op: 'replace', path: 'active', value: false }],
    });
    expect(r.status).toBe(400);
    expect(r.body.scimType).toBe('mutability');

    // A membership in another workspace is invisible.
    const other = await Client.signup(app, 'x@other.test');
    const otherMember = await prisma().membership.findFirstOrThrow({
      where: { workspaceId: other.workspaceId },
    });
    await s.get(`/Users/${otherMember.id}`).expect(404);
    await s.del(`/Users/${otherMember.id}`).expect(404);

    await supertest(app.server).get('/scim/v2/Users').expect(401);
    await supertest(app.server)
      .get('/scim/v2/Users')
      .set('authorization', 'Bearer ctscim_nope')
      .expect(401);
    await s.c.delete(`/v1/scim/tokens/${s.token.id}`).expect(204);
    await s.get('/Users').expect(401);
  });

  it('is Enterprise-only', async () => {
    const s = await scimSetup();
    await setPlan(s.c.workspaceId, 'pro');
    await s.get('/Users').expect(403);
    await s.c.post('/v1/scim/tokens', { name: 'x' }).expect(402);
  });
});

describe('IP allowlist', () => {
  it('restricts the workspace to listed addresses, without locking out the admin', async () => {
    const c = await Client.signup(app, 'ip@example.com');
    const from = (ip: string) => ({
      get: (u: string) => c.get(u).set('x-forwarded-for', ip),
      put: (u: string, b: object) => c.put(u, b).set('x-forwarded-for', ip),
    });
    const office = from('203.0.113.7');
    await office.put('/v1/security/ip-allowlist', { entries: ['203.0.113.0/24'] }).expect(402);
    await setPlan(c.workspaceId, 'enterprise');

    const bad = await office.put('/v1/security/ip-allowlist', { entries: ['nope'] }).expect(400);
    expect(bad.body.error.message).toMatch(/not an IP address/);
    const lockout = await office
      .put('/v1/security/ip-allowlist', { entries: ['198.51.100.0/24'] })
      .expect(400);
    expect(lockout.body.error.message).toMatch(/203\.0\.113\.7/);

    const ok = await office
      .put('/v1/security/ip-allowlist', {
        entries: ['203.0.113.0/24', ' 2001:db8::/32 ', '203.0.113.0/24'],
      })
      .expect(200);
    expect(ok.body).toEqual({
      entries: ['203.0.113.0/24', '2001:db8::/32'],
      yourIp: '203.0.113.7',
    });

    await office.get('/v1/videos').expect(200);
    await from('2001:db8::5').get('/v1/videos').expect(200);
    const home = await from('198.51.100.9').get('/v1/videos').expect(403);
    expect(home.body.error.message).toMatch(/IP address is not allowed/);
    // A forged X-Forwarded-For entry does not help: only the hop the proxy added is trusted.
    await from('203.0.113.7, 198.51.100.9').get('/v1/videos').expect(403);

    // API keys are bound by the same list.
    const key = (
      await office
        .put('/v1/security/ip-allowlist', { entries: ['203.0.113.0/24'] })
        .then(() =>
          c
            .post('/v1/api-keys', { name: 'k', scopes: ['videos:read'] })
            .set('x-forwarded-for', '203.0.113.7'),
        )
    ).body.key as string;
    await supertest(app.server)
      .get('/v1/videos')
      .set('authorization', `Bearer ${key}`)
      .set('x-forwarded-for', '198.51.100.9')
      .expect(403);

    // Clearing works on any plan so a downgrade can't strand anyone.
    await setPlan(c.workspaceId, 'starter');
    await office.put('/v1/security/ip-allowlist', { entries: [] }).expect(200);
    await from('198.51.100.9').get('/v1/videos').expect(200);
  });
});

describe('custom domains', () => {
  it('verifies, serves share links and CORS, and answers the TLS ask', async () => {
    const c = await Client.signup(app, 'cd@example.com');
    await c.put('/v1/security/custom-domain', { domain: 'videos.acme.test' }).expect(402);
    await setPlan(c.workspaceId, 'enterprise');
    await c.put('/v1/security/custom-domain', { domain: 'acme.test' }).expect(400); // apex
    await c.put('/v1/security/custom-domain', { domain: 'x.localhost' }).expect(400);

    const set = (
      await c.put('/v1/security/custom-domain', { domain: 'Videos.Acme.test' }).expect(200)
    ).body.customDomain;
    expect(set).toMatchObject({ domain: 'videos.acme.test', verified: false });
    const txtRecord = set.records.find((r: { type: string }) => r.type === 'TXT');
    expect(txtRecord.name).toBe('_clickthrough.videos.acme.test');
    expect(set.records.find((r: { type: string }) => r.type === 'CNAME').value).toBe('localhost');
    // The token is not exposed through the general workspace endpoint.
    expect((await c.get('/v1/workspace').expect(200)).body.customDomainToken).toBeUndefined();

    const check = () =>
      supertest(app.server).get('/v1/public/custom-domains/check?domain=videos.acme.test');
    await check().expect(404);
    txt('something-else');
    await c.post('/v1/security/custom-domain/verify').expect(400);
    txt(txtRecord.value);
    expect(
      (await c.post('/v1/security/custom-domain/verify').expect(200)).body.customDomain.verified,
    ).toBe(true);
    await check().expect(200);
    await supertest(app.server)
      .get('/v1/public/custom-domains/check?domain=nope.acme.test')
      .expect(404);

    // Another workspace cannot claim it.
    const other = await Client.signup(app, 'o@example.com');
    await setPlan(other.workspaceId, 'enterprise');
    await other.put('/v1/security/custom-domain', { domain: 'videos.acme.test' }).expect(409);

    // Share links and the embed policy use the domain.
    const v = await prisma().video.create({
      data: {
        workspaceId: c.workspaceId,
        publicId: 'cdvid1234',
        title: 'Hello',
        sourceType: 'url',
        status: 'ready',
      },
    });
    const pub = (await c.post(`/v1/videos/${v.id}/publish`).expect(200)).body;
    expect(pub.shareUrl).toBe('https://videos.acme.test/v/cdvid1234');
    const policy = await supertest(app.server)
      .get('/v1/public/videos/cdvid1234/embed-policy')
      .expect(200);
    expect(policy.body.customDomain).toBe('videos.acme.test');

    // CORS: public routes only, no credentials; the app origin keeps credentialed access.
    const pre = await supertest(app.server)
      .options('/v1/public/videos/cdvid1234')
      .set('origin', 'https://videos.acme.test')
      .set('access-control-request-method', 'GET');
    expect(pre.headers['access-control-allow-origin']).toBe('https://videos.acme.test');
    expect(pre.headers['access-control-allow-credentials']).toBeUndefined();
    const priv = await supertest(app.server)
      .options('/v1/videos')
      .set('origin', 'https://videos.acme.test')
      .set('access-control-request-method', 'GET');
    expect(priv.headers['access-control-allow-origin']).toBeUndefined();
    const evil = await supertest(app.server)
      .options('/v1/public/videos/cdvid1234')
      .set('origin', 'https://evil.test')
      .set('access-control-request-method', 'GET');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const appOrigin = await supertest(app.server)
      .options('/v1/videos')
      .set('origin', 'http://localhost:3000')
      .set('access-control-request-method', 'GET');
    expect(appOrigin.headers['access-control-allow-credentials']).toBe('true');

    // Downgrade: the domain stops resolving (share links fall back to the app).
    await setPlan(c.workspaceId, 'pro');
    const { forgetDomain } = await import('../src/services/custom-domains');
    forgetDomain('videos.acme.test');
    await check().expect(404);
    await c.post(`/v1/videos/${v.id}/unpublish`).expect(200);
    expect((await c.post(`/v1/videos/${v.id}/publish`).expect(200)).body.shareUrl).toBe(
      'http://localhost:3000/v/cdvid1234',
    );
    await c.delete('/v1/security/custom-domain').expect(204);
    expect((await c.get('/v1/security/custom-domain').expect(200)).body.customDomain).toBeNull();
  });
});
