import type { Prisma } from '@prisma/client';
import { type Video } from '@prisma/client';
import {
  applyStrings,
  collectConfigStrings,
  collectSettingsStrings,
  parseSettings,
  parseVtt,
  toVtt,
  type CaptionTrack,
  type Cue,
  type StringMap,
} from '@clickthrough/shared';
import { env } from '../lib/env';
import { prisma } from '../lib/db';
import { forWorkspace } from '../lib/tenant';
import { HttpError, notFound } from '../lib/errors';
import { storage, videoKeys } from '../storage';
import { effectivePlan } from '../services/entitlements';
import { loadEditorDoc } from '../services/editor';
import { AnthropicProvider, AiError, type GenerateRequest, type LLMProvider } from './llm';
import { OfflineProvider, type Excerpt } from './offline';
import { HashingEmbedder, VoyageEmbedder, toPgVector, type EmbeddingProvider } from './embeddings';
import * as P from './prompts';

// ───────────────────────────── Providers ─────────────────────────────

let llmOverride: LLMProvider | null = null;
let llmDefault: LLMProvider | null = null;
let embedOverride: EmbeddingProvider | null = null;
let embedDefault: EmbeddingProvider | null = null;

export function llm(): LLMProvider {
  if (llmOverride) return llmOverride;
  if (!llmDefault) {
    const e = env();
    const useAnthropic =
      e.AI_PROVIDER === 'anthropic' || (e.AI_PROVIDER === 'auto' && !!e.ANTHROPIC_API_KEY);
    llmDefault = useAnthropic
      ? new AnthropicProvider({ apiKey: e.ANTHROPIC_API_KEY, model: e.ANTHROPIC_MODEL })
      : new OfflineProvider();
  }
  return llmDefault;
}

export function embedder(): EmbeddingProvider {
  if (embedOverride) return embedOverride;
  if (!embedDefault) {
    const e = env();
    embedDefault =
      e.EMBEDDINGS_PROVIDER === 'voyage' && e.VOYAGE_API_KEY
        ? new VoyageEmbedder(e.VOYAGE_API_KEY)
        : new HashingEmbedder();
  }
  return embedDefault;
}

/** For tests: replace providers (null restores the configured defaults). */
export function setProviders(p: { llm?: LLMProvider | null; embedder?: EmbeddingProvider | null }) {
  if (p.llm !== undefined) llmOverride = p.llm;
  if (p.embedder !== undefined) embedOverride = p.embedder;
}

// ───────────────────────────── Metering ─────────────────────────────

export interface AiCtx {
  workspaceId: string;
  userId?: string | null;
  videoId?: string | null;
}

