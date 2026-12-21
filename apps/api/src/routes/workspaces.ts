import type { FastifyPluginAsync } from 'fastify';
import {
  acceptInviteSchema,
  canAssignRole,
  createApiKeySchema,
  createWorkspaceSchema,
  inviteSchema,
  paginationSchema,
  updateMemberSchema,
  updateWorkspaceSchema,
} from '@clickthrough/shared';
import { z } from 'zod';
import { prisma } from '../lib/db';
import { env } from '../lib/env';
import { hashPassword, randomToken, sha256 } from '../lib/crypto';
import { parse } from '../lib/validate';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../lib/errors';
import {
  API_KEY_PREFIX,
  auditActor,
  createSession,
  requireUser,
  requireWorkspace,
} from '../plugins/auth';
import { createWorkspace } from '../services/workspaces';
import { audit } from '../services/audit';
import type { Mailer } from '../services/mailer';
import { assertLimit } from '../services/billing';
import { shareOrigin } from '../services/custom-domains';
import { effectivePlan, hasFeature } from '../services/entitlements';

const INVITE_TTL_DAYS = 7;

const workspaceRoutes =
  (mailer: Mailer): FastifyPluginAsync =>
  async (app) => {
    // ── Workspaces ──────────────────────────────────────────────────────────
    app.post('/workspaces', { preHandler: requireUser }, async (req, reply) => {
      const { name } = parse(createWorkspaceSchema, req.body);
      if (req.principal?.kind !== 'user') throw unauthorized();
      const ws = await createWorkspace(req.principal.user.id, name);
      await audit(
        { workspaceId: ws.id, actorId: req.principal.user.id, ip: req.ip },
        'workspace.create',
        {
          type: 'workspace',
          id: ws.id,
        },
      );
      return reply.code(201).send(ws);
    });

    app.get('/workspace', { preHandler: requireWorkspace('workspace:read') }, async (req) => {
      const ws = await prisma().workspace.findUniqueOrThrow({
        where: { id: req.ctx.workspaceId },
        include: { subscription: { include: { plan: true } } },
      });
      const { customDomainToken: _token, ...rest } = ws;
      return {
        ...rest,
        role: req.ctx.role,
        shareOrigin: await shareOrigin(ws.id),
        features: (await effectivePlan(ws.id)).features,
      };
    });

    app.patch('/workspace', { preHandler: requireWorkspace('workspace:update') }, async (req) => {
      const input = parse(updateWorkspaceSchema, req.body);
      const ws = await prisma().workspace.update({
        where: { id: req.ctx.workspaceId },
        data: input,
      });
      await audit(auditActor(req), 'workspace.update', { type: 'workspace', id: ws.id }, input);
      return ws;
    });

    app.delete(
      '/workspace',
      { preHandler: requireWorkspace('workspace:delete') },
      async (req, reply) => {
        await prisma().workspace.delete({ where: { id: req.ctx.workspaceId } });
        return reply.code(204).send();
      },
    );

    // ── Members ─────────────────────────────────────────────────────────────
    app.get('/members', { preHandler: requireWorkspace('member:read') }, async (req) => {
      const members = await req.ctx.db.membership.findMany({
        include: { user: { select: { id: true, email: true, name: true, avatarUrl: true } } },
        orderBy: { createdAt: 'asc' },
      });
      return members.map((m) => ({
        id: m.id,
        role: m.role,
        active: m.active,
        provisionedBy: m.provisionedBy,
        createdAt: m.createdAt,
        user: m.user,
      }));
    });

    app.patch<{ Params: { id: string } }>(
      '/members/:id',
      { preHandler: requireWorkspace('member:update') },
      async (req) => {
        const { role } = parse(updateMemberSchema, req.body);
        const member = await req.ctx.db.membership.findUnique({ where: { id: req.params.id } });
        if (!member) throw notFound('Member');
        const actorRole = req.ctx.role ?? 'admin';
        // You can't change someone ranked above you, nor promote beyond your own role.
        if (!canAssignRole(actorRole, member.role) || !canAssignRole(actorRole, role))
          throw forbidden();
        if (member.role === 'owner' && role !== 'owner')
          await assertAnotherOwner(req.ctx.workspaceId, member.id);
        const updated = await req.ctx.db.membership.update({
          where: { id: member.id },
          data: { role },
        });
        await audit(
          auditActor(req),
          'member.role_change',
          { type: 'membership', id: member.id },
          {
            from: member.role,
            to: role,
          },
        );
        return updated;
      },
    );

    app.delete<{ Params: { id: string } }>(
      '/members/:id',
      { preHandler: requireWorkspace('member:remove') },
      async (req, reply) => {
        const member = await req.ctx.db.membership.findUnique({ where: { id: req.params.id } });
        if (!member) throw notFound('Member');
        if (!canAssignRole(req.ctx.role ?? 'admin', member.role)) throw forbidden();
        if (member.role === 'owner') await assertAnotherOwner(req.ctx.workspaceId, member.id);
        await req.ctx.db.membership.delete({ where: { id: member.id } });
        await audit(auditActor(req), 'member.remove', { type: 'membership', id: member.id });
        return reply.code(204).send();
      },
    );

    // ── Invitations ─────────────────────────────────────────────────────────
    app.get('/invitations', { preHandler: requireWorkspace('member:invite') }, async (req) => {
      return req.ctx.db.invitation.findMany({
        where: { acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      });
    });

    app.post(
      '/invitations',
      { preHandler: requireWorkspace('member:invite') },
      async (req, reply) => {
        const { email, role } = parse(inviteSchema, req.body);
        if (!canAssignRole(req.ctx.role ?? 'admin', role))
          throw forbidden('You cannot invite at that role');
        const existingMember = await req.ctx.db.membership.findFirst({
          where: { user: { email } },
        });
        if (existingMember) throw conflict('That person is already a member');
        const pending = await req.ctx.db.invitation.findFirst({
          where: { email, acceptedAt: null, expiresAt: { gt: new Date() } },
        });
        if (!pending) await assertLimit(req.ctx.workspaceId, 'seats');
        const token = randomToken(32);
        const invitation = await req.ctx.db.invitation.create({
          data: {
            workspaceId: req.ctx.workspaceId,
            email,
            role,
            tokenHash: sha256(token),
            invitedById: req.ctx.actorType === 'user' ? req.ctx.actorId : null,
            expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000),
          },
        });
        const ws = await prisma().workspace.findUniqueOrThrow({
          where: { id: req.ctx.workspaceId },
        });
        const link = `${env().WEB_ORIGIN}/invite/${token}`;
        await mailer.send({
          to: email,
          subject: `You've been invited to ${ws.name} on ClickThrough`,
          text: `You've been invited to join ${ws.name} as ${role}.\n\nAccept: ${link}\n\nThis link expires in ${INVITE_TTL_DAYS} days.`,
        });
        await audit(
          auditActor(req),
          'member.invite',
          { type: 'invitation', id: invitation.id },
          { email, role },
        );
        // The token is only returned in non-production to make local testing easy.
        return reply.code(201).send({
          id: invitation.id,
          email,
          role,
          expiresAt: invitation.expiresAt,
          ...(env().NODE_ENV !== 'production' ? { token } : {}),
        });
      },
    );

    app.delete<{ Params: { id: string } }>(
      '/invitations/:id',
      { preHandler: requireWorkspace('member:invite') },
      async (req, reply) => {
        const { count } = await req.ctx.db.invitation.updateMany({
          where: { id: req.params.id, acceptedAt: null },
          data: { revokedAt: new Date() },
        });
        if (!count) throw notFound('Invitation');
        await audit(auditActor(req), 'member.invite_revoke', {
          type: 'invitation',
          id: req.params.id,
        });
        return reply.code(204).send();
      },
    );

    /** Look up an invitation by token (shown on the accept page). */
    app.get<{ Params: { token: string } }>('/invitations/token/:token', async (req) => {
      const inv = await findValidInvitation(req.params.token);
      const ws = await prisma().workspace.findUniqueOrThrow({ where: { id: inv.workspaceId } });
      const hasAccount = !!(await prisma().user.findUnique({ where: { email: inv.email } }));
      return {
        email: inv.email,
        role: inv.role,
        workspace: { id: ws.id, name: ws.name },
        hasAccount,
      };
    });

    /**
     * Accept an invitation. A signed-in user must have the invited email. Someone
     * without an account supplies a name and password and is signed in.
     */
    app.post('/invitations/accept', { config: { csrf: false } }, async (req, reply) => {
      const input = parse(acceptInviteSchema, req.body);
      const inv = await findValidInvitation(input.token);
      const db = prisma();
      let userId: string;
      let signIn = false;

      if (req.principal?.kind === 'user') {
        if (req.principal.user.email !== inv.email) {
          throw forbidden('This invitation was sent to a different email address');
        }
        userId = req.principal.user.id;
      } else {
        const existing = await db.user.findUnique({ where: { email: inv.email } });
        if (existing) throw unauthorized('Sign in to accept this invitation');
        if (!input.password || !input.name) throw badRequest('name and password are required');
        const user = await db.user.create({
          data: {
            email: inv.email,
            name: input.name,
            passwordHash: await hashPassword(input.password),
            emailVerified: new Date(), // receiving the invite proves the address
          },
        });
        userId = user.id;
        signIn = true;
      }

      await db.$transaction([
        db.membership.upsert({
          where: { workspaceId_userId: { workspaceId: inv.workspaceId, userId } },
          create: { workspaceId: inv.workspaceId, userId, role: inv.role },
          update: {},
        }),
        db.invitation.update({ where: { id: inv.id }, data: { acceptedAt: new Date() } }),
      ]);
      const session = signIn ? await createSession(reply, req, userId) : null;
      await audit({ workspaceId: inv.workspaceId, actorId: userId, ip: req.ip }, 'member.join', {
        type: 'invitation',
        id: inv.id,
      });
      return { workspaceId: inv.workspaceId, role: inv.role, csrfToken: session?.csrfToken };
    });

    // ── API keys ────────────────────────────────────────────────────────────
    app.get('/api-keys', { preHandler: requireWorkspace('apikey:manage') }, async (req) => {
      return req.ctx.db.apiKey.findMany({
        where: { revokedAt: null },
        select: {
          id: true,
          name: true,
          prefix: true,
          scopes: true,
          lastUsedAt: true,
          expiresAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      });
    });

    app.post('/api-keys', { preHandler: requireWorkspace('apikey:manage') }, async (req, reply) => {
      const input = parse(createApiKeySchema, req.body);
      const secret = `${API_KEY_PREFIX}${randomToken(32).replace(/[-_]/g, 'x')}`;
      const key = await req.ctx.db.apiKey.create({
        data: {
          workspaceId: req.ctx.workspaceId,
          name: input.name,
          scopes: input.scopes,
          prefix: secret.slice(0, API_KEY_PREFIX.length + 8),
          keyHash: sha256(secret),
          expiresAt: input.expiresAt ?? null,
          createdById: req.ctx.actorType === 'user' ? req.ctx.actorId : null,
        },
      });
      await audit(
        auditActor(req),
        'apikey.create',
        { type: 'api_key', id: key.id },
        { scopes: input.scopes },
      );
      // The full key is shown exactly once.
      return reply
        .code(201)
        .send({ id: key.id, name: key.name, prefix: key.prefix, scopes: key.scopes, key: secret });
    });

    app.delete<{ Params: { id: string } }>(
      '/api-keys/:id',
      { preHandler: requireWorkspace('apikey:manage') },
      async (req, reply) => {
        const { count } = await req.ctx.db.apiKey.updateMany({
          where: { id: req.params.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        if (!count) throw notFound('API key');
        await audit(auditActor(req), 'apikey.revoke', { type: 'api_key', id: req.params.id });
        return reply.code(204).send();
      },
    );

    // ── Audit log ───────────────────────────────────────────────────────────
    app.get('/audit-logs', { preHandler: requireWorkspace('audit:read') }, async (req) => {
      const q = parse(
        paginationSchema.extend({ action: z.string().max(100).optional() }),
        req.query,
      );
      // Everything is always recorded; plans without the audit_log feature see the last week.
      const full = await hasFeature(req.ctx.workspaceId, 'audit_log');
      const since = full ? undefined : new Date(Date.now() - 7 * 86_400_000);
      const rows = await req.ctx.db.auditLog.findMany({
        where: {
          ...(q.action ? { action: q.action } : {}),
          ...(since ? { createdAt: { gte: since } } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
        include: { actor: { select: { id: true, email: true, name: true } } },
      });
      const hasMore = rows.length > q.limit;
      const data = hasMore ? rows.slice(0, q.limit) : rows;
      return {
        data,
        nextCursor: hasMore ? data[data.length - 1]!.id : null,
        historyDays: full ? null : 7,
      };
    });
  };

async function findValidInvitation(token: string) {
  const inv = await prisma().invitation.findUnique({ where: { tokenHash: sha256(token) } });
  if (!inv || inv.revokedAt || inv.acceptedAt || inv.expiresAt < new Date()) {
    throw notFound('Invitation');
  }
  return inv;
}

async function assertAnotherOwner(workspaceId: string, excludingMembershipId: string) {
  const others = await prisma().membership.count({
    where: { workspaceId, role: 'owner', id: { not: excludingMembershipId } },
  });
  if (others === 0) throw conflict('A workspace must keep at least one owner');
}

export default workspaceRoutes;
