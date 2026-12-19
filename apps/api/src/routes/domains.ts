import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { parse } from '../lib/validate';
import { badRequest, conflict, notFound } from '../lib/errors';
import { randomToken } from '../lib/crypto';
import { hasTxtToken, normalizeDomain, txtRecordName, txtRecordValue } from '../lib/dns-verify';
import { prisma } from '../lib/db';
import { auditActor, requireWorkspace } from '../plugins/auth';
import { audit } from '../services/audit';
import { assertFeature } from '../services/billing';
import type { VerifiedDomain } from '@prisma/client';

/** Email domains a workspace owns. SSO accepts only these; enforcement applies to them. */
const dto = (d: VerifiedDomain) => ({
  id: d.id,
  domain: d.domain,
  verified: Boolean(d.verifiedAt),
  verifiedAt: d.verifiedAt,
  record: { type: 'TXT', name: txtRecordName(d.domain), value: txtRecordValue(d.token) },
});

const domainRoutes: FastifyPluginAsync = async (app) => {
  const manage = { preHandler: requireWorkspace('workspace:update') };

  app.get('/domains', manage, async (req) => ({
    domains: (await req.ctx.db.verifiedDomain.findMany({ orderBy: { createdAt: 'asc' } })).map(dto),
  }));

  app.post('/domains', manage, async (req, reply) => {
    await assertFeature(req.ctx.workspaceId, 'sso');
    const { domain: raw } = parse(z.object({ domain: z.string().max(253) }), req.body);
    const domain = normalizeDomain(raw);
    if (!domain) throw badRequest('Enter a domain like example.com');
    if (await req.ctx.db.verifiedDomain.findFirst({ where: { domain } }))
      throw conflict('That domain is already added');
    const d = await req.ctx.db.verifiedDomain.create({
      data: { workspaceId: req.ctx.workspaceId, domain, token: randomToken(16) },
    });
    await audit(auditActor(req), 'domain.add', { type: 'domain', id: d.id }, { domain });
    return reply.code(201).send(dto(d));
  });

  app.post<{ Params: { id: string } }>('/domains/:id/verify', manage, async (req) => {
    const d = await req.ctx.db.verifiedDomain.findFirst({ where: { id: req.params.id } });
    if (!d) throw notFound('Domain');
    if (d.verifiedAt) return dto(d);
    // A domain can be verified by one workspace only.
    const taken = await prisma().verifiedDomain.findFirst({
      where: { domain: d.domain, verifiedAt: { not: null }, NOT: { id: d.id } },
    });
    if (taken) throw conflict('Another workspace has already verified this domain');
    if (!(await hasTxtToken(d.domain, d.token)))
      throw badRequest(
        `We could not find the TXT record yet. Add ${txtRecordName(d.domain)} with the value shown, then try again (DNS can take a while).`,
      );
    const v = await req.ctx.db.verifiedDomain.update({
      where: { id: d.id },
      data: { verifiedAt: new Date() },
    });
    await audit(
      auditActor(req),
      'domain.verify',
      { type: 'domain', id: d.id },
      { domain: d.domain },
    );
    return dto(v);
  });

  app.delete<{ Params: { id: string } }>('/domains/:id', manage, async (req, reply) => {
    const d = await req.ctx.db.verifiedDomain.findFirst({ where: { id: req.params.id } });
    if (!d) throw notFound('Domain');
    await req.ctx.db.verifiedDomain.delete({ where: { id: d.id } });
    await audit(
      auditActor(req),
      'domain.remove',
      { type: 'domain', id: d.id },
      { domain: d.domain },
    );
    return reply.code(204).send();
  });
};

export default domainRoutes;
