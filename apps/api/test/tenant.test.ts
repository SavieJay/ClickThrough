import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Client, makeApp, resetDb } from './helpers';
import { prisma } from '../src/lib/db';
import { forWorkspace, TenantViolationError } from '../src/lib/tenant';

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(resetDb);

describe('tenant isolation', () => {
  it('rejects requests for a workspace the user is not a member of', async () => {
    const a = await Client.signup(app, 'a@example.com');
    const b = await Client.signup(app, 'b@example.com');
    a.workspaceId = b.workspaceId;
    await a.get('/v1/workspace').expect(403);
    await a.get('/v1/members').expect(403);
  });

  it('cannot touch another tenant’s rows by id', async () => {
    const a = await Client.signup(app, 'a@example.com');
    const b = await Client.signup(app, 'b@example.com');
    const inv = await b
      .post('/v1/invitations', { email: 'z@example.com', role: 'viewer' })
      .expect(201);
    const bMembers = (await b.get('/v1/members').expect(200)).body as { id: string }[];
    // A is an owner of its own workspace but targets B's ids.
    await a.delete(`/v1/invitations/${inv.body.id}`).expect(404);
    await a.patch(`/v1/members/${bMembers[0]!.id}`, { role: 'viewer' }).expect(404);
    await a.delete(`/v1/members/${bMembers[0]!.id}`).expect(404);
  });

  it('scopes queries and writes in the tenant client', async () => {
    const a = await Client.signup(app, 'a@example.com');
    const b = await Client.signup(app, 'b@example.com');
    const dbA = forWorkspace(prisma(), a.workspaceId);
    await prisma().folder.create({ data: { workspaceId: b.workspaceId, name: 'B folder' } });
    const created = await dbA.folder.create({
      data: { workspaceId: a.workspaceId, name: 'A folder' },
    });
    expect(created.workspaceId).toBe(a.workspaceId);
    const visible = await dbA.folder.findMany();
    expect(visible.map((f) => f.name)).toEqual(['A folder']);
    await expect(
      dbA.folder.create({ data: { workspaceId: b.workspaceId, name: 'sneaky' } }),
    ).rejects.toBeInstanceOf(TenantViolationError);
    const bFolder = await prisma().folder.findFirstOrThrow({
      where: { workspaceId: b.workspaceId },
    });
    expect(await dbA.folder.findUnique({ where: { id: bFolder.id } })).toBeNull();
    const { count } = await dbA.folder.deleteMany({ where: { id: bFolder.id } });
    expect(count).toBe(0);
  });
});
