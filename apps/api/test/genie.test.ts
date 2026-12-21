import './enable-flags';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import { defaultInteraction, type Interaction } from '@clickthrough/shared';
import { Client, makeApp, resetDb } from './helpers';
import { prisma } from '../src/lib/db';
import { retrieve, runTranslation, setProviders } from '../src/ai/genie';
import { AnthropicProvider, AiError, type GenerateRequest, type LLMProvider } from '../src/ai/llm';
import { OfflineProvider } from '../src/ai/offline';
import { HashingEmbedder } from '../src/ai/embeddings';
import { answerJson, answerOut } from '../src/ai/prompts';

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb();
  setProviders({ llm: new OfflineProvider(), embedder: new HashingEmbedder() });
});
afterEach(() => setProviders({ llm: null, embedder: null }));

const TRANSCRIPT = `WEBVTT

00:00:00.000 --> 00:00:08.000
Welcome to the forklift safety course. Today we cover inspections, loading and parking.

00:00:08.000 --> 00:00:20.000
Before every shift, inspect the forklift. Check the tyres, the brakes, the horn and the hydraulic fluid level.

00:00:20.000 --> 00:00:35.000
When loading, keep the heaviest part of the load against the backrest. Never exceed the rated capacity shown on the data plate.

00:00:35.000 --> 00:00:50.000
Travel with the forks tilted back and about fifteen centimetres above the floor. Sound the horn at blind corners.

00:00:50.000 --> 00:01:00.000
When parking, lower the forks flat to the floor, set the parking brake and remove the key.
`;

let seq = 0;
const nid = () => `gn_${Date.now().toString(36)}_${++seq}`;

async function videoWithTranscript(c: Client, settings: Record<string, unknown> = {}) {
  const v = await prisma().video.create({
    data: {
      workspaceId: c.workspaceId,
      publicId: `gen${Date.now()}${++seq}`,
      title: 'Forklift safety',
      sourceType: 'url',
      sourceUrl: 'https://cdn.example.com/a.m3u8',
      status: 'ready',
      durationSec: 60,
      hlsManifestUrl: 'hls/master.m3u8',
    },
  });
  const mc = defaultInteraction(
    'question.multiple_choice',
    30,
    nid,
  ) as Interaction<'question.multiple_choice'>;
  mc.config.prompt = 'Where does the heaviest part of the load go?';
  mc.config.options[0]!.label = 'Against the backrest';
  mc.config.options[0]!.correct = true;
  mc.config.options[1]!.label = 'At the fork tips';
  mc.config.feedbackCorrect = 'Right!';
  await c
    .put(`/v1/videos/${v.id}/editor`, {
      version: 1,
      interactions: [mc],
      scenes: [],
      edges: [],
      settings: { endScreen: { heading: 'Well done' }, ...settings },
    })
    .expect(200);
  const res = await c
    .put(`/v1/videos/${v.id}/transcript`, { text: TRANSCRIPT, lang: 'en' })
    .expect(200);
  expect(res.body.indexedChunks).toBeGreaterThan(0);
  return { v, mc };
}

