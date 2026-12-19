import type { FastifyPluginAsync } from 'fastify';
import { lmsExportSchema, parseSettings } from '@clickthrough/shared';
import { parse } from '../lib/validate';
import { env } from '../lib/env';
import { badRequest, conflict, notFound } from '../lib/errors';
import { auditActor, requireWorkspace } from '../plugins/auth';
import { audit } from '../services/audit';
import { buildLmsPackage } from '../services/lms/package';
import { assertFeature } from '../services/billing';

const slug = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .toLowerCase()
    .slice(0, 60) || 'video';

const lmsRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: { id: string } }>(
    '/videos/:id/lms-export',
    { preHandler: requireWorkspace('video:read') },
    async (req, reply) => {
      const q = parse(lmsExportSchema, req.query);
      await assertFeature(req.ctx.workspaceId, 'lms_export');
      const v = await req.ctx.db.video.findFirst({ where: { id: req.params.id } });
      if (!v) throw notFound('Video');
      if (!v.published) throw conflict('Publish the video before exporting it to an LMS');
      const passing = parseSettings(v.settings).passingScore;
      const masteryScore = q.masteryScore ?? passing ?? null;
      if (q.completion === 'passed' && masteryScore === null)
        throw badRequest('Set a passing score (masteryScore) to require passing');
      const zip = buildLmsPackage({
        format: q.format,
        publicId: v.publicId,
        title: v.title,
        description: v.description,
        webOrigin: env().WEB_ORIGIN,
        completion: q.completion,
        masteryScore,
      });
      await audit(
        auditActor(req),
        'video.lms_export',
        { type: 'video', id: v.id },
        { format: q.format, completion: q.completion, masteryScore },
      );
      const name = `${slug(v.title)}-${q.format}.zip`;
      return reply
        .header('content-type', 'application/zip')
        .header('content-disposition', `attachment; filename="${name}"`)
        .send(Buffer.from(zip));
    },
  );
};

export default lmsRoutes;
