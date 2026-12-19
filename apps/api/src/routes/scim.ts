import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { Membership, ScimToken, User } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/db';
import { env } from '../lib/env';
import { randomToken, sha256 } from '../lib/crypto';
import { HttpError, notFound } from '../lib/errors';
import { parse } from '../lib/validate';
import { auditActor, requireWorkspace } from '../plugins/auth';
import { audit } from '../services/audit';
import { assertFeature, assertLimit } from '../services/billing';
import { hasFeature } from '../services/entitlements';
import { emailDomain } from '../services/sso';

/**
 * SCIM 2.0 (RFC 7643/7644) user provisioning, Users resource only. A SCIM "User" is a
 * person's membership in this workspace: its id is the membership id. Deprovisioning
 * deactivates the membership rather than deleting the person's account or history.
 * Like SSO, SCIM can only provision addresses in the workspace's verified domains.
 */

export const SCIM_TOKEN_PREFIX = 'ctscim_';
const SCHEMA_USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const SCHEMA_LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const SCHEMA_ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
const SCHEMA_PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

class ScimError extends HttpError {
  constructor(
    status: number,
    message: string,
    public scimType?: string,
  ) {
    super(status, 'scim_error', message);
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    scim?: { workspaceId: string; token: ScimToken };
  }
}

type Member = Membership & { user: User };

const base = () => `${env().API_ORIGIN}/scim/v2`;

function toScimUser(m: Member) {
  const [givenName, ...rest] = (m.user.name ?? '').split(' ');
  return {
    schemas: [SCHEMA_USER],
    id: m.id,
    externalId: m.scimExternalId ?? undefined,
    userName: m.user.email,
    displayName: m.user.name ?? undefined,
    name: m.user.name
      ? { formatted: m.user.name, givenName, familyName: rest.join(' ') }
      : undefined,
    emails: [{ value: m.user.email, type: 'work', primary: true }],
    active: m.active,
    meta: {
      resourceType: 'User',
      created: m.createdAt.toISOString(),
      lastModified: m.createdAt.toISOString(),
      location: `${base()}/Users/${m.id}`,
    },
  };
}

const userSchema = z.object({
  userName: z.string().email().max(320),
  externalId: z.string().max(255).optional(),
  displayName: z.string().max(200).optional(),
  name: z
    .object({
      formatted: z.string().max(200).optional(),
      givenName: z.string().max(100).optional(),
      familyName: z.string().max(100).optional(),
    })
    .optional(),
  emails: z
    .array(z.object({ value: z.string().email(), primary: z.boolean().optional() }))
    .optional(),
  active: z.boolean().optional(),
});
type ScimUserInput = z.infer<typeof userSchema>;

const displayName = (u: Partial<ScimUserInput>) =>
  u.displayName ??
  u.name?.formatted ??
  ([u.name?.givenName, u.name?.familyName].filter(Boolean).join(' ') || undefined);

async function authenticate(req: FastifyRequest) {
  const authz = req.headers.authorization ?? '';
  const token = authz.startsWith('Bearer ') ? authz.slice(7).trim() : '';
  if (!token.startsWith(SCIM_TOKEN_PREFIX))
    throw new ScimError(401, 'Missing or invalid bearer token');
  const row = await prisma().scimToken.findUnique({ where: { tokenHash: sha256(token) } });
  if (!row || row.revokedAt) throw new ScimError(401, 'Missing or invalid bearer token');
  if (!(await hasFeature(row.workspaceId, 'sso')))
    throw new ScimError(403, 'SCIM provisioning requires the Enterprise plan');
  req.scim = { workspaceId: row.workspaceId, token: row };
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000)
    await prisma().scimToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
}

const actor = (req: FastifyRequest) => ({
  workspaceId: req.scim!.workspaceId,
  actorType: 'system' as const,
  ip: req.ip,
});

async function findMember(req: FastifyRequest, id: string): Promise<Member> {
  const m = await prisma().membership.findFirst({
    where: { id, workspaceId: req.scim!.workspaceId },
    include: { user: true },
  });
  if (!m) throw new ScimError(404, 'User not found');
  return m;
}

