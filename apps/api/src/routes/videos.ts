import path from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import type { Prisma } from '@prisma/client';
import {
  bulkVideosSchema,
  completeUploadSchema,
  createUploadSchema,
  folderSchema,
  importVideoSchema,
  listVideosSchema,
  parseVideoUrl,
  presignPartsSchema,
  tagSchema,
  updateVideoSchema,
} from '@clickthrough/shared';
import { env } from '../lib/env';
import { publicId } from '../lib/crypto';
import { parse } from '../lib/validate';
import { badRequest, conflict, HttpError, notFound } from '../lib/errors';
import { validateUrl } from '../lib/safe-fetch';
import { enqueueMedia } from '../lib/queue';
import { auditActor, requireWorkspace } from '../plugins/auth';
import type { TenantDb } from '../lib/tenant';
import { storage, videoKeys } from '../storage';
import { adapterFor, type SourceMetadata } from '../sources';
import { audit } from '../services/audit';
import { toVideoDTO } from '../services/videos';
import { assertLimit } from '../services/billing';

const MIN_PART = 10 * 1024 * 1024;
const MAX_PARTS = 10_000;
const PART_URL_TTL = 60 * 60;
const INITIAL_PART_URLS = 20;

export function partSizeFor(size: number): number {
  return Math.max(MIN_PART, Math.ceil(size / MAX_PARTS / (1024 * 1024)) * 1024 * 1024);
}

const videoInclude = {
  tags: { include: { tag: true } },
  folder: true,
  _count: { select: { interactions: true, sessions: true } },
} satisfies Prisma.VideoInclude;

