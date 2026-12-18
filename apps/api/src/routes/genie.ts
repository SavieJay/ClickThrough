import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { parseTranscript, toVtt, type CaptionTrack } from '@clickthrough/shared';
import { z } from 'zod';
import { parse } from '../lib/validate';
import { badRequest, HttpError, notFound } from '../lib/errors';
import { enqueueAi } from '../lib/queue';
import { signedMediaUrl } from '../lib/media-url';
import { auditActor, requireWorkspace } from '../plugins/auth';
import { audit } from '../services/audit';
import { storage, videoKeys } from '../storage';
import {
  aiQuota,
  ask,
  assertAiAllowed,
  captionTracks,
  embedder,
  indexTranscript,
  LANGUAGES,
  llm,
  loadCues,
  rewrite,
  runTranslation,
  sourceTrack,
  suggestChapters,
  suggestQuestions,
  summarize,
} from '../ai/genie';
import { TONES } from '../ai/prompts';
import { ttsProvider } from '../ai/tts';

const langSchema = z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'Use a language code like "es"');
const transcriptSchema = z.object({
  text: z.string().min(1).max(2_000_000),
  lang: langSchema.default('en'),
  label: z.string().max(60).optional(),
});
const askSchema = z.object({ question: z.string().trim().min(2).max(500) });
const questionsSchema = z.object({
  count: z.number().int().min(1).max(10).default(3),
  kinds: z
    .array(z.enum(['multiple_choice', 'true_false']))
    .min(1)
    .default(['multiple_choice']),
});
const chaptersSchema = z.object({ max: z.number().int().min(1).max(30).default(8) });
const rewriteSchema = z.object({
  text: z.string().trim().min(1).max(5000),
  tone: z.enum(TONES).default('clearer'),
  videoId: z.string().max(64).optional(),
});
const translateSchema = z.object({
  lang: langSchema.refine((l) => l.slice(0, 2) in LANGUAGES, 'Unsupported language'),
});
const dubSchema = z.object({ voice: z.string().max(60).optional() });

/** Genie calls are costly: a tighter per-user limit on top of the global one. */
const aiLimit = { rateLimit: { max: 20, timeWindow: '1 minute' } };

