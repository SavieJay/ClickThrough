import './enable-flags';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { SignedXml } from 'xml-crypto';

/* ------------------------------------------------------------------ a local OIDC provider */
const { publicKey, privateKey } = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
const CLIENT_ID = 'ct-client';
const CLIENT_SECRET = 'ct-secret';
interface Grant {
  nonce: string;
  challenge: string;
  sub: string;
  email: string;
  emailVerified?: boolean;
}
const grants = new Map<string, Grant>();
const read = (req: IncomingMessage) =>
  new Promise<string>((r) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => r(s));
  });
const idp = createServer(async (req, res) => {
  const url = new URL(req.url!, issuer);
  const json = (status: number, body: object) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === '/.well-known/openid-configuration')
    return json(200, {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
    });
  if (url.pathname === '/jwks') return json(200, { keys: [jwk] });
  if (url.pathname === '/token' && req.method === 'POST') {
    const body = new URLSearchParams(await read(req));
    const basic = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
    const post = body.get('client_id') === CLIENT_ID && body.get('client_secret') === CLIENT_SECRET;
    if (req.headers.authorization !== `Basic ${basic}` && !post)
      return json(401, { error: 'invalid_client' });
    const g = grants.get(body.get('code') ?? '');
    grants.delete(body.get('code') ?? '');
    const verifier = body.get('code_verifier') ?? '';
    if (!g || createHash('sha256').update(verifier).digest('base64url') !== g.challenge)
      return json(400, { error: 'invalid_grant' });
    const idToken = await new SignJWT({
      nonce: g.nonce,
      email: g.email,
      email_verified: g.emailVerified ?? true,
      name: 'Ada IdP',
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(issuer)
      .setAudience(CLIENT_ID)
      .setSubject(g.sub)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);
    return json(200, { access_token: 'at', token_type: 'Bearer', id_token: idToken });
  }
  json(404, { error: 'not_found' });
});
await new Promise<void>((r) => idp.listen(0, '127.0.0.1', r));
const port = (idp.address() as AddressInfo).port;
const issuer = `http://127.0.0.1:${port}`;
// The IdP runs on loopback; only the operator allowlist lets the SSRF guard reach it.
process.env.SSRF_ALLOWED_HOSTS = `127.0.0.1:${port}`;

/* ------------------------------------------------------------------ a SAML signing cert */
const certDir = mkdtempSync(join(tmpdir(), 'ct-saml-'));
execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '2',
    '-subj',
    '/CN=test-idp',
    '-keyout',
    join(certDir, 'key.pem'),
    '-out',
    join(certDir, 'cert.pem'),
  ],
  { stdio: 'ignore' },
);
const samlKey = readFileSync(join(certDir, 'key.pem'), 'utf8');
const samlCert = readFileSync(join(certDir, 'cert.pem'), 'utf8');
const IDP_ENTITY = 'https://idp.acme.test/saml';

const { Client, makeApp, resetDb } = await import('./helpers');
const { prisma } = await import('../src/lib/db');
const { setTxtResolver } = await import('../src/lib/dns-verify');

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  setTxtResolver(null);
  await app.close();
  await new Promise((r) => idp.close(r));
});
beforeEach(async () => {
  await resetDb();
});

const enterprise = (workspaceId: string) =>
  prisma().subscription.update({
    where: { workspaceId },
    data: { planId: 'enterprise', status: 'active', trialEndsAt: null },
  });

/** Owner of an Enterprise workspace that has verified acme.test. */
async function setup(email = 'owner@acme.test') {
  const c = await Client.signup(app, email, 'Olive Owner');
  await enterprise(c.workspaceId);
  const d = (await c.post('/v1/domains', { domain: 'Acme.Test' }).expect(201)).body;
  expect(d).toMatchObject({ domain: 'acme.test', verified: false });
  setTxtResolver(async () => [['unrelated']]);
  await c.post(`/v1/domains/${d.id}/verify`).expect(400);
  setTxtResolver(async (name) =>
    name === d.record.name ? [[d.record.value.slice(0, 10), d.record.value.slice(10)]] : [],
  );
  expect((await c.post(`/v1/domains/${d.id}/verify`).expect(200)).body.verified).toBe(true);
  return c;
}

