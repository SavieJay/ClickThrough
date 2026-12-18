import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import supertest from 'supertest';
import type { FastifyInstance } from 'fastify';
import { Client, makeApp, resetDb } from './helpers';
import type { ConsoleMailer } from '../src/services/mailer';

let app: FastifyInstance;
let mailer: ConsoleMailer;
beforeAll(async () => {
  ({ app, mailer } = await makeApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(resetDb);

async function inviteAndJoin(owner: Client, email: string, role: string) {
  const inv = await owner.post('/v1/invitations', { email, role }).expect(201);
  expect(mailer.outbox.at(-1)?.text).toContain(inv.body.token);
  const member = new Client(app);
  const res = await member.agent
    .post('/v1/invitations/accept')
    .send({ token: inv.body.token, name: email.split('@')[0], password: 'correct-horse-battery' })
    .expect(200);
  member.csrf = res.body.csrfToken;
  member.workspaceId = owner.workspaceId;
  return member;
}

describe('invitations and RBAC', () => {
  it('invites a member who joins with the invited role', async () => {
    const owner = await Client.signup(app, 'owner@example.com');
    const editor = await inviteAndJoin(owner, 'ed@example.com', 'editor');
    const members = await editor.get('/v1/members').expect(200);
    expect(members.body.map((m: { role: string }) => m.role).sort()).toEqual(['editor', 'owner']);
  });

  it('enforces role permissions', async () => {
    const owner = await Client.signup(app, 'owner@example.com');
    const viewer = await inviteAndJoin(owner, 'v@example.com', 'viewer');
    const editor = await inviteAndJoin(owner, 'e@example.com', 'editor');
    const admin = await inviteAndJoin(owner, 'a@example.com', 'admin');

    await viewer.get('/v1/workspace').expect(200);
    await viewer.patch('/v1/workspace', { name: 'x' }).expect(403);
    await editor.post('/v1/invitations', { email: 'n@example.com', role: 'viewer' }).expect(403);
    await editor.get('/v1/audit-logs').expect(403);
    await admin.get('/v1/audit-logs').expect(200);
    // Admins can't create owners or delete the workspace.
    await admin.post('/v1/invitations', { email: 'o2@example.com', role: 'owner' }).expect(403);
    await admin.delete('/v1/workspace').expect(403);
  });

  it('prevents removing the last owner and role escalation', async () => {
    const owner = await Client.signup(app, 'owner@example.com');
    const admin = await inviteAndJoin(owner, 'a@example.com', 'admin');
    const members = (await owner.get('/v1/members').expect(200)).body as {
      id: string;
      role: string;
    }[];
    const ownerMember = members.find((m) => m.role === 'owner')!;
    const adminMember = members.find((m) => m.role === 'admin')!;
    await admin.patch(`/v1/members/${ownerMember.id}`, { role: 'viewer' }).expect(403);
    await admin.patch(`/v1/members/${adminMember.id}`, { role: 'owner' }).expect(403);
    await owner.patch(`/v1/members/${ownerMember.id}`, { role: 'admin' }).expect(409);
    await owner.patch(`/v1/members/${adminMember.id}`, { role: 'editor' }).expect(200);
  });

  it('rejects reused or revoked invitations', async () => {
    const owner = await Client.signup(app, 'owner@example.com');
    const inv = await owner
      .post('/v1/invitations', { email: 'x@example.com', role: 'editor' })
      .expect(201);
    await owner.delete(`/v1/invitations/${inv.body.id}`).expect(204);
    await supertest(app.server)
      .post('/v1/invitations/accept')
      .send({ token: inv.body.token, name: 'X', password: 'correct-horse-battery' })
      .expect(404);
  });

  it('requires the invited email when signed in', async () => {
    const owner = await Client.signup(app, 'owner@example.com');
    const other = await Client.signup(app, 'other@example.com');
    const inv = await owner
      .post('/v1/invitations', { email: 'x@example.com', role: 'editor' })
      .expect(201);
    await other.post('/v1/invitations/accept', { token: inv.body.token }).expect(403);
  });

  it('writes an audit log', async () => {
    const owner = await Client.signup(app, 'owner@example.com');
    await owner.post('/v1/invitations', { email: 'x@example.com', role: 'editor' }).expect(201);
    const logs = await owner.get('/v1/audit-logs').expect(200);
    expect(logs.body.data.map((l: { action: string }) => l.action)).toEqual(
      expect.arrayContaining(['workspace.create', 'member.invite']),
    );
  });
});

describe('API keys', () => {
  it('authenticates with scopes and can be revoked', async () => {
    const owner = await Client.signup(app, 'owner@example.com');
    const created = await owner
      .post('/v1/api-keys', { name: 'CI', scopes: ['videos:read'] })
      .expect(201);
    const key: string = created.body.key;
    expect(key).toMatch(/^ctk_/);
    const api = supertest(app.server);
    const ws = await api.get('/v1/workspace').set('authorization', `Bearer ${key}`).expect(200);
    expect(ws.body.id).toBe(owner.workspaceId);
    // Scope does not grant audit:read.
    await api.get('/v1/audit-logs').set('authorization', `Bearer ${key}`).expect(403);
    await api.get('/v1/workspace').set('authorization', 'Bearer ctk_bogusbogusbogus').expect(401);
    await owner.delete(`/v1/api-keys/${created.body.id}`).expect(204);
    await api.get('/v1/workspace').set('authorization', `Bearer ${key}`).expect(401);
  });
});