/** Apply changes to a member. Owners cannot be changed through SCIM. */
async function applyChanges(
  req: FastifyRequest,
  m: Member,
  changes: { active?: boolean; name?: string; externalId?: string | null },
) {
  if (m.role === 'owner' && changes.active === false)
    throw new ScimError(400, 'Workspace owners cannot be deactivated through SCIM', 'mutability');
  if (changes.name !== undefined && changes.name !== m.user.name) {
    // Profiles are global: only rename people in this workspace's verified domains.
    const managed = await prisma().verifiedDomain.findFirst({
      where: {
        workspaceId: m.workspaceId,
        domain: emailDomain(m.user.email),
        verifiedAt: { not: null },
      },
    });
    if (managed)
      await prisma().user.update({
        where: { id: m.user.id },
        data: { name: changes.name || null },
      });
  }
  const updated = await prisma().membership.update({
    where: { id: m.id },
    data: {
      ...(changes.active !== undefined ? { active: changes.active } : {}),
      ...(changes.externalId !== undefined ? { scimExternalId: changes.externalId } : {}),
    },
    include: { user: true },
  });
  if (changes.active !== undefined && changes.active !== m.active)
    await audit(
      actor(req),
      changes.active ? 'scim.user_reactivate' : 'scim.user_deactivate',
      {
        type: 'membership',
        id: m.id,
      },
      { email: m.user.email, scimTokenId: req.scim!.token.id },
    );
  return updated;
}

const send = (reply: FastifyReply, status: number, body: unknown) =>
  reply.code(status).type('application/scim+json').send(body);