const oidcConfig = (extra: object = {}) => ({
  type: 'oidc',
  enabled: true,
  defaultRole: 'editor',
  oidc: { issuer, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
  ...extra,
});

/** Drive the browser half of an OIDC sign-in; returns the final redirect. */
async function oidcLogin(connId: string, sub: string, email: string, emailVerified?: boolean) {
  const agent = supertest.agent(app.server);
  const start = await agent.get(`/v1/auth/sso/start/${connId}`).expect(302);
  const auth = new URL(start.headers.location as string);
  expect(auth.origin + auth.pathname).toBe(`${issuer}/authorize`);
  expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
  const code = randomUUID();
  grants.set(code, {
    nonce: auth.searchParams.get('nonce')!,
    challenge: auth.searchParams.get('code_challenge')!,
    sub,
    email,
    emailVerified,
  });
  const cb = await agent
    .get(`/v1/auth/sso/oidc/callback?code=${code}&state=${auth.searchParams.get('state')}`)
    .expect(302);
  return {
    agent,
    location: new URL(cb.headers.location as string),
    cookies: cb.headers['set-cookie'],
  };
}

describe('verified domains', () => {
  it('is Enterprise-only, and one workspace owns a domain', async () => {
    const free = await Client.signup(app, 'free@example.com');
    const gated = await free.post('/v1/domains', { domain: 'example.com' }).expect(402);
    expect(gated.body.error.code).toBe('plan_required');

    await setup();
    const other = await Client.signup(app, 'x@other.test');
    await enterprise(other.workspaceId);
    const d = (await other.post('/v1/domains', { domain: 'acme.test' }).expect(201)).body;
    setTxtResolver(async () => [[d.record.value]]);
    const res = await other.post(`/v1/domains/${d.id}/verify`).expect(409);
    expect(res.body.error.message).toMatch(/already verified/);
    await other.post('/v1/domains', { domain: 'localhost' }).expect(400);
  });
});

describe('OIDC', () => {
  it('signs people in just in time, only for verified domains', async () => {
    const owner = await setup();
    // Enabling needs a verified domain, which setup() did; config is validated by discovery.
    await owner
      .put(
        '/v1/sso',
        oidcConfig({ oidc: { issuer: 'http://127.0.0.1:1', clientId: 'x', clientSecret: 'y' } }),
      )
      .expect(400);
    const put = (await owner.put('/v1/sso', oidcConfig()).expect(200)).body;
    expect(put.connection).toMatchObject({
      type: 'oidc',
      enabled: true,
      enforce: false,
      oidc: { issuer, clientId: CLIENT_ID, hasClientSecret: true },
    });
    expect(JSON.stringify(put)).not.toContain(CLIENT_SECRET);
    const stored = await prisma().ssoConnection.findFirstOrThrow();
    expect(stored.oidcClientSecretEnc).not.toContain(CLIENT_SECRET);
    const connId = put.connection.id as string;

    const disc = await supertest(app.server)
      .get('/v1/auth/sso/discover?email=someone@ACME.test')
      .expect(200);
    expect(disc.body).toMatchObject({ connectionId: connId, type: 'oidc' });
    await supertest(app.server).get('/v1/auth/sso/discover?email=a@nope.test').expect(404);

    // A new person in the verified domain gets an account and a membership.
    const ok = await oidcLogin(connId, 'idp-sub-1', 'new.person@acme.test');
    expect(ok.location.searchParams.get('error')).toBeNull();
    expect(ok.location.pathname).toBe('/app');
    expect(String(ok.cookies)).toContain('ct_session=');
    const user = await prisma().user.findUniqueOrThrow({
      where: { email: 'new.person@acme.test' },
    });
    const m = await prisma().membership.findFirstOrThrow({ where: { userId: user.id } });
    expect(m).toMatchObject({
      workspaceId: owner.workspaceId,
      role: 'editor',
      provisionedBy: 'sso',
    });
    const me = await ok.agent.get('/v1/auth/me').expect(200);
    expect(me.body.user.email).toBe('new.person@acme.test');
    const log = await prisma().auditLog.findFirst({
      where: { action: 'auth.login', actorId: user.id },
    });
    expect(log?.meta).toMatchObject({ method: 'sso', protocol: 'oidc' });

    // Signing in again reuses the link.
    await oidcLogin(connId, 'idp-sub-1', 'new.person@acme.test');
    expect(await prisma().membership.count({ where: { userId: user.id } })).toBe(1);

    // The IdP cannot vouch for an address outside the workspace's verified domains.
    const foreign = await oidcLogin(connId, 'idp-sub-2', 'victim@example.com');
    expect(foreign.location.pathname).toBe('/login');
    expect(foreign.location.searchParams.get('error')).toBe('sso_domain');
    expect(await prisma().user.findUnique({ where: { email: 'victim@example.com' } })).toBeNull();

    const unverified = await oidcLogin(connId, 'idp-sub-3', 'z@acme.test', false);
    expect(unverified.location.searchParams.get('error')).toBe('sso_failed');

    // Deprovisioned members are refused.
    await prisma().membership.update({ where: { id: m.id }, data: { active: false } });
    const off = await oidcLogin(connId, 'idp-sub-1', 'new.person@acme.test');
    expect(off.location.searchParams.get('error')).toBe('sso_inactive');
  });

  it('rejects a callback with a forged state or no cookie', async () => {
    const owner = await setup();
    const connId = (await owner.put('/v1/sso', oidcConfig()).expect(200)).body.connection.id;
    const agent = supertest.agent(app.server);
    const start = await agent.get(`/v1/auth/sso/start/${connId}`).expect(302);
    const auth = new URL(start.headers.location as string);
    const code = randomUUID();
    grants.set(code, {
      nonce: auth.searchParams.get('nonce')!,
      challenge: auth.searchParams.get('code_challenge')!,
      sub: 's',
      email: 'a@acme.test',
    });
    const forged = await agent
      .get(`/v1/auth/sso/oidc/callback?code=${code}&state=evil`)
      .expect(302);
    expect(new URL(forged.headers.location as string).searchParams.get('error')).toBe('sso_failed');
    const bare = await supertest(app.server)
      .get(`/v1/auth/sso/oidc/callback?code=${code}&state=x`)
      .expect(302);
    expect(new URL(bare.headers.location as string).searchParams.get('error')).toBe('sso_failed');
    expect(await prisma().user.count({ where: { email: 'a@acme.test' } })).toBe(0);
  });

  it('enforces SSO for the domain, with owners as break-glass', async () => {
    const owner = await setup();
    const connId = (await owner.put('/v1/sso', oidcConfig()).expect(200)).body.connection.id;
    // Lockout protection: the admin must have used SSO before requiring it.
    const early = await owner.put('/v1/sso', oidcConfig({ enforce: true })).expect(400);
    expect(early.body.error.message).toMatch(/Sign in once with SSO/);

    // A password user in the domain who is a member (not owner).
    const member = await Client.signup(app, 'pat@acme.test', 'Pat');
    await prisma().membership.create({
      data: { workspaceId: owner.workspaceId, userId: member.userId, role: 'editor' },
    });

    await oidcLogin(connId, 'owner-sub', 'owner@acme.test'); // links the owner's account
    const on = await owner.put('/v1/sso', oidcConfig({ enforce: true })).expect(200);
    expect(on.body.connection.enforce).toBe(true);

    const login = (email: string) =>
      supertest(app.server)
        .post('/v1/auth/login')
        .send({ email, password: 'correct-horse-battery' });
    const blocked = await login('pat@acme.test').expect(403);
    expect(blocked.body.error).toMatchObject({
      code: 'sso_required',
      details: { startUrl: expect.stringContaining(`/v1/auth/sso/start/${connId}`) },
    });
    // A wrong password still says "invalid", so enforcement does not reveal accounts.
    await supertest(app.server)
      .post('/v1/auth/login')
      .send({ email: 'pat@acme.test', password: 'wrong-password-123' })
      .expect(401);
    await login('owner@acme.test').expect(200);
    const signup = await supertest(app.server)
      .post('/v1/auth/signup')
      .send({ email: 'newbie@acme.test', password: 'correct-horse-battery', name: 'N' })
      .expect(403);
    expect(signup.body.error.code).toBe('sso_required');
    await login('free@example.com').expect(401);

    // Downgrading the plan switches SSO off (and with it, enforcement).
    await prisma().subscription.update({
      where: { workspaceId: owner.workspaceId },
      data: { planId: 'pro' },
    });
    await supertest(app.server).get(`/v1/auth/sso/discover?email=x@acme.test`).expect(404);
  });

  it('is limited to admins and Enterprise', async () => {
    const owner = await setup();
    await prisma().subscription.update({
      where: { workspaceId: owner.workspaceId },
      data: { planId: 'pro' },
    });
    expect((await owner.put('/v1/sso', oidcConfig()).expect(402)).body.error.code).toBe(
      'plan_required',
    );
    const editor = await Client.signup(app, 'ed@else.test');
    await prisma().membership.create({
      data: { workspaceId: owner.workspaceId, userId: editor.userId, role: 'editor' },
    });
    editor.workspaceId = owner.workspaceId;
    await editor.get('/v1/sso').expect(403);
  });
});

/* ------------------------------------------------------------------ SAML */

function samlResponse(opts: {
  inResponseTo: string;
  acs: string;
  audience: string;
  nameId: string;
  email?: string;
  sign?: boolean;
}) {
  const now = new Date();
  const later = new Date(now.getTime() + 5 * 60_000);
  const iso = (d: Date) => d.toISOString();
  const aid = `_a${randomUUID()}`;
  const assertion = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${aid}" Version="2.0" IssueInstant="${iso(now)}"><saml:Issuer>${IDP_ENTITY}</saml:Issuer><saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${opts.nameId}</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${opts.inResponseTo}" NotOnOrAfter="${iso(later)}" Recipient="${opts.acs}"/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${iso(new Date(now.getTime() - 60_000))}" NotOnOrAfter="${iso(later)}"><saml:AudienceRestriction><saml:Audience>${opts.audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AuthnStatement AuthnInstant="${iso(now)}" SessionIndex="${aid}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:Password</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>${opts.email ? `<saml:AttributeStatement><saml:Attribute Name="email"><saml:AttributeValue>${opts.email}</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>` : ''}</saml:Assertion>`;
  let signed = assertion;
  if (opts.sign !== false) {
    const sig = new SignedXml({
      privateKey: samlKey,
      publicCert: samlCert,
      signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
      canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
    });
    sig.addReference({
      xpath: "//*[local-name(.)='Assertion']",
      transforms: [
        'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
        'http://www.w3.org/2001/10/xml-exc-c14n#',
      ],
      digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
    });
    sig.computeSignature(assertion, {
      location: { reference: "//*[local-name(.)='Issuer']", action: 'after' },
    });
    signed = sig.getSignedXml();
  }
  const xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_r${randomUUID()}" Version="2.0" IssueInstant="${iso(now)}" Destination="${opts.acs}" InResponseTo="${opts.inResponseTo}"><saml:Issuer>${IDP_ENTITY}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${signed}</samlp:Response>`;
  return Buffer.from(xml).toString('base64');
}

describe('SAML', () => {
  it('accepts a signed assertion for its own request once', async () => {
    const owner = await setup();
    const put = (
      await owner
        .put('/v1/sso', {
          type: 'saml',
          enabled: true,
          saml: { entryPoint: 'https://idp.acme.test/sso', idpIssuer: IDP_ENTITY, cert: samlCert },
        })
        .expect(200)
    ).body;
    expect(put.connection).toMatchObject({ type: 'saml', saml: { hasCert: true } });
    const sp = put.serviceProvider;
    const connId = put.connection.id as string;

    const meta = await supertest(app.server)
      .get(`/v1/auth/sso/saml/${connId}/metadata`)
      .expect(200);
    expect(meta.text).toContain(`entityID="${sp.samlEntityId}"`);
    expect(meta.text).toContain(sp.samlAcsUrl);

    const begin = async () => {
      const start = await supertest(app.server).get(`/v1/auth/sso/start/${connId}`).expect(302);
      const loc = new URL(start.headers.location as string);
      expect(loc.origin).toBe('https://idp.acme.test');
      const req = inflateRawSync(
        Buffer.from(loc.searchParams.get('SAMLRequest')!, 'base64'),
      ).toString();
      return /ID="([^"]+)"/.exec(req)![1]!;
    };
    const post = (SAMLResponse: string) =>
      supertest(app.server)
        .post(`/v1/auth/sso/saml/${connId}/acs`)
        .type('form')
        .send({ SAMLResponse })
        .expect(302);
    const base = { acs: sp.samlAcsUrl, audience: sp.samlEntityId };

    const id1 = await begin();
    const good = samlResponse({
      ...base,
      inResponseTo: id1,
      nameId: 'sam@acme.test',
      email: 'Sam@Acme.test',
    });
    const ok = await post(good);
    expect(new URL(ok.headers.location as string).pathname).toBe('/app');
    expect(String(ok.headers['set-cookie'])).toContain('ct_session=');
    const user = await prisma().user.findUniqueOrThrow({ where: { email: 'sam@acme.test' } });
    expect(
      await prisma().membership.findFirst({
        where: { userId: user.id, workspaceId: owner.workspaceId },
      }),
    ).toMatchObject({ role: 'viewer', provisionedBy: 'sso' });

    // Replaying the same response fails: its request ID was consumed.
    const replay = await post(good);
    expect(new URL(replay.headers.location as string).searchParams.get('error')).toBe('sso_failed');

    // Unsolicited, unsigned, tampered and wrong-audience responses all fail.
    const bad = [
      samlResponse({ ...base, inResponseTo: '_never_sent', nameId: 'u@acme.test' }),
      samlResponse({ ...base, inResponseTo: await begin(), nameId: 'u@acme.test', sign: false }),
      Buffer.from(
        Buffer.from(
          samlResponse({ ...base, inResponseTo: await begin(), nameId: 'u@acme.test' }),
          'base64',
        )
          .toString()
          .replace('u@acme.test', 'boss@acme.test'),
      ).toString('base64'),
      samlResponse({
        ...base,
        audience: 'https://elsewhere',
        inResponseTo: await begin(),
        nameId: 'u@acme.test',
      }),
    ];
    for (const r of bad) {
      const res = await post(r);
      expect(new URL(res.headers.location as string).searchParams.get('error')).toBe('sso_failed');
    }
    expect(
      await prisma().user.count({ where: { email: { in: ['u@acme.test', 'boss@acme.test'] } } }),
    ).toBe(0);

    // Outside the verified domain.
    const foreign = await post(
      samlResponse({ ...base, inResponseTo: await begin(), nameId: 'x@evil.test' }),
    );
    expect(new URL(foreign.headers.location as string).searchParams.get('error')).toBe(
      'sso_domain',
    );
  });
});