function monthStart() {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

export async function aiQuota(workspaceId: string) {
  const plan = await effectivePlan(workspaceId);
  const used = await prisma().aiUsage.count({
    where: { workspaceId, createdAt: { gte: monthStart() } },
  });
  return {
    enabled: plan.features.includes('genie_ai'),
    used,
    limit: plan.limits.aiRequestsPerMonth,
  };
}

export async function assertAiAllowed(workspaceId: string) {
  const q = await aiQuota(workspaceId);
  if (!q.enabled)
    throw new HttpError(402, 'plan_required', 'Genie is available on the Pro plan and above.');
  if (q.limit !== null && q.used >= q.limit)
    throw new HttpError(
      429,
      'ai_quota_exceeded',
      'This workspace has used its Genie requests for the month.',
    );
}

async function run<T>(ctx: AiCtx, feature: string, req: GenerateRequest<T>) {
  const result = await llm().generate(req);
  await prisma().aiUsage.create({
    data: {
      workspaceId: ctx.workspaceId,
      userId: ctx.userId ?? null,
      videoId: ctx.videoId ?? null,
      feature,
      provider: result.provider,
      model: result.model,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
    },
  });
  return result;
}

// ───────────────────────────── Transcript & index ─────────────────────────────

async function readText(key: string): Promise<string | null> {
  const obj = await storage().getObject(key);
  if (!obj) return null;
  const parts: Buffer[] = [];
  for await (const c of obj.stream) parts.push(Buffer.from(c as Buffer));
  return Buffer.concat(parts).toString('utf8');
}

function mediaKey(videoId: string, rel: string) {
  const shared = /^@([A-Za-z0-9_-]+)\/(.+)$/.exec(rel);
  return shared
    ? videoKeys.file(shared[1]!, shared[2]!)
    : videoKeys.file(videoId, rel.replace(/^\/+/, ''));
}

export function captionTracks(v: Pick<Video, 'captionTracks'>): CaptionTrack[] {
  return (Array.isArray(v.captionTracks) ? v.captionTracks : []) as unknown as CaptionTrack[];
}

/** The track Genie reads: the authored transcript, else one in the default locale, else the first. */
export function sourceTrack(v: Pick<Video, 'captionTracks' | 'settings'>): CaptionTrack | null {
  const tracks = captionTracks(v).filter((t) => !t.url.includes('-translated'));
  const lang = parseSettings(v.settings).defaultLocale;
  return (
    tracks.find((t) => t.url.includes('-transcript')) ??
    tracks.find((t) => t.lang === lang) ??
    tracks[0] ??
    null
  );
}

export async function loadCues(v: Video): Promise<{ track: CaptionTrack; cues: Cue[] } | null> {
  const track = sourceTrack(v);
  if (!track) return null;
  const text = await readText(mediaKey(v.id, track.url));
  return text ? { track, cues: parseVtt(text) } : null;
}

const CHUNK_CHARS = 600;

/** Group cues into ~600-character windows that start and end on cue boundaries. */
export function chunkCues(cues: Cue[]): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = [];
  let cur: Cue[] = [];
  const flush = () => {
    if (!cur.length) return;
    out.push({
      start: cur[0]!.start,
      end: cur[cur.length - 1]!.end,
      text: cur.map((c) => c.text).join(' '),
    });
    cur = [];
  };
  for (const c of cues) {
    cur.push(c);
    if (cur.reduce((n, x) => n + x.text.length + 1, 0) >= CHUNK_CHARS) flush();
  }
  flush();
  return out;
}

/** Rebuild a video's transcript index. Returns the number of chunks stored. */
export async function indexTranscript(videoId: string): Promise<number> {
  const v = await prisma().video.findUnique({ where: { id: videoId } });
  if (!v) return 0;
  const loaded = await loadCues(v);
  const chunks = loaded ? chunkCues(loaded.cues) : [];
  const emb = embedder();
  const vectors = chunks.length
    ? await emb.embed(
        chunks.map((c) => c.text),
        'document',
      )
    : [];
  await prisma().$transaction(async (tx) => {
    await tx.transcriptChunk.deleteMany({ where: { videoId } });
    for (const [idx, c] of chunks.entries()) {
      const id = `${videoId}_${idx}`;
      await tx.$executeRaw`
        INSERT INTO "TranscriptChunk" ("id","workspaceId","videoId","lang","idx","startSec","endSec","text","embedModel","embedding")
        VALUES (${id}, ${v.workspaceId}, ${videoId}, ${loaded!.track.lang}, ${idx}, ${c.start}, ${c.end}, ${c.text}, ${emb.model}, ${toPgVector(vectors[idx]!)}::vector)`;
    }
  });
  return chunks.length;
}

interface ChunkRow {
  idx: number;
  startSec: number;
  endSec: number;
  text: string;
}