const genieRoutes: FastifyPluginAsync = async (app) => {
  const ctxOf = (req: FastifyRequest, videoId?: string) => ({
    workspaceId: req.ctx.workspaceId,
    userId: req.principal?.kind === 'user' ? req.principal.user.id : null,
    videoId: videoId ?? null,
  });
  const videoOf = async (req: FastifyRequest, id: string) => {
    const v = await req.ctx.db.video.findFirst({ where: { id, deletedAt: null } });
    if (!v) throw notFound('Video');
    return v;
  };

  app.get('/ai/status', { preHandler: requireWorkspace('video:read') }, async (req) => {
    const p = llm();
    return {
      provider: p.name,
      model: p.model,
      offline: p.name === 'offline',
      embeddings: embedder().model,
      dubbing: ttsProvider().available,
      languages: Object.entries(LANGUAGES).map(([code, name]) => ({ code, name })),
      quota: await aiQuota(req.ctx.workspaceId),
    };
  });

  // ── Transcript ────────────────────────────────────────────────────────
  app.get<{ Params: { id: string } }>(
    '/videos/:id/transcript',
    { preHandler: requireWorkspace('video:read') },
    async (req) => {
      const v = await videoOf(req, req.params.id);
      const loaded = await loadCues(v);
      const chunks = await req.ctx.db.transcriptChunk.count({ where: { videoId: v.id } });
      return {
        track: loaded?.track ?? sourceTrack(v),
        cues: loaded?.cues ?? [],
        indexedChunks: chunks,
      };
    },
  );

  app.put<{ Params: { id: string } }>(
    '/videos/:id/transcript',
    { preHandler: requireWorkspace('video:write'), bodyLimit: 4 * 1024 * 1024 },
    async (req) => {
      const body = parse(transcriptSchema, req.body);
      const v = await videoOf(req, req.params.id);
      const cues = parseTranscript(body.text, v.durationSec ?? 0).slice(0, 20_000);
      if (cues.length === 0) throw badRequest('No transcript text found');
      const rel = `captions/${body.lang}-transcript.vtt`;
      await storage().putObject(videoKeys.file(v.id, rel), Buffer.from(toVtt(cues)), 'text/vtt');
      const track: CaptionTrack = {
        lang: body.lang,
        label: body.label ?? `${LANGUAGES[body.lang.slice(0, 2)] ?? body.lang} (transcript)`,
        url: rel,
        kind: 'captions',
      };
      const tracks = [track, ...captionTracks(v).filter((t) => t.url !== rel)];
      await req.ctx.db.video.update({
        where: { id: v.id },
        data: { captionTracks: tracks as unknown as Prisma.InputJsonValue },
      });
      const indexedChunks = await indexTranscript(v.id);
      await audit(
        auditActor(req),
        'video.transcript',
        { type: 'video', id: v.id },
        { cues: cues.length },
      );
      return {
        track: { ...track, url: signedMediaUrl(v.id, rel) },
        cues: cues.length,
        indexedChunks,
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/videos/:id/ai/reindex',
    { preHandler: requireWorkspace('video:write') },
    async (req) => {
      const v = await videoOf(req, req.params.id);
      return { indexedChunks: await indexTranscript(v.id) };
    },
  );

  // ── Editor helpers ────────────────────────────────────────────────────
  const helper = <S extends z.ZodTypeAny, R>(
    path: string,
    schema: S,
    fn: (ctx: ReturnType<typeof ctxOf> & { videoId: string }, body: z.infer<S>) => Promise<R>,
  ) =>
    app.post<{ Params: { id: string } }>(
      `/videos/:id/ai/${path}`,
      { preHandler: requireWorkspace('video:write'), config: aiLimit },
      async (req) => {
        const body = parse(schema, req.body ?? {});
        const v = await videoOf(req, req.params.id);
        await assertAiAllowed(req.ctx.workspaceId);
        return fn({ ...ctxOf(req, v.id), videoId: v.id }, body);
      },
    );

  helper('ask', askSchema, (ctx, b) => ask(ctx, b.question));
  helper('questions', questionsSchema, (ctx, b) => suggestQuestions(ctx, b));
  helper('chapters', chaptersSchema, (ctx, b) => suggestChapters(ctx, b.max));
  helper('summary', z.object({}), (ctx) => summarize(ctx));

  app.post(
    '/ai/rewrite',
    { preHandler: requireWorkspace('video:write'), config: aiLimit },
    async (req) => {
      const body = parse(rewriteSchema, req.body);
      await assertAiAllowed(req.ctx.workspaceId);
      if (body.videoId) await videoOf(req, body.videoId);
      return rewrite(ctxOf(req, body.videoId), body.text, body.tone);
    },
  );

  // ── Translations & dubbing ────────────────────────────────────────────
  const translationDTO = (
    t: {
      id: string;
      lang: string;
      status: string;
      error: string | null;
      captionsPath: string | null;
      strings: unknown;
      dubStatus: string;
      dubMessage: string | null;
      videoId: string;
      updatedAt: Date;
    },
    videoVersion: number,
  ) => ({
    id: t.id,
    lang: t.lang,
    language: LANGUAGES[t.lang.slice(0, 2)] ?? t.lang,
    status: t.status,
    error: t.error,
    captionsUrl: signedMediaUrl(t.videoId, t.captionsPath),
    outdated:
      t.status === 'ready' && ((t.strings as { version?: number })?.version ?? 0) < videoVersion,
    dubStatus: t.dubStatus,
    dubMessage: t.dubMessage,
    updatedAt: t.updatedAt,
  });

  app.get<{ Params: { id: string } }>(
    '/videos/:id/translations',
    { preHandler: requireWorkspace('video:read') },
    async (req) => {
      const v = await videoOf(req, req.params.id);
      const rows = await req.ctx.db.videoTranslation.findMany({
        where: { videoId: v.id },
        orderBy: { lang: 'asc' },
      });
      return { translations: rows.map((t) => translationDTO(t, v.version)) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/videos/:id/translations',
    { preHandler: requireWorkspace('video:write'), config: aiLimit },
    async (req, reply) => {
      const { lang } = parse(translateSchema, req.body);
      const v = await videoOf(req, req.params.id);
      await assertAiAllowed(req.ctx.workspaceId);
      if (llm().name === 'offline')
        throw new HttpError(
          503,
          'ai_not_configured',
          'Translation needs an AI provider. Set ANTHROPIC_API_KEY on the API server.',
        );
      const t = await req.ctx.db.videoTranslation.upsert({
        where: { videoId_lang: { videoId: v.id, lang } },
        create: {
          workspaceId: req.ctx.workspaceId,
          videoId: v.id,
          lang,
          createdById: ctxOf(req).userId,
        },
        update: { status: 'queued', error: null },
      });
      await enqueueAi({ kind: 'translate', translationId: t.id });
      await audit(auditActor(req), 'video.translate', { type: 'video', id: v.id }, { lang });
      return reply.code(202).send(translationDTO(t, v.version));
    },
  );

  app.delete<{ Params: { id: string; tid: string } }>(
    '/videos/:id/translations/:tid',
    { preHandler: requireWorkspace('video:write') },
    async (req, reply) => {
      const t = await req.ctx.db.videoTranslation.findFirst({
        where: { id: req.params.tid, videoId: req.params.id },
      });
      if (!t) throw notFound('Translation');
      await req.ctx.db.videoTranslation.delete({ where: { id: t.id } });
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string; tid: string } }>(
    '/videos/:id/translations/:tid/dub',
    { preHandler: requireWorkspace('video:write') },
    async (req) => {
      parse(dubSchema, req.body ?? {});
      const t = await req.ctx.db.videoTranslation.findFirst({
        where: { id: req.params.tid, videoId: req.params.id },
      });
      if (!t) throw notFound('Translation');
      if (!ttsProvider().available) {
        await req.ctx.db.videoTranslation.update({
          where: { id: t.id },
          data: {
            dubStatus: 'unavailable',
            dubMessage: 'No text-to-speech provider is configured on this server.',
          },
        });
        throw new HttpError(
          501,
          'tts_not_configured',
          'AI dubbing needs a text-to-speech provider.',
        );
      }
      throw new HttpError(501, 'tts_not_configured', 'AI dubbing is not implemented yet.');
    },
  );
};

export default genieRoutes;
export { runTranslation };
