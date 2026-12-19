import type { FastifyPluginAsync } from 'fastify';
import type { Prisma } from '@prisma/client';
import {
  applyTemplateSchema,
  BUILTIN_TEMPLATES,
  editorSaveSchema,
  emailSchema,
  interactionBaseSchema,
  parseCsv,
  personalizedLinksSchema,
  toCsv,
  videoPasswordSchema,
} from '@clickthrough/shared';
import { z } from 'zod';
import { env } from '../lib/env';
import { hashPassword, publicId } from '../lib/crypto';
import { parse } from '../lib/validate';
import { badRequest, conflict, notFound } from '../lib/errors';
import { emit } from '../services/webhooks';
import { videoRef } from '../services/event-payloads';
import { shareOrigin } from '../services/custom-domains';
import { auditActor, requireWorkspace } from '../plugins/auth';
import type { TenantDb } from '../lib/tenant';
import { audit } from '../services/audit';
import { toVideoDTO } from '../services/videos';
import { branchIssues, loadEditorDoc, newId, remapDoc, saveEditorDoc } from '../services/editor';

/** Viewer link tokens: `vt=<viewerId>.<sig>` identifies a viewer from a personalized link. */
export { viewerLinkToken, verifyViewerLinkToken } from '../lib/tokens';
import { viewerLinkToken } from '../lib/tokens';
import { buildManifest } from '../services/playback';
import { assertFeature } from '../services/billing';

async function copyContent(
  db: TenantDb,
  workspaceId: string,
  fromVideoId: string,
  toVideoId: string,
) {
  const doc = await loadEditorDoc(db, fromVideoId);
  const ids = [
    ...doc.interactions.map((i) => i.id),
    ...doc.scenes.map((s) => s.id),
    ...doc.edges.map((e) => e.id),
  ];
  const copy = remapDoc(
    { interactions: doc.interactions, scenes: doc.scenes, edges: doc.edges },
    ids,
  );
  const target = await db.video.findUniqueOrThrow({ where: { id: toVideoId } });
  const { settings, theme } = doc;
  await saveEditorDoc(db, workspaceId, toVideoId, {
    version: target.version,
    ...copy,
    settings,
    theme,
  });
}

const editorRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: { id: string } }>(
    '/videos/:id/editor',
    { preHandler: requireWorkspace('video:read') },
    async (req) => {
      const doc = await loadEditorDoc(req.ctx.db, req.params.id);
      return { ...doc, branchIssues: branchIssues(doc) };
    },
  );

  app.put<{ Params: { id: string } }>(
    '/videos/:id/editor',
    { preHandler: requireWorkspace('video:write') },
    async (req) => {
      const doc = parse(editorSaveSchema, req.body);
      const { version } = await saveEditorDoc(req.ctx.db, req.ctx.workspaceId, req.params.id, doc);
      const saved = await loadEditorDoc(req.ctx.db, req.params.id);
      return { version, branchIssues: branchIssues(saved) };
    },
  );

  // ── Publishing & access ────────────────────────────────────────────────
  app.post<{ Params: { id: string } }>(
    '/videos/:id/publish',
    { preHandler: requireWorkspace('video:publish') },
    async (req) => {
      const v = await req.ctx.db.video.findFirst({ where: { id: req.params.id, deletedAt: null } });
      if (!v) throw notFound('Video');
      if (v.status !== 'ready')
        throw conflict('The video must finish processing before it can be published');
      const doc = await loadEditorDoc(req.ctx.db, v.id);
      const issues = branchIssues(doc).filter((i) => i.level === 'error');
      if (issues.length) throw badRequest('Fix the branching errors before publishing', issues);
      if (doc.scenes.length > 1 || doc.edges.length)
        await assertFeature(req.ctx.workspaceId, 'branching');
      const updated = await req.ctx.db.video.update({
        where: { id: v.id },
        data: { published: true, publishedAt: v.publishedAt ?? new Date() },
        include: { tags: { include: { tag: true } }, folder: true },
      });
      await audit(auditActor(req), 'video.publish', { type: 'video', id: v.id });
      await emit(req.ctx.workspaceId, 'video.published', { video: videoRef(updated) }, req.log);
      return {
        ...toVideoDTO(updated),
        shareUrl: `${await shareOrigin(req.ctx.workspaceId)}/v/${v.publicId}`,
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/videos/:id/unpublish',
    { preHandler: requireWorkspace('video:publish') },
    async (req) => {
      const { count } = await req.ctx.db.video.updateMany({
        where: { id: req.params.id, deletedAt: null },
        data: { published: false },
      });
      if (!count) throw notFound('Video');
      await audit(auditActor(req), 'video.unpublish', { type: 'video', id: req.params.id });
      const v = await req.ctx.db.video.findUniqueOrThrow({ where: { id: req.params.id } });
      await emit(req.ctx.workspaceId, 'video.unpublished', { video: videoRef(v) }, req.log);
      return { published: false };
    },
  );

  app.put<{ Params: { id: string } }>(
    '/videos/:id/password',
    { preHandler: requireWorkspace('video:publish') },
    async (req) => {
      const { password } = parse(videoPasswordSchema, req.body);
      const v = await req.ctx.db.video.findFirst({ where: { id: req.params.id, deletedAt: null } });
      if (!v) throw notFound('Video');
      const settings = { ...((v.settings as Record<string, unknown>) ?? {}) };
      if (password) settings.passwordHash = await hashPassword(password);
      else delete settings.passwordHash;
      settings.passwordProtected = !!password;
      await req.ctx.db.video.update({
        where: { id: v.id },
        data: { settings: settings as Prisma.InputJsonValue },
      });
      await audit(auditActor(req), password ? 'video.password_set' : 'video.password_clear', {
        type: 'video',
        id: v.id,
      });
      return { passwordProtected: !!password };
    },
  );

  // ── Duplicate & templates ──────────────────────────────────────────────
  app.post<{ Params: { id: string } }>(
    '/videos/:id/duplicate',
    { preHandler: requireWorkspace('video:write') },
    async (req, reply) => {
      const src = await req.ctx.db.video.findFirst({
        where: { id: req.params.id, deletedAt: null },
      });
      if (!src) throw notFound('Video');
      const body = parse(
        z.object({ asTemplate: z.boolean().default(false), title: z.string().max(200).optional() }),
        req.body ?? {},
      );
      const copy = await req.ctx.db.video.create({
        data: {
          workspaceId: req.ctx.workspaceId,
          folderId: src.folderId,
          publicId: publicId(),
          title: body.title ?? `${src.title} (copy)`.slice(0, 200),
          description: src.description,
          sourceType: src.sourceType,
          sourceUrl: src.sourceUrl,
          sourceRef: src.sourceRef,
          status: src.status,
          durationSec: src.durationSec,
          width: src.width,
          height: src.height,
          // Media is shared with the source video: outputs are immutable once processed.
          hlsManifestUrl: src.hlsManifestUrl ? mediaFromSource(src.id, src.hlsManifestUrl) : null,
          thumbnailUrl: src.thumbnailUrl ? mediaFromSource(src.id, src.thumbnailUrl) : null,
          spriteUrl: src.spriteUrl ? mediaFromSource(src.id, src.spriteUrl) : null,
          captionTracks: ((src.captionTracks as { url: string }[] | null) ?? []).map((c) => ({
            ...c,
            url: mediaFromSource(src.id, c.url),
          })) as Prisma.InputJsonValue,
          isTemplate: body.asTemplate,
          createdById: req.ctx.actorType === 'user' ? req.ctx.actorId : null,
        },
      });
      await copyContent(req.ctx.db, req.ctx.workspaceId, src.id, copy.id);
      await audit(
        auditActor(req),
        body.asTemplate ? 'video.save_template' : 'video.duplicate',
        { type: 'video', id: copy.id },
        { from: src.id },
      );
      const full = await req.ctx.db.video.findUniqueOrThrow({
        where: { id: copy.id },
        include: { tags: { include: { tag: true } }, folder: true },
      });
      return reply.code(201).send(toVideoDTO(full));
    },
  );

  app.get('/templates', { preHandler: requireWorkspace('video:read') }, async (req) => {
    const own = await req.ctx.db.video.findMany({
      where: { isTemplate: true, deletedAt: null },
      select: {
        id: true,
        title: true,
        description: true,
        _count: { select: { interactions: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return [
      ...BUILTIN_TEMPLATES.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        builtin: true,
      })),
      ...own.map((t) => ({
        id: t.id,
        name: t.title,
        description: t.description ?? `${t._count.interactions} interactions`,
        builtin: false,
      })),
    ];
  });

  app.post<{ Params: { id: string } }>(
    '/videos/:id/apply-template',
    { preHandler: requireWorkspace('video:write') },
    async (req) => {
      const { templateId } = parse(applyTemplateSchema, req.body);
      const target = await req.ctx.db.video.findFirst({
        where: { id: req.params.id, deletedAt: null },
      });
      if (!target) throw notFound('Video');
      const builtin = BUILTIN_TEMPLATES.find((t) => t.id === templateId);
      if (builtin) {
        const doc = await loadEditorDoc(req.ctx.db, target.id);
        const built = builtin.build(newId, target.durationSec ?? 60);
        await saveEditorDoc(req.ctx.db, req.ctx.workspaceId, target.id, {
          version: doc.version,
          interactions: [...doc.interactions, ...built.interactions],
          scenes: doc.scenes,
          edges: doc.edges,
          settings: { ...doc.settings, ...(built.settings ?? {}) },
        });
      } else {
        const tpl = await req.ctx.db.video.findFirst({
          where: { id: templateId, isTemplate: true, deletedAt: null },
        });
        if (!tpl) throw notFound('Template');
        await copyContent(req.ctx.db, req.ctx.workspaceId, tpl.id, target.id);
      }
      await audit(
        auditActor(req),
        'video.apply_template',
        { type: 'video', id: target.id },
        { templateId },
      );
      return loadEditorDoc(req.ctx.db, target.id);
    },
  );

  /** The player manifest for an unpublished preview (no answer keys are stripped: authors only). */
  app.get<{ Params: { id: string }; Querystring: { lang?: string } }>(
    '/videos/:id/preview-manifest',
    { preHandler: requireWorkspace('video:read') },
    async (req) => {
      const v = await req.ctx.db.video.findFirst({ where: { id: req.params.id, deletedAt: null } });
      if (!v) throw notFound('Video');
      if (v.status !== 'ready') throw conflict('The video is still processing');
      const lang = typeof req.query.lang === 'string' ? req.query.lang.slice(0, 10) : null;
      return buildManifest(v, null, { lang, stripKeys: false });
    },
  );

  // ── Personalized links (CSV) ────────────────────────────────────────────
  app.post<{ Params: { id: string } }>(
    '/videos/:id/personalized-links',
    { preHandler: requireWorkspace('video:write'), bodyLimit: 6 * 1024 * 1024 },
    async (req, reply) => {
      const { csv } = parse(personalizedLinksSchema, req.body);
      const v = await req.ctx.db.video.findFirst({ where: { id: req.params.id, deletedAt: null } });
      if (!v) throw notFound('Video');
      let rows: string[][];
      try {
        rows = parseCsv(csv, 10_000);
      } catch (err) {
        throw badRequest((err as Error).message);
      }
      const [header, ...data] = rows;
      if (!header || data.length === 0)
        throw badRequest('The CSV needs a header row and at least one row');
      const cols = header.map((h) =>
        h
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_]+/g, '_'),
      );
      const emailCol = cols.indexOf('email');
      const extCol = cols.findIndex((c) => c === 'external_id' || c === 'id');
      if (emailCol < 0 && extCol < 0)
        throw badRequest('Include an "email" or "external_id" column');
      const nameCol = cols.indexOf('name');

      const out: string[][] = [[...header, 'link']];
      for (const [i, row] of data.entries()) {
        const attrs: Record<string, string> = {};
        cols.forEach((c, j) => {
          if (
            j !== emailCol &&
            j !== extCol &&
            j !== nameCol &&
            c &&
            row[j] !== undefined &&
            row[j] !== ''
          )
            attrs[c] = row[j]!.slice(0, 1000);
        });
        const emailRaw = emailCol >= 0 ? row[emailCol]?.trim() : undefined;
        const email = emailRaw ? emailSchema.safeParse(emailRaw) : null;
        if (emailRaw && !email?.success)
          throw badRequest(`Row ${i + 2}: invalid email "${emailRaw}"`);
        const externalId = extCol >= 0 ? row[extCol]?.trim() || null : null;
        const emailVal = email?.success ? email.data : null;
        if (!emailVal && !externalId)
          throw badRequest(`Row ${i + 2}: email or external_id is required`);
        const where = emailVal
          ? { workspaceId_email: { workspaceId: req.ctx.workspaceId, email: emailVal } }
          : {
              workspaceId_externalId: { workspaceId: req.ctx.workspaceId, externalId: externalId! },
            };
        const name = nameCol >= 0 ? row[nameCol]?.trim() || null : null;
        const existing = await req.ctx.db.viewer.findUnique({ where });
        const viewer = existing
          ? await req.ctx.db.viewer.update({
              where: { id: existing.id },
              data: {
                name: name ?? existing.name,
                externalId: existing.externalId ?? externalId,
                attributes: { ...((existing.attributes as object) ?? {}), ...attrs },
              },
            })
          : await req.ctx.db.viewer.create({
              data: {
                workspaceId: req.ctx.workspaceId,
                email: emailVal,
                externalId,
                name,
                attributes: attrs,
              },
            });
        out.push([...row, `${env().WEB_ORIGIN}/v/${v.publicId}?vt=${viewerLinkToken(viewer.id)}`]);
      }
      await audit(
        auditActor(req),
        'video.personalized_links',
        { type: 'video', id: v.id },
        { rows: data.length },
      );
      return reply.header('content-type', 'text/csv; charset=utf-8').send(toCsv(out));
    },
  );

  // ── Interaction CRUD (public API convenience; the editor saves whole documents) ──
  app.get<{ Params: { id: string } }>(
    '/videos/:id/interactions',
    { preHandler: requireWorkspace('video:read') },
    async (req) => {
      return (await loadEditorDoc(req.ctx.db, req.params.id)).interactions;
    },
  );

  app.post<{ Params: { id: string } }>(
    '/videos/:id/interactions',
    { preHandler: requireWorkspace('video:write') },
    async (req, reply) => {
      const input = parse(interactionBaseSchema.omit({ id: true }), req.body);
      const doc = await loadEditorDoc(req.ctx.db, req.params.id);
      const created = { ...input, id: newId() };
      await saveEditorDoc(req.ctx.db, req.ctx.workspaceId, req.params.id, {
        ...doc,
        interactions: [...doc.interactions, created],
      });
      return reply.code(201).send(created);
    },
  );

  app.patch<{ Params: { id: string; interactionId: string } }>(
    '/videos/:id/interactions/:interactionId',
    { preHandler: requireWorkspace('video:write') },
    async (req) => {
      const patch = parse(interactionBaseSchema.omit({ id: true }).partial(), req.body);
      const doc = await loadEditorDoc(req.ctx.db, req.params.id);
      const idx = doc.interactions.findIndex((i) => i.id === req.params.interactionId);
      if (idx < 0) throw notFound('Interaction');
      const updated = { ...doc.interactions[idx]!, ...patch } as (typeof doc.interactions)[number];
      doc.interactions[idx] = updated;
      await saveEditorDoc(req.ctx.db, req.ctx.workspaceId, req.params.id, doc);
      return updated;
    },
  );

  app.delete<{ Params: { id: string; interactionId: string } }>(
    '/videos/:id/interactions/:interactionId',
    { preHandler: requireWorkspace('video:write') },
    async (req, reply) => {
      const doc = await loadEditorDoc(req.ctx.db, req.params.id);
      if (!doc.interactions.some((i) => i.id === req.params.interactionId))
        throw notFound('Interaction');
      await saveEditorDoc(req.ctx.db, req.ctx.workspaceId, req.params.id, {
        ...doc,
        interactions: doc.interactions.filter((i) => i.id !== req.params.interactionId),
        edges: doc.edges.filter((e) => e.fromInteractionId !== req.params.interactionId),
      });
      return reply.code(204).send();
    },
  );
};

/** Duplicates reference the source video's media files by absolute storage path marker. */
function mediaFromSource(sourceVideoId: string, rel: string): string {
  return /^https?:\/\//.test(rel) || rel.startsWith('@') ? rel : `@${sourceVideoId}/${rel}`;
}

export default editorRoutes;