/** Make sure the index exists and matches the configured embedding model. */
async function ensureIndex(workspaceId: string, videoId: string) {
  const db = forWorkspace(prisma(), workspaceId);
  // Defence in depth: never index or read a video outside the caller's workspace.
  if (!(await db.video.findFirst({ where: { id: videoId }, select: { id: true } })))
    throw notFound('Video');
  const any = await db.transcriptChunk.findFirst({
    where: { videoId },
    select: { embedModel: true },
  });
  if (!any || any.embedModel !== embedder().model) {
    const n = await indexTranscript(videoId);
    if (n === 0)
      throw new HttpError(
        409,
        'no_transcript',
        'Add a transcript or captions to this video first.',
      );
  }
}

/** Nearest transcript chunks to a query. Always filtered by workspace and video. */
export async function retrieve(workspaceId: string, videoId: string, query: string, k = 6) {
  await ensureIndex(workspaceId, videoId);
  const [q] = await embedder().embed([query], 'query');
  const rows = await prisma().$queryRaw<ChunkRow[]>`
    SELECT "idx", "startSec", "endSec", "text"
    FROM "TranscriptChunk"
    WHERE "workspaceId" = ${workspaceId} AND "videoId" = ${videoId} AND "embedModel" = ${embedder().model}
    ORDER BY "embedding" <=> ${toPgVector(q!)}::vector
    LIMIT ${k}`;
  return rows.sort((a, b) => a.startSec - b.startSec);
}

/** Up to MAX_CONTEXT characters of transcript, sampled evenly when the video is very long. */
const MAX_CONTEXT = 400_000;
async function allChunks(workspaceId: string, videoId: string) {
  await ensureIndex(workspaceId, videoId);
  const rows = await forWorkspace(prisma(), workspaceId).transcriptChunk.findMany({
    where: { videoId },
    orderBy: { idx: 'asc' },
    select: { idx: true, startSec: true, endSec: true, text: true },
  });
  const total = rows.reduce((n, r) => n + r.text.length, 0);
  if (total <= MAX_CONTEXT) return { rows, partial: false };
  const keep = Math.max(1, Math.floor((rows.length * MAX_CONTEXT) / total));
  const step = rows.length / keep;
  return {
    rows: Array.from({ length: keep }, (_, i) => rows[Math.floor(i * step)]!),
    partial: true,
  };
}

const toExcerpts = (rows: ChunkRow[]): Excerpt[] =>
  rows.map((r) => ({ i: r.idx, start: r.startSec, end: r.endSec, text: r.text }));
const renderExcerpts = (ex: Excerpt[]) =>
  ex.map((e) => `[${e.i}] (${P.fmtTime(e.start)}–${P.fmtTime(e.end)}) ${e.text}`).join('\n');

// ───────────────────────────── Tasks ─────────────────────────────

export async function ask(ctx: AiCtx & { videoId: string }, question: string, feature = 'ask') {
  const rows = await retrieve(ctx.workspaceId, ctx.videoId, question);
  const excerpts = toExcerpts(rows);
  const r = await run(ctx, feature, {
    task: 'answer',
    input: { question, excerpts },
    system: P.SYSTEM.answer,
    context: renderExcerpts(excerpts),
    prompt: `Question: ${JSON.stringify(question)}`,
    jsonSchema: P.answerJson,
    schema: P.answerOut,
    maxTokens: 4000,
    effort: 'low',
  });
  const byIdx = new Map(rows.map((x) => [x.idx, x]));
  const citations = r.data.citations
    .map((i) => byIdx.get(i))
    .filter((x): x is ChunkRow => !!x)
    .map((x) => ({ start: x.startSec, end: x.endSec, text: x.text.slice(0, 300) }));
  return { found: r.data.found, answer: r.data.answer, citations, provider: r.provider };
}