/** Mounted at /scim/v2 (outside /v1, as IdPs expect). */
export const scimRoutes: FastifyPluginAsync = async (app) => {
  app.addContentTypeParser(
    ['application/scim+json', 'application/json'],
    { parseAs: 'string', bodyLimit: 256 * 1024 },
    (_req, body, done) => {
      try {
        done(null, body ? JSON.parse(body as string) : {});
      } catch {
        done(new ScimError(400, 'Invalid JSON', 'invalidSyntax'), undefined);
      }
    },
  );
  app.setErrorHandler((err, req, reply) => {
    let status = 500;
    let detail = 'Internal server error';
    let scimType: string | undefined;
    if (err instanceof ScimError) {
      status = err.statusCode;
      detail = err.message;
      scimType = err.scimType;
    } else if (err instanceof HttpError) {
      status = err.statusCode;
      detail = err.message;
    } else if (err instanceof z.ZodError) {
      status = 400;
      detail = err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      scimType = 'invalidValue';
    } else if ((err as { statusCode?: number }).statusCode === 429) {
      status = 429;
      detail = 'Too many requests';
    } else {
      req.log.error({ err }, 'scim error');
    }
    return send(reply, status, {
      schemas: [SCHEMA_ERROR],
      status: String(status),
      detail,
      scimType,
    });
  });
  const opts = { preHandler: authenticate, config: { csrf: false } };

  app.get('/ServiceProviderConfig', opts, async (_req, reply) =>
    send(reply, 200, {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: 200 },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [
        { type: 'oauthbearertoken', name: 'Bearer token', description: 'Workspace SCIM token' },
      ],
    }),
  );
  app.get('/ResourceTypes', opts, async (_req, reply) =>
    send(reply, 200, {
      schemas: [SCHEMA_LIST],
      totalResults: 1,
      Resources: [
        {
          schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'],
          id: 'User',
          name: 'User',
          endpoint: '/Users',
          schema: SCHEMA_USER,
        },
      ],
    }),
  );
  app.get('/Schemas', opts, async (_req, reply) =>
    send(reply, 200, {
      schemas: [SCHEMA_LIST],
      totalResults: 1,
      Resources: [
        {
          id: SCHEMA_USER,
          name: 'User',
          attributes: ['userName', 'name', 'displayName', 'emails', 'active', 'externalId'].map(
            (name) => ({ name, mutability: name === 'userName' ? 'immutable' : 'readWrite' }),
          ),
        },
      ],
    }),
  );

  app.get<{ Querystring: { filter?: string; startIndex?: string; count?: string } }>(
    '/Users',
    opts,
    async (req, reply) => {
      const where: Record<string, unknown> = { workspaceId: req.scim!.workspaceId };
      if (req.query.filter) {
        const m = /^\s*(userName|externalId|emails(?:\.value)?)\s+eq\s+"([^"]*)"\s*$/i.exec(
          req.query.filter,
        );
        if (!m)
          throw new ScimError(
            400,
            'Only "userName eq", "externalId eq" and "emails eq" filters are supported',
            'invalidFilter',
          );
        const field = m[1]!.toLowerCase();
        if (field === 'externalid') where.scimExternalId = m[2];
        else where.user = { email: m[2]!.toLowerCase() };
      }
      const startIndex = Math.max(1, Number(req.query.startIndex) || 1);
      const count = Math.min(200, Math.max(0, Number(req.query.count ?? 100) || 0));
      const [total, rows] = await Promise.all([
        prisma().membership.count({ where }),
        prisma().membership.findMany({
          where,
          include: { user: true },
          orderBy: { createdAt: 'asc' },
          skip: startIndex - 1,
          take: count,
        }),
      ]);
      return send(reply, 200, {
        schemas: [SCHEMA_LIST],
        totalResults: total,
        startIndex,
        itemsPerPage: rows.length,
        Resources: rows.map(toScimUser),
      });
    },
  );

  app.post('/Users', opts, async (req, reply) => {
    const input = parse(userSchema, req.body);
    const workspaceId = req.scim!.workspaceId;
    const email = input.userName.toLowerCase();
    const domain = emailDomain(email);
    const owned = await prisma().verifiedDomain.findFirst({
      where: { workspaceId, domain, verifiedAt: { not: null } },
    });
    if (!owned)
      throw new ScimError(
        400,
        `${domain} is not a verified domain of this workspace`,
        'invalidValue',
      );
    const existingUser = await prisma().user.findUnique({ where: { email } });
    if (existingUser) {
      const dup = await prisma().membership.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: existingUser.id } },
      });
      if (dup) throw new ScimError(409, 'User already exists in this workspace', 'uniqueness');
    }
    try {
      await assertLimit(workspaceId, 'seats');
    } catch (err) {
      throw new ScimError(403, (err as Error).message);
    }
    const conn = await prisma().ssoConnection.findUnique({ where: { workspaceId } });
    const role = conn && conn.defaultRole !== 'owner' ? conn.defaultRole : 'viewer';
    const m = await prisma().$transaction(async (tx) => {
      const user =
        existingUser ??
        (await tx.user.create({
          data: { email, name: displayName(input) ?? null, emailVerified: new Date() },
        }));
      return tx.membership.create({
        data: {
          workspaceId,
          userId: user.id,
          role,
          active: input.active ?? true,
          scimExternalId: input.externalId ?? null,
          provisionedBy: 'scim',
        },
        include: { user: true },
      });
    });
    await audit(
      actor(req),
      'scim.user_create',
      { type: 'membership', id: m.id },
      {
        email,
        role,
        scimTokenId: req.scim!.token.id,
      },
    );
    reply.header('location', `${base()}/Users/${m.id}`);
    return send(reply, 201, toScimUser(m));
  });

  app.get<{ Params: { id: string } }>('/Users/:id', opts, async (req, reply) =>
    send(reply, 200, toScimUser(await findMember(req, req.params.id))),
  );

  app.put<{ Params: { id: string } }>('/Users/:id', opts, async (req, reply) => {
    const input = parse(userSchema, req.body);
    const m = await findMember(req, req.params.id);
    if (input.userName.toLowerCase() !== m.user.email)
      throw new ScimError(400, 'userName cannot be changed', 'mutability');
    const updated = await applyChanges(req, m, {
      active: input.active ?? true,
      name: displayName(input),
      externalId: input.externalId ?? null,
    });
    return send(reply, 200, toScimUser(updated));
  });

  const patchSchema = z.object({
    schemas: z.array(z.string()).optional(),
    Operations: z
      .array(
        z.object({
          op: z.string().transform((s) => s.toLowerCase()),
          path: z.string().optional(),
          value: z.unknown().optional(),
        }),
      )
      .min(1)
      .max(50),
  });

  app.patch<{ Params: { id: string } }>('/Users/:id', opts, async (req, reply) => {
    const body = parse(patchSchema, req.body);
    if (body.schemas && !body.schemas.includes(SCHEMA_PATCH))
      throw new ScimError(400, 'Expected a PatchOp request', 'invalidSyntax');
    const m = await findMember(req, req.params.id);
    const changes: { active?: boolean; name?: string; externalId?: string | null } = {};
    const asBool = (v: unknown) =>
      typeof v === 'boolean' ? v : typeof v === 'string' ? v.toLowerCase() === 'true' : undefined;
    let given: string | undefined;
    let family: string | undefined;
    const set = (path: string, value: unknown) => {
      switch (path.toLowerCase()) {
        case 'active': {
          const b = asBool(value);
          if (b === undefined) throw new ScimError(400, 'active must be a boolean', 'invalidValue');
          changes.active = b;
          break;
        }
        case 'displayname':
        case 'name.formatted':
          changes.name = String(value ?? '');
          break;
        case 'name.givenname':
          given = String(value ?? '');
          break;
        case 'name.familyname':
          family = String(value ?? '');
          break;
        case 'externalid':
          changes.externalId = value == null ? null : String(value);
          break;
        case 'name':
          if (value && typeof value === 'object') {
            for (const [k, v] of Object.entries(value)) set(`name.${k}`, v);
          }
          break;
        default:
          // Attributes we do not store (title, phone numbers…) are accepted and ignored.
          break;
      }
    };
    for (const op of body.Operations) {
      if (op.op !== 'replace' && op.op !== 'add' && op.op !== 'remove')
        throw new ScimError(400, `Unsupported op ${op.op}`, 'invalidSyntax');
      if (op.op === 'remove') {
        if (op.path?.toLowerCase() === 'externalid') changes.externalId = null;
        continue;
      }
      if (op.path) set(op.path, op.value);
      else if (op.value && typeof op.value === 'object')
        for (const [k, v] of Object.entries(op.value)) set(k, v);
    }
    if (given !== undefined || family !== undefined) {
      const [g0, ...f0] = (m.user.name ?? '').split(' ');
      changes.name ??= [given ?? g0, family ?? f0.join(' ')].filter(Boolean).join(' ');
    }
    const updated = await applyChanges(req, m, changes);
    return send(reply, 200, toScimUser(updated));
  });

  app.delete<{ Params: { id: string } }>('/Users/:id', opts, async (req, reply) => {
    const m = await findMember(req, req.params.id);
    await applyChanges(req, m, { active: false });
    return reply.code(204).send();
  });
};

