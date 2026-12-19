import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../lib/db';
import { parse } from '../lib/validate';
import { badRequest, conflict, notFound } from '../lib/errors';
import { randomToken } from '../lib/crypto';
import { ipAllowed, parseIpEntry } from '../lib/ip';
import { hasTxtToken, normalizeDomain, txtRecordName, txtRecordValue } from '../lib/dns-verify';
import { auditActor, requireWorkspace } from '../plugins/auth';
import { audit } from '../services/audit';
import { assertFeature } from '../services/billing';
import {
  cnameTarget,
  forgetDomain,
  reservedHost,
  workspaceForDomain,
} from '../services/custom-domains';

/** Workspace security settings: IP allowlist and custom player domain. */
const securityRoutes: FastifyPluginAsync = async (app) => {
  const manage = { preHandler: requireWorkspace('workspace:update') };

  // ── IP allowlist ─────────────────────────────────────────────────────────
  app.get('/security/ip-allowlist', manage, async (req) => {
    const ws = await prisma().workspace.findUniqueOrThrow({
      where: { id: req.ctx.workspaceId },
      select: { ipAllowlist: true },
    });
    return { entries: ws.ipAllowlist, yourIp: req.ip };
  });

  app.put('/security/ip-allowlist', manage, async (req) => {
    const { entries } = parse(
      z.object({ entries: z.array(z.string().max(64)).max(100) }),
      req.body,
    );
    const parsed: string[] = [];
    for (const e of entries) {
      if (!e.trim()) continue;
      const p = parseIpEntry(e);
      if (!p) throw badRequest(`“${e}” is not an IP address or CIDR range (e.g. 203.0.113.0/24)`);
      if (!parsed.includes(p)) parsed.push(p);
    }
    // Clearing the list is always allowed, so a downgraded workspace can't get stuck.
    if (parsed.length) await assertFeature(req.ctx.workspaceId, 'ip_allowlist');
    // Lockout protection: the list must include the address making this change.
    if (parsed.length && !ipAllowed(req.ip, parsed))
      throw badRequest(`Your current IP address (${req.ip}) must be in the list`);
    await prisma().workspace.update({
      where: { id: req.ctx.workspaceId },
      data: { ipAllowlist: parsed },
    });
    await audit(
      auditActor(req),
      'security.ip_allowlist',
      { type: 'workspace', id: req.ctx.workspaceId },
      {
        entries: parsed,
      },
    );
    return { entries: parsed, yourIp: req.ip };
  });

  // ── Custom domain ────────────────────────────────────────────────────────
  const domainDto = (ws: {
    customDomain: string | null;
    customDomainToken: string | null;
    customDomainVerifiedAt: Date | null;
  }) =>
    ws.customDomain
      ? {
          domain: ws.customDomain,
          verified: Boolean(ws.customDomainVerifiedAt),
          verifiedAt: ws.customDomainVerifiedAt,
          records: [
            { type: 'CNAME', name: ws.customDomain, value: cnameTarget() },
            {
              type: 'TXT',
              name: txtRecordName(ws.customDomain),
              value: txtRecordValue(ws.customDomainToken ?? ''),
            },
          ],
        }
      : null;
  const select = { customDomain: true, customDomainToken: true, customDomainVerifiedAt: true };

  app.get('/security/custom-domain', manage, async (req) => {
    const ws = await prisma().workspace.findUniqueOrThrow({
      where: { id: req.ctx.workspaceId },
      select,
    });
    return { customDomain: domainDto(ws) };
  });

  app.put('/security/custom-domain', manage, async (req) => {
    await assertFeature(req.ctx.workspaceId, 'custom_domain');
    const { domain: raw } = parse(z.object({ domain: z.string().max(253) }), req.body);
    const domain = normalizeDomain(raw);
    if (!domain || domain.split('.').length < 3)
      throw badRequest('Use a subdomain you control, like videos.example.com');
    if (reservedHost(domain)) throw badRequest('That domain is reserved');
    const taken = await prisma().workspace.findFirst({
      where: { customDomain: domain, NOT: { id: req.ctx.workspaceId } },
    });
    if (taken) throw conflict('Another workspace is using that domain');
    const before = await prisma().workspace.findUniqueOrThrow({
      where: { id: req.ctx.workspaceId },
      select,
    });
    if (before.customDomain === domain) return { customDomain: domainDto(before) };
    const ws = await prisma().workspace.update({
      where: { id: req.ctx.workspaceId },
      data: {
        customDomain: domain,
        customDomainToken: randomToken(16),
        customDomainVerifiedAt: null,
      },
      select,
    });
    forgetDomain(before.customDomain);
    await audit(
      auditActor(req),
      'security.custom_domain_set',
      { type: 'workspace', id: req.ctx.workspaceId },
      {
        domain,
      },
    );
    return { customDomain: domainDto(ws) };
  });

  app.post('/security/custom-domain/verify', manage, async (req) => {
    await assertFeature(req.ctx.workspaceId, 'custom_domain');
    const ws = await prisma().workspace.findUniqueOrThrow({
      where: { id: req.ctx.workspaceId },
      select,
    });
    if (!ws.customDomain || !ws.customDomainToken) throw notFound('Custom domain');
    if (ws.customDomainVerifiedAt) return { customDomain: domainDto(ws) };
    if (!(await hasTxtToken(ws.customDomain, ws.customDomainToken)))
      throw badRequest(
        `We could not find the TXT record yet. Add ${txtRecordName(ws.customDomain)} with the value shown, then try again.`,
      );
    const updated = await prisma().workspace.update({
      where: { id: req.ctx.workspaceId },
      data: { customDomainVerifiedAt: new Date() },
      select,
    });
    forgetDomain(ws.customDomain);
    await audit(
      auditActor(req),
      'security.custom_domain_verify',
      { type: 'workspace', id: req.ctx.workspaceId },
      {
        domain: ws.customDomain,
      },
    );
    return { customDomain: domainDto(updated) };
  });

  app.delete('/security/custom-domain', manage, async (req, reply) => {
    const ws = await prisma().workspace.findUniqueOrThrow({
      where: { id: req.ctx.workspaceId },
      select,
    });
    await prisma().workspace.update({
      where: { id: req.ctx.workspaceId },
      data: { customDomain: null, customDomainToken: null, customDomainVerifiedAt: null },
    });
    forgetDomain(ws.customDomain);
    await audit(
      auditActor(req),
      'security.custom_domain_remove',
      { type: 'workspace', id: req.ctx.workspaceId },
      {
        domain: ws.customDomain,
      },
    );
    return reply.code(204).send();
  });

  // Edge hook: Caddy's on-demand TLS "ask" endpoint. 200 only for live custom domains.
  app.get<{ Querystring: { domain?: string } }>(
    '/public/custom-domains/check',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const domain = normalizeDomain(req.query.domain ?? '');
      if (!domain || !(await workspaceForDomain(domain))) throw notFound('Domain');
      return reply.send({ ok: true });
    },
  );
};

export default securityRoutes;