export async function suggestQuestions(
  ctx: AiCtx & { videoId: string },
  opts: { count: number; kinds: ('multiple_choice' | 'true_false')[] },
) {
  const { rows, partial } = await allChunks(ctx.workspaceId, ctx.videoId);
  const excerpts = toExcerpts(rows);
  const r = await run(ctx, 'questions', {
    task: 'questions',
    input: { excerpts, ...opts },
    system: P.SYSTEM.questions,
    context: renderExcerpts(excerpts),
    prompt: `Write ${opts.count} question(s). Allowed kinds: ${opts.kinds.join(', ')}. Spread them across the video.`,
    jsonSchema: P.questionsJson,
    schema: P.questionsOut,
    effort: 'medium',
  });
  const duration = rows.at(-1)?.endSec ?? 0;
  const questions = r.data.questions
    .filter((q) => q.options.filter((o) => o.correct).length === 1)
    .slice(0, opts.count)
    .map((q) => ({ ...q, time: Math.min(Math.max(0, q.time), duration) }));
  return { questions, partial, provider: r.provider };
}

export async function suggestChapters(ctx: AiCtx & { videoId: string }, max: number) {
  const { rows, partial } = await allChunks(ctx.workspaceId, ctx.videoId);
  const excerpts = toExcerpts(rows);
  const r = await run(ctx, 'chapters', {
    task: 'chapters',
    input: { excerpts, max },
    system: P.SYSTEM.chapters,
    context: renderExcerpts(excerpts),
    prompt: `Create at most ${max} chapters.`,
    jsonSchema: P.chaptersJson,
    schema: P.chaptersOut,
    effort: 'low',
  });
  const seen = new Set<number>();
  const chapters = r.data.chapters
    .map((c) => ({ time: Math.round(c.time), title: c.title.trim() }))
    .sort((a, b) => a.time - b.time)
    .filter((c) => !seen.has(c.time) && seen.add(c.time))
    .slice(0, max);
  return { chapters, partial, provider: r.provider };
}

export async function summarize(ctx: AiCtx & { videoId: string }) {
  const { rows, partial } = await allChunks(ctx.workspaceId, ctx.videoId);
  const excerpts = toExcerpts(rows);
  const r = await run(ctx, 'summary', {
    task: 'summary',
    input: { excerpts },
    system: P.SYSTEM.summary,
    context: renderExcerpts(excerpts),
    prompt: 'Summarise this video.',
    jsonSchema: P.summaryJson,
    schema: P.summaryOut,
    effort: 'low',
  });
  return { ...r.data, partial, provider: r.provider };
}

export async function rewrite(ctx: AiCtx, text: string, tone: P.Tone) {
  const r = await run(ctx, 'rewrite', {
    task: 'rewrite',
    input: { text, tone },
    system: P.SYSTEM.rewrite,
    context: `<text>${text}</text>`,
    prompt: `Rewrite the text to be ${tone}.`,
    jsonSchema: P.rewriteJson,
    schema: P.rewriteOut,
    maxTokens: 4000,
    effort: 'low',
  });
  return { text: r.data.text.trim(), provider: r.provider };
}

// ───────────────────────────── Translation ─────────────────────────────

export const LANGUAGES: Record<string, string> = {
  ar: 'Arabic',
  de: 'German',
  es: 'Spanish',
  fr: 'French',
  hi: 'Hindi',
  it: 'Italian',
  ja: 'Japanese',
  ko: 'Korean',
  nl: 'Dutch',
  pl: 'Polish',
  pt: 'Portuguese',
  ru: 'Russian',
  sv: 'Swedish',
  tr: 'Turkish',
  uk: 'Ukrainian',
  zh: 'Chinese (Simplified)',
  yo: 'Yoruba',
  ha: 'Hausa',
  ig: 'Igbo',
  sw: 'Swahili',
  en: 'English',
};

export interface TranslationStrings {
  version: number;
  interactions: Record<string, StringMap>;
  settings: StringMap;
}