describe('transcript index and retrieval', () => {
  it('stores the transcript as captions, indexes it, and answers with citations', async () => {
    const c = await Client.signup(app, 'g1@example.com');
    const { v } = await videoWithTranscript(c);

    const t = (await c.get(`/v1/videos/${v.id}/transcript`).expect(200)).body;
    expect(t.cues).toHaveLength(5);
    expect(t.track).toMatchObject({ lang: 'en', kind: 'captions' });
    const dto = (await c.get(`/v1/videos/${v.id}`).expect(200)).body;
    expect(dto.captionTracks[0].url).toMatch(/\/media\/.+en-transcript\.vtt$/);

    const rows = await retrieve(
      c.workspaceId,
      v.id,
      'what should I check on the brakes and tyres?',
      1,
    );
    expect(rows[0]!.text).toMatch(/tyres/);

    const a = (
      await c
        .post(`/v1/videos/${v.id}/ai/ask`, { question: 'What do I check before a shift?' })
        .expect(200)
    ).body;
    expect(a.found).toBe(true);
    expect(a.answer).toMatch(/inspect|tyres/i);
    expect(a.citations[0]).toHaveProperty('start');
    expect(a.provider).toBe('offline');

    const none = (
      await c.post(`/v1/videos/${v.id}/ai/ask`, { question: 'zebra quantum pancakes?' }).expect(200)
    ).body;
    expect(none.found).toBe(false);

    expect(
      await prisma().aiUsage.count({ where: { workspaceId: c.workspaceId, feature: 'ask' } }),
    ).toBe(2);
  });

  it('keeps every tenant inside its own index', async () => {
    const a = await Client.signup(app, 'ga@example.com');
    const b = await Client.signup(app, 'gb@example.com');
    const { v } = await videoWithTranscript(a);
    await b.post(`/v1/videos/${v.id}/ai/ask`, { question: 'brakes?' }).expect(404);
    await b.get(`/v1/videos/${v.id}/transcript`).expect(404);
    await expect(retrieve(b.workspaceId, v.id, 'brakes', 5)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('asks for a transcript when a video has none', async () => {
    const c = await Client.signup(app, 'g0@example.com');
    const v = await prisma().video.create({
      data: {
        workspaceId: c.workspaceId,
        publicId: `n${++seq}`,
        title: 'x',
        sourceType: 'url',
        status: 'ready',
      },
    });
    const r = await c.post(`/v1/videos/${v.id}/ai/summary`, {}).expect(409);
    expect(r.body.error.code).toBe('no_transcript');
  });
});

describe('editor helpers', () => {
  it('suggests valid questions, chapters and a summary, and rewrites text', async () => {
    const c = await Client.signup(app, 'g2@example.com');
    const { v } = await videoWithTranscript(c);
    const q = (
      await c
        .post(`/v1/videos/${v.id}/ai/questions`, {
          count: 3,
          kinds: ['multiple_choice', 'true_false'],
        })
        .expect(200)
    ).body;
    expect(q.questions.length).toBeGreaterThan(0);
    for (const item of q.questions) {
      expect(item.options.filter((o: { correct: boolean }) => o.correct)).toHaveLength(1);
      expect(item.time).toBeGreaterThanOrEqual(0);
      expect(item.time).toBeLessThanOrEqual(60);
    }
    const ch = (await c.post(`/v1/videos/${v.id}/ai/chapters`, { max: 3 }).expect(200)).body;
    expect(ch.chapters[0].time).toBe(0);
    expect(ch.chapters.length).toBeLessThanOrEqual(3);
    const s = (await c.post(`/v1/videos/${v.id}/ai/summary`, {}).expect(200)).body;
    expect(s.summary.length).toBeGreaterThan(10);
    const r = (
      await c
        .post('/v1/ai/rewrite', { text: 'this is   really just a  test. Second.', tone: 'concise' })
        .expect(200)
    ).body;
    expect(r.text).toBe('this is a test.');
    const status = (await c.get('/v1/ai/status').expect(200)).body;
    expect(status).toMatchObject({
      provider: 'offline',
      offline: true,
      quota: { enabled: true, used: 4 },
    });
  });

  it('enforces the plan feature and the monthly quota', async () => {
    const c = await Client.signup(app, 'g3@example.com');
    const { v } = await videoWithTranscript(c);
    await prisma().subscription.update({
      where: { workspaceId: c.workspaceId },
      data: { planId: 'core', status: 'active' },
    });
    expect((await c.post(`/v1/videos/${v.id}/ai/summary`, {}).expect(402)).body.error.code).toBe(
      'plan_required',
    );
    await prisma().subscription.update({
      where: { workspaceId: c.workspaceId },
      data: { planId: 'pro' },
    });
    await prisma().aiUsage.createMany({
      data: Array.from({ length: 2000 }, () => ({
        workspaceId: c.workspaceId,
        feature: 'ask',
        provider: 'x',
        model: 'x',
      })),
    });
    expect((await c.post(`/v1/videos/${v.id}/ai/summary`, {}).expect(429)).body.error.code).toBe(
      'ai_quota_exceeded',
    );
  });
});

/** Stands in for an LLM: "translates" by tagging each item, so the plumbing can be checked. */
class TaggingProvider implements LLMProvider {
  readonly name = 'test';
  readonly model = 'tagger';
  async generate<T>(req: GenerateRequest<T>) {
    if (req.task !== 'translate') return new OfflineProvider().generate(req);
    const items = req.input.items as { id: string; text: string }[];
    const data = req.schema.parse({
      items: items.map((i) => ({ id: i.id, text: `[${String(req.input.lang)}] ${i.text}` })),
    });
    return {
      data,
      provider: this.name,
      model: this.model,
      usage: { inputTokens: 10, outputTokens: 10 },
    };
  }
}

describe('translation, dubbing stub and viewer Genie', () => {
  it('translates captions and on-screen text into a viewer manifest overlay', async () => {
    const c = await Client.signup(app, 'g4@example.com');
    const { v, mc } = await videoWithTranscript(c);
    expect(
      (await c.post(`/v1/videos/${v.id}/translations`, { lang: 'es' }).expect(503)).body.error.code,
    ).toBe('ai_not_configured');

    setProviders({ llm: new TaggingProvider() });
    await c.post(`/v1/videos/${v.id}/translations`, { lang: 'xx' }).expect(400);
    const t = (await c.post(`/v1/videos/${v.id}/translations`, { lang: 'es' }).expect(202)).body;
    await runTranslation(t.id);
    const list = (await c.get(`/v1/videos/${v.id}/translations`).expect(200)).body.translations;
    expect(list[0]).toMatchObject({
      lang: 'es',
      status: 'ready',
      outdated: false,
      language: 'Spanish',
    });

    await c.post(`/v1/videos/${v.id}/publish`).expect(200);
    const anon = supertest(app.server);
    const m = (await anon.get(`/v1/public/videos/${v.publicId}?lang=es`).expect(200)).body;
    expect(m.lang).toBe('es');
    expect(m.translations).toEqual([{ lang: 'es', label: expect.any(String) }]);
    const q = m.interactions.find((i: Interaction) => i.id === mc.id);
    expect(q.config.prompt).toBe('[es] Where does the heaviest part of the load go?');
    expect(q.config.options[0].label).toBe('[es] Against the backrest');
    expect(q.config.options[0]).not.toHaveProperty('correct');
    expect(q.config).not.toHaveProperty('feedbackCorrect');
    expect(m.settings.endScreen.heading).toBe('[es] Well done');
    expect(
      m.video.captions.map((x: { lang: string; kind: string }) => `${x.lang}:${x.kind}`),
    ).toEqual(['en:captions', 'es:subtitles']);
    const vtt = await anon.get(new URL(m.video.captions[1].url).pathname).expect(200);
    expect(vtt.text).toContain('[es] Welcome to the forklift safety course');

    const original = (await anon.get(`/v1/public/videos/${v.publicId}`).expect(200)).body;
    expect(original.lang).toBeNull();
    expect(original.interactions[0].config.prompt).toBe(
      'Where does the heaviest part of the load go?',
    );

    const dub = await c.post(`/v1/videos/${v.id}/translations/${t.id}/dub`, {}).expect(501);
    expect(dub.body.error.code).toBe('tts_not_configured');
    expect(
      (await prisma().videoTranslation.findUniqueOrThrow({ where: { id: t.id } })).dubStatus,
    ).toBe('unavailable');

    // Editing the video marks the translation outdated.
    await c
      .put(`/v1/videos/${v.id}/editor`, { version: 2, interactions: [mc], scenes: [], edges: [] })
      .expect(200);
    expect(
      (await c.get(`/v1/videos/${v.id}/translations`).expect(200)).body.translations[0].outdated,
    ).toBe(true);
  });

  it('lets viewers ask questions only when the author enabled it', async () => {
    const c = await Client.signup(app, 'g5@example.com');
    const { v } = await videoWithTranscript(c);
    await c.post(`/v1/videos/${v.id}/publish`).expect(200);
    const anon = supertest(app.server);
    const start = async () =>
      (
        await anon
          .post('/v1/public/sessions')
          .send({ publicId: v.publicId, params: {} })
          .expect(201)
      ).body as {
        sessionId: string;
        sessionToken: string;
      };
    let s = await start();
    expect((await anon.get(`/v1/public/videos/${v.publicId}`).expect(200)).body.genie.enabled).toBe(
      false,
    );
    await anon
      .post(`/v1/public/sessions/${s.sessionId}/ask`)
      .send({ sessionToken: s.sessionToken, question: 'brakes?' })
      .expect(403);

    await prisma().video.update({
      where: { id: v.id },
      data: { settings: { genie: { enabled: true, greeting: 'Ask me' } } },
    });
    expect((await anon.get(`/v1/public/videos/${v.publicId}`).expect(200)).body.genie).toEqual({
      enabled: true,
      greeting: 'Ask me',
    });
    s = await start();
    await anon
      .post(`/v1/public/sessions/${s.sessionId}/ask`)
      .send({ sessionToken: 'nope', question: 'brakes?' })
      .expect(403);
    const r = (
      await anon
        .post(`/v1/public/sessions/${s.sessionId}/ask`)
        .send({
          sessionToken: s.sessionToken,
          question: 'How high should the forks be when travelling?',
        })
        .expect(200)
    ).body;
    expect(r.found).toBe(true);
    expect(r.answer).toMatch(/fifteen centimetres/);
    expect(r.citations[0]).toEqual({ start: expect.any(Number), end: expect.any(Number) });
    expect(Object.keys(r.citations[0])).toEqual(['start', 'end']);
    expect(await prisma().aiUsage.count({ where: { feature: 'viewer_ask' } })).toBe(1);
  });
});

describe('AnthropicProvider', () => {
  function sse(events: object[]) {
    const body = events
      .map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`)
      .join('');
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  function reply(text: string, stop = 'end_turn') {
    return sse([
      {
        type: 'message_start',
        message: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-opus-5-5',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 120, output_tokens: 0, cache_read_input_tokens: 30 },
        },
      },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'message_delta',
        delta: { stop_reason: stop, stop_sequence: null },
        usage: { output_tokens: 40 },
      },
      { type: 'message_stop' },
    ]);
  }
  const req = {
    task: 'answer' as const,
    input: {},
    system: 'sys',
    context: 'transcript',
    prompt: 'q',
    jsonSchema: answerJson,
    schema: answerOut,
    effort: 'low' as const,
  };

  it('sends a structured-output request with fallbacks and validates the reply', async () => {
    let sent: { url: string; headers: Headers; body: Record<string, unknown> } | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      sent = { url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) };
      return reply(JSON.stringify({ found: true, answer: 'Check the brakes.', citations: [1] }));
    }) as unknown as typeof fetch;
    const p = new AnthropicProvider({ apiKey: 'test-key', model: 'claude-opus-5-5', fetch: fake });
    const r = await p.generate(req);
    expect(r.data).toEqual({ found: true, answer: 'Check the brakes.', citations: [1] });
    expect(r.usage).toEqual({ inputTokens: 150, outputTokens: 40 });
    expect(sent!.url).toMatch(/\/v1\/messages/);
    expect(sent!.headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    expect(sent!.body).toMatchObject({
      model: 'claude-opus-5-5',
      fallbacks: 'default',
      stream: true,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: answerJson } },
    });
    expect(sent!.body).not.toHaveProperty('thinking');
    expect(JSON.stringify(sent!.body.messages)).toContain('<reference>');
  });

  it('maps refusals and malformed output to errors', async () => {
    const refusing = new AnthropicProvider({
      apiKey: 'k',
      model: 'm',
      fetch: (async () => reply('', 'refusal')) as unknown as typeof fetch,
    });
    await expect(refusing.generate(req)).rejects.toMatchObject({
      code: 'ai_declined',
      statusCode: 422,
    });
    const junk = new AnthropicProvider({
      apiKey: 'k',
      model: 'm',
      fetch: (async () => reply('{"found":"yes"}')) as unknown as typeof fetch,
    });
    await expect(junk.generate(req)).rejects.toBeInstanceOf(AiError);
  });
});
