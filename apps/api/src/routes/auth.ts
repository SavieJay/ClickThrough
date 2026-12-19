import type { FastifyPluginAsync } from 'fastify';
import { loginSchema, signupSchema } from '@clickthrough/shared';
import { prisma } from '../lib/db';
import { hashPassword, verifyPassword } from '../lib/crypto';
import { parse } from '../lib/validate';
import { conflict, unauthorized } from '../lib/errors';
import { createSession, destroySession, requireUser } from '../plugins/auth';
import { createWorkspace } from '../services/workspaces';
import { audit } from '../services/audit';
import { assertNotSsoEnforced } from '../services/sso';

// A fixed hash so that login timing doesn't reveal whether an email exists.
const DUMMY_HASH =
  'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(64).toString('base64');

const authRoutes: FastifyPluginAsync = async (app) => {
  const strictLimit = { rateLimit: { max: 10, timeWindow: '1 minute' } };

  app.post('/signup', { config: { csrf: false, ...strictLimit } }, async (req, reply) => {
    const input = parse(signupSchema, req.body);
    const db = prisma();
    if (await db.user.findUnique({ where: { email: input.email } })) {
      throw conflict('An account with this email already exists');
    }
    await assertNotSsoEnforced(input.email);
    const passwordHash = await hashPassword(input.password);
    const { user, workspace } = await db.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { email: input.email, name: input.name, passwordHash },
      });
      const workspace = await createWorkspace(
        user.id,
        input.workspaceName ?? `${input.name.split(' ')[0]}'s workspace`,
        tx,
      );
      return { user, workspace };
    });
    const { csrfToken } = await createSession(reply, req, user.id);
    await audit({ workspaceId: workspace.id, actorId: user.id, ip: req.ip }, 'workspace.create', {
      type: 'workspace',
      id: workspace.id,
    });
    return reply.code(201).send({
      user: { id: user.id, email: user.email, name: user.name },
      workspace: { id: workspace.id, name: workspace.name, slug: workspace.slug },
      csrfToken,
    });
  });

  app.post('/login', { config: { csrf: false, ...strictLimit } }, async (req, reply) => {
    const input = parse(loginSchema, req.body);
    const user = await prisma().user.findUnique({ where: { email: input.email } });
    const ok = await verifyPassword(input.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.passwordHash || !ok || !user.active) {
      throw unauthorized('Invalid email or password');
    }
    // Checked only after the password, so this does not reveal which emails have accounts.
    await assertNotSsoEnforced(user.email, user.id);
    const { csrfToken } = await createSession(reply, req, user.id);
    await audit({ actorId: user.id, ip: req.ip }, 'auth.login');
    return { user: { id: user.id, email: user.email, name: user.name }, csrfToken };
  });

  app.post('/logout', async (req, reply) => {
    await destroySession(reply, req);
    return reply.code(204).send();
  });

  app.get('/me', { preHandler: requireUser }, async (req) => {
    if (req.principal?.kind !== 'user') throw unauthorized();
    const { user, session } = req.principal;
    const memberships = await prisma().membership.findMany({
      where: { userId: user.id, active: true },
      include: { workspace: { select: { id: true, name: true, slug: true, logoUrl: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return {
      user: { id: user.id, email: user.email, name: user.name, avatarUrl: user.avatarUrl },
      csrfToken: session.csrfToken,
      workspaces: memberships.map((m) => ({ ...m.workspace, role: m.role })),
    };
  });
};

export default authRoutes;