async function translateItems(
  ctx: AiCtx,
  lang: string,
  items: { id: string; text: string }[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  // Batches small enough that each reply stays well under the output limit.
  const batches: { id: string; text: string }[][] = [];
  let cur: { id: string; text: string }[] = [];
  let chars = 0;
  for (const it of items) {
    if (cur.length && (chars + it.text.length > 8000 || cur.length >= 100)) {
      batches.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(it);
    chars += it.text.length;
  }
  if (cur.length) batches.push(cur);
  for (const batch of batches) {
    const r = await run(ctx, 'translate', {
      task: 'translate',
      input: { lang, items: batch },
      system: P.SYSTEM.translate,
      context: JSON.stringify(batch),
      prompt: `Translate every item into ${LANGUAGES[lang] ?? lang} (${lang}).`,
      jsonSchema: P.translateJson,
      schema: P.translateOut,
      effort: 'low',
    });
    const wanted = new Set(batch.map((b) => b.id));
    for (const it of r.data.items) if (wanted.has(it.id) && it.text.trim()) out.set(it.id, it.text);
  }
  return out;
}

/** Job: translate captions and viewer-facing text of a video into one language. */
export async function runTranslation(translationId: string): Promise<void> {
  const t = await prisma().videoTranslation.findUnique({ where: { id: translationId } });
  if (!t) return;
  const db = forWorkspace(prisma(), t.workspaceId);
  await db.videoTranslation.update({
    where: { id: t.id },
    data: { status: 'running', error: null },
  });
  try {
    const v = await db.video.findUniqueOrThrow({ where: { id: t.videoId } });
    const doc = await loadEditorDoc(db, v.id);
    const items: { id: string; text: string }[] = [];
    for (const it of doc.interactions)
      for (const [path, text] of Object.entries(collectConfigStrings(it.config)))
        items.push({ id: `i|${it.id}|${path}`, text });
    for (const [path, text] of Object.entries(collectSettingsStrings(doc.settings)))
      items.push({ id: `s|${path}`, text });
    const loaded = await loadCues(v);
    loaded?.cues.forEach((c, n) => items.push({ id: `c|${n}`, text: c.text }));

    const ctx = { workspaceId: t.workspaceId, userId: t.createdById, videoId: v.id };
    const done = items.length ? await translateItems(ctx, t.lang, items) : new Map();
    if (items.length && done.size < items.length * 0.8)
      throw new AiError(
        'ai_incomplete',
        `Only ${done.size} of ${items.length} items were translated.`,
      );

    const strings: TranslationStrings = { version: v.version, interactions: {}, settings: {} };
    for (const [id, text] of done) {
      const [kind, a, b] = id.split('|');
      if (kind === 'i' && a && b) (strings.interactions[a] ??= {})[b] = text;
      if (kind === 's' && a) strings.settings[a] = text;
    }
    let captionsPath: string | null = null;
    if (loaded?.cues.length) {
      const cues = loaded.cues.map((c, n) => ({ ...c, text: done.get(`c|${n}`) ?? c.text }));
      captionsPath = `captions/${t.lang}-translated.vtt`;
      await storage().putObject(
        videoKeys.file(v.id, captionsPath),
        Buffer.from(toVtt(cues)),
        'text/vtt',
      );
    }
    await db.videoTranslation.update({
      where: { id: t.id },
      data: {
        status: 'ready',
        captionsPath,
        strings: strings as unknown as Prisma.InputJsonValue,
      },
    });
  } catch (err) {
    await db.videoTranslation.update({
      where: { id: t.id },
      data: { status: 'failed', error: (err as Error).message.slice(0, 500) },
    });
    if (!(err instanceof HttpError)) throw err;
  }
}

/** Apply a ready translation to interactions and settings (for the viewer manifest). */
export function applyTranslation<I extends { id: string; config: unknown }, S>(
  strings: TranslationStrings,
  interactions: I[],
  settings: S,
): { interactions: I[]; settings: S } {
  return {
    interactions: interactions.map((it) => ({
      ...it,
      config: applyStrings(it.config, strings.interactions[it.id]),
    })),
    settings: applyStrings(settings, strings.settings),
  };
}