// ── Token management for admins (mounted at /v1) ──────────────────────────────────────

const tokenDto = (t: ScimToken) => ({
  id: t.id,
  name: t.name,
  prefix: t.prefix,
  lastUsedAt: t.lastUsedAt,
  revokedAt: t.revokedAt,
  createdAt: t.createdAt,
});

export const scimTokenRoutes: FastifyPluginAsync = async (app) => {
  const manage = { preHandler: requireWorkspace('workspace:update') };

  app.get('/scim/tokens', manage, async (req) => ({
    baseUrl: base(),
    tokens: (
      await req.ctx.db.scimToken.findMany({
        where: { revokedAt: null },
        orderBy: { createdAt: 'desc' },
      })
    ).map(tokenDto),
  }));

  app.post('/scim/tokens', manage, async (req, reply) => {
    await assertFeature(req.ctx.workspaceId, 'sso');
    const { name } = parse(z.object({ name: z.string().trim().min(1).max(80) }), req.body);
    const token = `${SCIM_TOKEN_PREFIX}${randomToken(32)}`;
    const row = await req.ctx.db.scimToken.create({
      data: {
        workspaceId: req.ctx.workspaceId,
        name,
        prefix: token.slice(0, SCIM_TOKEN_PREFIX.length + 6),
        tokenHash: sha256(token),
      },
    });
    await audit(auditActor(req), 'scim.token_create', { type: 'scim_token', id: row.id }, { name });
    // The token is shown once and never stored in plain text.
    return reply.code(201).send({ ...tokenDto(row), token, baseUrl: base() });
  });

  app.delete<{ Params: { id: string } }>('/scim/tokens/:id', manage, async (req, reply) => {
    const row = await req.ctx.db.scimToken.findFirst({
      where: { id: req.params.id, revokedAt: null },
    });
    if (!row) throw notFound('SCIM token');
    await req.ctx.db.scimToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
    await audit(auditActor(req), 'scim.token_revoke', { type: 'scim_token', id: row.id });
    return reply.code(204).send();
  });
};