const videoRoutes: FastifyPluginAsync = async (app) => {
  // ── Library ─────────────────────────────────────────────────────────────
  app.get('/videos', { preHandler: requireWorkspace('video:read') }, async (req) => {
    const q = parse(listVideosSchema, req.query);
    const where: Prisma.VideoWhereInput = {
      deletedAt: null,
      ...(q.search
        ? {
            OR: [
              { title: { contains: q.search, mode: 'insensitive' } },
              { description: { contains: q.search, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(q.folderId ? { folderId: q.folderId === 'none' ? null : q.folderId } : {}),
      ...(q.tagId ? { tags: { some: { tagId: q.tagId } } } : {}),
      ...(q.status ? { status: q.status } : {}),
    };
    const orderBy: Prisma.VideoOrderByWithRelationInput[] = {
      created_desc: [{ createdAt: 'desc' as const }],
      created_asc: [{ createdAt: 'asc' as const }],
      title_asc: [{ title: 'asc' as const }],
      updated_desc: [{ updatedAt: 'desc' as const }],
    }[q.sort];
    const rows = await req.ctx.db.video.findMany({
      where,
      include: videoInclude,
      orderBy: [...orderBy, { id: 'asc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    return { data: page.map(toVideoDTO), nextCursor: hasMore ? page[page.length - 1]!.id : null };
  });

  app.get<{ Params: { id: string } }>(
    '/videos/:id',
    { preHandler: requireWorkspace('video:read') },
    async (req) => {
      const v = await req.ctx.db.video.findFirst({
        where: { id: req.params.id, deletedAt: null },
        include: videoInclude,
      });
      if (!v) throw notFound('Video');
      return toVideoDTO(v);
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/videos/:id',
    { preHandler: requireWorkspace('video:write') },
    async (req) => {
      const input = parse(updateVideoSchema, req.body);
      const existing = await req.ctx.db.video.findFirst({
        where: { id: req.params.id, deletedAt: null },
      });
      if (!existing) throw notFound('Video');
      if (input.folderId) await assertFolder(req.ctx.db, input.folderId);
      const { tagIds, ...data } = input;
      if (tagIds) {
        const tags = await req.ctx.db.tag.findMany({ where: { id: { in: tagIds } } });
        if (tags.length !== new Set(tagIds).size) throw badRequest('Unknown tag');
        await req.ctx.db.$transaction([
          req.ctx.db.videoTag.deleteMany({ where: { videoId: existing.id } }),
          req.ctx.db.videoTag.createMany({
            data: tagIds.map((tagId) => ({ videoId: existing.id, tagId })),
          }),
        ]);
      }
      const v = await req.ctx.db.video.update({
        where: { id: existing.id },
        data,
        include: videoInclude,
      });
      await audit(auditActor(req), 'video.update', { type: 'video', id: v.id }, Object.keys(input));
      return toVideoDTO(v);
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/videos/:id',
    { preHandler: requireWorkspace('video:delete') },
    async (req, reply) => {
      const { count } = await req.ctx.db.video.updateMany({
        where: { id: req.params.id, deletedAt: null },
        data: { deletedAt: new Date(), published: false },
      });
      if (!count) throw notFound('Video');
      await audit(auditActor(req), 'video.delete', { type: 'video', id: req.params.id });
      return reply.code(204).send();
    },
  );

  app.post('/videos/bulk', { preHandler: requireWorkspace('video:write') }, async (req) => {
    const input = parse(bulkVideosSchema, req.body);
    const db = req.ctx.db;
    const videos = await db.video.findMany({
      where: { id: { in: input.ids }, deletedAt: null },
      select: { id: true },
    });
    const ids = videos.map((v) => v.id);
    switch (input.action) {
      case 'move':
        if (input.folderId) await assertFolder(db, input.folderId);
        await db.video.updateMany({
          where: { id: { in: ids } },
          data: { folderId: input.folderId },
        });
        break;
      case 'tag': {
        const tag = await db.tag.findUnique({ where: { id: input.tagId } });
        if (!tag) throw notFound('Tag');
        await db.videoTag.createMany({
          data: ids.map((videoId) => ({ videoId, tagId: tag.id })),
          skipDuplicates: true,
        });
        break;
      }
      case 'untag':
        await db.videoTag.deleteMany({ where: { videoId: { in: ids }, tagId: input.tagId } });
        break;
      case 'delete':
        await db.video.updateMany({
          where: { id: { in: ids } },
          data: { deletedAt: new Date(), published: false },
        });
        break;
    }
    await audit(auditActor(req), `video.bulk_${input.action}`, null, { ids });
    return { updated: ids.length };
  });

  // ── Upload (presigned multipart, resumable) ─────────────────────────────
  app.post(
    '/videos/uploads',
    { preHandler: requireWorkspace('video:write') },
    async (req, reply) => {
      const input = parse(createUploadSchema, req.body);
      await assertLimit(req.ctx.workspaceId, 'videos');
      if (input.size > env().MAX_UPLOAD_BYTES) {
        throw new HttpError(
          413,
          'too_large',
          `Files must be under ${Math.floor(env().MAX_UPLOAD_BYTES / 1024 ** 3)} GB`,
        );
      }
      if (input.folderId) await assertFolder(req.ctx.db, input.folderId);
      const ext = path.extname(input.filename).toLowerCase();
      const video = await req.ctx.db.video.create({
        data: {
          workspaceId: req.ctx.workspaceId,
          publicId: publicId(),
          title: input.title ?? path.basename(input.filename, ext).slice(0, 200),
          sourceType: 'upload',
          status: 'uploading',
          folderId: input.folderId ?? null,
          sizeBytes: BigInt(input.size),
          mimeType: input.contentType,
          createdById: req.ctx.actorType === 'user' ? req.ctx.actorId : null,
        },
      });
      const key = videoKeys.original(video.id, ext);
      const uploadId = await storage().createMultipartUpload(key, input.contentType);
      await req.ctx.db.video.update({
        where: { id: video.id },
        data: { sourceRef: key, uploadId },
      });
      const partSize = partSizeFor(input.size);
      const totalParts = Math.ceil(input.size / partSize);
      const first = Array.from(
        { length: Math.min(totalParts, INITIAL_PART_URLS) },
        (_, i) => i + 1,
      );
      await audit(
        auditActor(req),
        'video.upload_start',
        { type: 'video', id: video.id },
        { size: input.size },
      );
      return reply.code(201).send({
        videoId: video.id,
        partSize,
        totalParts,
        parts: await Promise.all(
          first.map(async (n) => ({
            partNumber: n,
            url: await storage().presignPart(key, uploadId, n, PART_URL_TTL),
          })),
        ),
      });
    },
  );

  /** Resume support: which parts are already stored. */
  app.get<{ Params: { id: string } }>(
    '/videos/:id/upload',
    { preHandler: requireWorkspace('video:write') },
    async (req) => {
      const v = await uploadingVideo(req.ctx.db, req.params.id);
      const partSize = partSizeFor(Number(v.sizeBytes));
      return {
        videoId: v.id,
        partSize,
        totalParts: Math.ceil(Number(v.sizeBytes) / partSize),
        uploadedParts: await storage().listParts(v.sourceRef!, v.uploadId!),
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/videos/:id/upload/parts',
    { preHandler: requireWorkspace('video:write') },
    async (req) => {
      const { partNumbers } = parse(presignPartsSchema, req.body);
      const v = await uploadingVideo(req.ctx.db, req.params.id);
      return {
        parts: await Promise.all(
          partNumbers.map(async (n) => ({
            partNumber: n,
            url: await storage().presignPart(v.sourceRef!, v.uploadId!, n, PART_URL_TTL),
          })),
        ),
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/videos/:id/upload/complete',
    { preHandler: requireWorkspace('video:write') },
    async (req) => {
      const { parts } = parse(completeUploadSchema, req.body);
      const v = await uploadingVideo(req.ctx.db, req.params.id);
      try {
        await storage().completeMultipartUpload(v.sourceRef!, v.uploadId!, parts);
      } catch (err) {
        throw badRequest(`Could not complete upload: ${(err as Error).message}`);
      }
      const updated = await req.ctx.db.video.update({
        where: { id: v.id },
        data: { status: 'processing', uploadId: null },
        include: videoInclude,
      });
      await enqueueMedia(v.id);
      await audit(auditActor(req), 'video.upload_complete', { type: 'video', id: v.id });
      return toVideoDTO(updated);
    },
  );

  app.post<{ Params: { id: string } }>(
    '/videos/:id/upload/abort',
    { preHandler: requireWorkspace('video:write') },
    async (req, reply) => {
      const v = await uploadingVideo(req.ctx.db, req.params.id);
      await storage().abortMultipartUpload(v.sourceRef!, v.uploadId!);
      await req.ctx.db.video.update({
        where: { id: v.id },
        data: { deletedAt: new Date(), uploadId: null, status: 'failed' },
      });
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string } }>(
    '/videos/:id/reprocess',
    { preHandler: requireWorkspace('video:write') },
    async (req) => {
      const v = await req.ctx.db.video.findFirst({ where: { id: req.params.id, deletedAt: null } });
      if (!v) throw notFound('Video');
      if (
        !['upload', 'url', 's3'].includes(v.sourceType) ||
        (v.sourceType === 'upload' && v.status === 'uploading')
      ) {
        throw conflict('This video cannot be reprocessed');
      }
      await req.ctx.db.video.update({
        where: { id: v.id },
        data: { status: 'processing', statusMessage: null },
      });
      await enqueueMedia(v.id);
      return { status: 'processing' };
    },
  );

  // ── Import by URL ───────────────────────────────────────────────────────
  app.post(
    '/videos/import',
    { preHandler: requireWorkspace('video:write') },
    async (req, reply) => {
      const input = parse(importVideoSchema, req.body);
      await assertLimit(req.ctx.workspaceId, 'videos');
      const parsed = parseVideoUrl(input.url);
      if (!parsed) throw badRequest('Unsupported or invalid video URL');
      if (input.folderId) await assertFolder(req.ctx.db, input.folderId);

      let meta: SourceMetadata = {};
      let status: 'ready' | 'processing' = 'ready';
      let sourceRef: string | null = null;

      if (parsed.type === 'youtube' || parsed.type === 'vimeo' || parsed.type === 'wistia') {
        sourceRef =
          parsed.type === 'vimeo' && parsed.hash ? `${parsed.ref}:${parsed.hash}` : parsed.ref;
        try {
          meta = await adapterFor(parsed.type).getMetadata(sourceRef);
        } catch (err) {
          req.log.warn({ err }, 'metadata lookup failed; importing without it');
        }
      } else {
        // Remote file/HLS: reject private/internal targets up front (the worker re-checks on download).
        await validateUrl(parsed.ref);
        status = parsed.type === 'url' && parsed.format === 'hls' ? 'ready' : 'processing';
      }

      const video = await req.ctx.db.video.create({
        data: {
          workspaceId: req.ctx.workspaceId,
          publicId: publicId(),
          title: input.title ?? meta.title ?? 'Imported video',
          sourceType: parsed.type,
          sourceUrl: input.url,
          sourceRef,
          status,
          folderId: input.folderId ?? null,
          durationSec: meta.durationSec ?? null,
          width: meta.width ?? null,
          height: meta.height ?? null,
          thumbnailUrl: meta.thumbnailUrl ?? null,
          createdById: req.ctx.actorType === 'user' ? req.ctx.actorId : null,
        },
        include: videoInclude,
      });
      if (status === 'processing') await enqueueMedia(video.id);
      await audit(
        auditActor(req),
        'video.import',
        { type: 'video', id: video.id },
        { source: parsed.type },
      );
      return reply.code(201).send(toVideoDTO(video));
    },
  );

  // ── Folders ─────────────────────────────────────────────────────────────
  app.get('/folders', { preHandler: requireWorkspace('video:read') }, async (req) => {
    const folders = await req.ctx.db.folder.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { videos: { where: { deletedAt: null } } } } },
    });
    return folders.map((f) => ({
      id: f.id,
      name: f.name,
      parentId: f.parentId,
      videoCount: f._count.videos,
    }));
  });

  app.post('/folders', { preHandler: requireWorkspace('video:write') }, async (req, reply) => {
    const input = parse(folderSchema, req.body);
    if (input.parentId) await assertFolder(req.ctx.db, input.parentId);
    const f = await req.ctx.db.folder.create({
      data: {
        workspaceId: req.ctx.workspaceId,
        name: input.name,
        parentId: input.parentId ?? null,
      },
    });
    return reply.code(201).send(f);
  });

  app.patch<{ Params: { id: string } }>(
    '/folders/:id',
    { preHandler: requireWorkspace('video:write') },
    async (req) => {
      const input = parse(folderSchema.partial(), req.body);
      if (input.parentId) {
        if (input.parentId === req.params.id) throw badRequest('A folder cannot contain itself');
        await assertFolder(req.ctx.db, input.parentId);
      }
      return req.ctx.db.folder.update({ where: { id: req.params.id }, data: input });
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/folders/:id',
    { preHandler: requireWorkspace('video:write') },
    async (req, reply) => {
      // Videos in the folder fall back to the root (onDelete: SetNull).
      await req.ctx.db.folder.delete({ where: { id: req.params.id } });
      return reply.code(204).send();
    },
  );

  // ── Tags ────────────────────────────────────────────────────────────────
  app.get('/tags', { preHandler: requireWorkspace('video:read') }, async (req) =>
    req.ctx.db.tag.findMany({ orderBy: { name: 'asc' } }),
  );
  app.post('/tags', { preHandler: requireWorkspace('video:write') }, async (req, reply) => {
    const input = parse(tagSchema, req.body);
    const tag = await req.ctx.db.tag.create({
      data: { workspaceId: req.ctx.workspaceId, name: input.name, color: input.color ?? null },
    });
    return reply.code(201).send(tag);
  });
  app.delete<{ Params: { id: string } }>(
    '/tags/:id',
    { preHandler: requireWorkspace('video:write') },
    async (req, reply) => {
      await req.ctx.db.tag.delete({ where: { id: req.params.id } });
      return reply.code(204).send();
    },
  );
};

async function assertFolder(db: TenantDb, id: string) {
  if (!(await db.folder.findUnique({ where: { id } }))) throw notFound('Folder');
}

async function uploadingVideo(db: TenantDb, id: string) {
  const v = await db.video.findFirst({ where: { id, deletedAt: null } });
  if (!v) throw notFound('Video');
  if (v.status !== 'uploading' || !v.uploadId || !v.sourceRef)
    throw conflict('This video is not awaiting an upload');
  return v;
}

export default videoRoutes;
