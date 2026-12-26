import { emit } from '../services/webhooks';
import { responseEventData, sessionEventData } from '../services/event-payloads';
import { shareOrigin } from '../services/custom-domains';
import { enqueueEvents, ingestBatch, ingestMode } from '../services/ingest';
import { ask, assertAiAllowed } from '../ai/genie';
import { runApiRequest } from '../services/button-actions';
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  buildMergeContext,
  clickActionSchema,
  INTERACTION_CONFIGS,
  isQuestion,
  MAX_EVENTS_PER_BATCH,
  parseAnswer,
  parseSettings,
  PLAYER_EVENT_TYPES,
  renderMergeTags,
  scoreAnswer,
  type Interaction,
  type InteractionConfig,
} from '@clickthrough/shared';
import { prisma } from '../lib/db';
import { forWorkspace } from '../lib/tenant';
import { parse } from '../lib/validate';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../lib/errors';
import { verifyPassword } from '../lib/crypto';
import {
  sessionToken,
  verifySessionToken,
  verifyViewerLinkToken,
  videoAccessToken,
} from '../lib/tokens';
import { storage } from '../storage';
import { renderCertificatePdf } from '../lib/pdf';
import { toInteraction } from '../services/editor';
import {
  assertViewable,
  buildManifest,
  findPublishedVideo,
  parseDevice,
  rescoreSession,
  toManifestViewer,
} from '../services/playback';

const publicId = z.string().max(32);
const paramsSchema = z
  .record(z.string().max(64), z.string().max(500))
  .refine((p) => Object.keys(p).length <= 50, 'Too many parameters')
  .default({});

const startSchema = z.object({
  publicId,
  accessToken: z.string().max(100).optional(),
  viewerToken: z.string().max(200).optional(),
  params: paramsSchema,
  locale: z.string().max(10).optional(),
  referrer: z.string().max(500).optional(),
  embedded: z.boolean().optional(),
});

/**
 * Viewer limits are per session where possible, not per IP: a classroom or office behind one
 * NAT address would otherwise share a single budget (the player sends about 12 batches a
 * minute). Session tokens are signed and starting a session is limited per IP.
 */
const VIEWER_SESSION_STARTS_PER_IP = 300;
const EVENT_BATCHES_PER_SESSION = 120;
const RESPONSES_PER_SESSION = 60;
const bySessionToken = (req: FastifyRequest) => {
  const token = (req.body as { sessionToken?: unknown } | undefined)?.sessionToken;
  return typeof token === 'string' && token
    ? `ev:${createHash('sha256').update(token).digest('base64url').slice(0, 22)}`
    : `ev-ip:${req.ip}`;
};

const eventSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  type: z.enum(PLAYER_EVENT_TYPES),
  ts: z.number().int().positive(),
  t: z.number().min(0).max(1e6).optional(),
  data: z
    .record(z.unknown())
    .refine((d) => JSON.stringify(d).length <= 4000, 'Event data too large')
    .optional(),
});
const batchSchema = z.object({
  sessionToken: z.string().max(200),
  events: z.array(eventSchema).min(1).max(MAX_EVENTS_PER_BATCH),
});

const responseSchema = z.object({
  sessionToken: z.string().max(200),
  interactionId: z.string().max(64),
  answer: z.unknown(),
  timecode: z.number().min(0).max(1e6).default(0),
});

const RECORDING_TYPES: Record<string, { ext: string; magic: (b: Buffer) => boolean }> = {
  'audio/webm': { ext: 'webm', magic: (b) => b.subarray(0, 4).toString('hex') === '1a45dfa3' },
  'video/webm': { ext: 'webm', magic: (b) => b.subarray(0, 4).toString('hex') === '1a45dfa3' },
  'audio/ogg': { ext: 'ogg', magic: (b) => b.subarray(0, 4).toString('latin1') === 'OggS' },
  'audio/mp4': { ext: 'm4a', magic: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' },
  'video/mp4': { ext: 'mp4', magic: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' },
  'image/png': {
    ext: 'png',
    magic: (b) => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
  },
};
const MAX_RECORDING_BYTES = 60 * 1024 * 1024;

/** Session from a signed token; the token must match the URL id when one is given. */
async function sessionFrom(token: unknown, idInUrl?: string) {
  const id = verifySessionToken(token);
  if (!id || (idInUrl && id !== idInUrl)) throw forbidden('Invalid session token');
  const session = await prisma().viewSession.findUnique({ where: { id } });
  if (!session) throw notFound('Session');
  return session;
}

/** A button or hotspot's click action, if it has one. */
function clickAction(it: Interaction): { type: string; [k: string]: unknown } | null {
  if (it.type !== 'button' && it.type !== 'hotspot') return null;
  return (it.config as { action?: { type: string } }).action ?? null;
}

/** Whether any button or hotspot in the video opens the AI assistant. */
async function hasAssistantButton(workspaceId: string, videoId: string): Promise<boolean> {
  const rows = await forWorkspace(prisma(), workspaceId).interaction.findMany({
    where: { videoId, type: { in: ['button', 'hotspot'] } },
    select: { config: true },
  });
  return rows.some((r) => {
    const t = (r.config as { action?: { type?: string } } | null)?.action?.type;
    return t === 'genie' || t === 'ask_ai';
  });
}

function attemptsAllowed(it: Interaction): number {
  if (isQuestion(it.type)) return ((it.config as { retryLimit?: number }).retryLimit ?? 0) + 1;
  if (it.type === 'button' || it.type === 'hotspot') return Infinity; // merged into one response
  return 5; // forms/gates may be resubmitted a few times (e.g. typo in email)
}

/** Feedback + optional answer reveal for a graded question. */
function feedbackFor(it: Interaction, answer: Record<string, unknown>, isCorrect: boolean | null) {
  const cfg = it.config as Record<string, unknown>;
  let feedback: string | null = null;
  if (it.type === 'question.multiple_choice') {
    const chosen = new Set((answer.optionIds as string[]) ?? []);
    const opts = (cfg.options as { id: string; feedback?: string }[]).filter((o) =>
      chosen.has(o.id),
    );
    feedback =
      opts
        .map((o) => o.feedback)
        .filter(Boolean)
        .join(' ') || null;
  }
  if (!feedback && isCorrect !== null)
    feedback = ((isCorrect ? cfg.feedbackCorrect : cfg.feedbackIncorrect) as string) || null;
  return feedback;
}

function correctAnswerFor(it: Interaction): unknown {
  const cfg = it.config as Record<string, unknown>;
  switch (it.type) {
    case 'question.multiple_choice':
      return {
        optionIds: (cfg.options as { id: string; correct?: boolean }[])
          .filter((o) => o.correct)
          .map((o) => o.id),
      };
    case 'question.true_false':
      return { value: cfg.correct };
    case 'question.free_text':
      return { text: (cfg.acceptedAnswers as string[])[0] ?? '' };
    default:
      return null;
  }
}

/** Validate a form submission against its config; returns identity fields to apply. */
function checkForm(cfg: InteractionConfig<'form'>, answer: Record<string, unknown>) {
  const values = (answer.fields as Record<string, string | boolean | number>) ?? {};
  if (answer.skipped) {
    if (!cfg.skippable) throw badRequest('This form cannot be skipped');
    return null;
  }
  for (const f of cfg.fields) {
    const v = values[f.id];
    if (f.required && (v === undefined || v === '' || v === false))
      throw badRequest(`${f.label} is required`, [{ path: f.id, message: 'Required' }]);
    if (f.type === 'email' && v && !z.string().email().safeParse(String(v).trim()).success)
      throw badRequest('Enter a valid email address', [{ path: f.id, message: 'Invalid email' }]);
  }
  if (cfg.consent?.required && !answer.consent) throw badRequest('Please accept to continue');
  const identity: { email?: string; name?: string; attributes: Record<string, unknown> } = {
    attributes: {},
  };
  for (const f of cfg.fields) {
    const v = values[f.id];
    if (v === undefined || v === '') continue;
    if (f.type === 'email') identity.email = String(v).trim().toLowerCase();
    else if (f.type === 'name') identity.name = String(v).trim().slice(0, 200);
    if (f.attribute)
      identity.attributes[f.attribute] = typeof v === 'string' ? v.slice(0, 1000) : v;
  }
  if (cfg.consent) identity.attributes.consent = !!answer.consent;
  return identity;
}

/** Attach an identity to the session, merging into an existing viewer with the same email. */
async function identify(
  workspaceId: string,
  sessionId: string,
  currentViewerId: string | null,
  idn: { email?: string; name?: string; attributes: Record<string, unknown> },
) {
  const db = forWorkspace(prisma(), workspaceId);
  const current = currentViewerId
    ? await db.viewer.findFirst({ where: { id: currentViewerId } })
    : null;
  const byEmail = idn.email ? await db.viewer.findFirst({ where: { email: idn.email } }) : null;
  const target = byEmail ?? (current && (!current.email || !idn.email) ? current : null);
  const attrs = (v: { attributes: unknown } | null) => ({
    ...((v?.attributes as Record<string, unknown>) ?? {}),
    ...idn.attributes,
  });
  const viewer = target
    ? await db.viewer.update({
        where: { id: target.id },
        data: {
          email: target.email ?? idn.email ?? null,
          name: idn.name ?? target.name,
          attributes: attrs(target) as object,
        },
      })
    : await db.viewer.create({
        data: {
          workspaceId,
          email: idn.email ?? null,
          name: idn.name ?? null,
          attributes: attrs(null) as object,
        },
      });
  await db.viewSession.update({ where: { id: sessionId }, data: { viewerId: viewer.id } });
  if (viewer.email) await emit(workspaceId, 'viewer.identified', () => sessionEventData(sessionId));
  return viewer;
}

const publicRoutes: FastifyPluginAsync = async (app) => {
  // sendBeacon posts text/plain to avoid CORS preflights; parse it as JSON.
  app.addContentTypeParser('text/plain', { parseAs: 'string' }, (_req, body, done) => {
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new HttpError(400, 'bad_request', 'Body must be JSON'), undefined);
    }
  });
  // Raw recordings.
  app.addContentTypeParser(
    Object.keys(RECORDING_TYPES),
    { parseAs: 'buffer', bodyLimit: MAX_RECORDING_BYTES },
    (_req, body, done) => done(null, body),
  );

  const open = { csrf: false };
  const strict = { csrf: false, rateLimit: { max: 10, timeWindow: '1 minute' } };

  /** Used by the web app's proxy to set frame-ancestors for /embed and /v pages. */
  app.get<{ Params: { publicId: string } }>(
    '/public/videos/:publicId/embed-policy',
    { config: open },
    async (req, reply) => {
      const v = await prisma().video.findFirst({
        where: { publicId: req.params.publicId, deletedAt: null },
        select: { settings: true, workspaceId: true },
      });
      const list = v ? parseSettings(v.settings).domainWhitelist : [];
      // The web proxy serves a video on a custom domain only if it is this workspace's.
      const origin = v ? await shareOrigin(v.workspaceId) : null;
      reply.header('cache-control', 'public, max-age=60');
      return {
        frameAncestors: list.length ? list : null,
        customDomain: origin?.startsWith('https://') ? new URL(origin).hostname : null,
      };
    },
  );

  app.get<{
    Params: { publicId: string };
    Querystring: { vt?: string; at?: string; lang?: string };
  }>('/public/videos/:publicId', { config: open }, async (req, reply) => {
    const v = await findPublishedVideo(req.params.publicId);
    assertViewable(v, req.query.at ?? req.headers['x-access-token']);
    const settings = parseSettings(v.settings);
    const viewerId = verifyViewerLinkToken(req.query.vt);
    const viewer = viewerId
      ? await forWorkspace(prisma(), v.workspaceId).viewer.findFirst({ where: { id: viewerId } })
      : null;
    if (settings.requireIdentity === 'link' && !viewer)
      throw new HttpError(403, 'identity_required', 'Open this video from your personal link');
    reply.header('cache-control', 'private, no-store');
    const lang = typeof req.query.lang === 'string' ? req.query.lang.slice(0, 10) : null;
    return buildManifest(v, viewer ? toManifestViewer(viewer) : null, { lang });
  });

  app.post<{ Params: { publicId: string } }>(
    '/public/videos/:publicId/unlock',
    { config: strict },
    async (req) => {
      const { password } = parse(z.object({ password: z.string().max(200) }), req.body);
      const v = await findPublishedVideo(req.params.publicId);
      const hash = (v.settings as Record<string, unknown>)?.passwordHash;
      if (typeof hash !== 'string' || !(await verifyPassword(password, hash)))
        throw new HttpError(401, 'wrong_password', 'That password is not correct');
      return { accessToken: videoAccessToken(v.id) };
    },
  );

  app.post(
    '/public/sessions',
    {
      config: {
        csrf: false,
        rateLimit: { max: VIEWER_SESSION_STARTS_PER_IP, timeWindow: '1 minute' },
      },
    },
    async (req, reply) => {
      const body = parse(startSchema, req.body);
      const v = await findPublishedVideo(body.publicId);
      assertViewable(v, body.accessToken);
      const settings = parseSettings(v.settings);
      const db = forWorkspace(prisma(), v.workspaceId);
      const viewerId = verifyViewerLinkToken(body.viewerToken);
      const viewer = viewerId ? await db.viewer.findFirst({ where: { id: viewerId } }) : null;
      if (settings.requireIdentity === 'link' && !viewer)
        throw new HttpError(403, 'identity_required', 'Open this video from your personal link');
      let attempt = 1;
      if (viewer) {
        const done = await db.viewSession.count({
          where: { viewerId: viewer.id, videoId: v.id, completed: true },
        });
        if (settings.maxAttempts && done >= settings.maxAttempts)
          throw new HttpError(
            403,
            'attempts_exhausted',
            'You have used all attempts for this video',
          );
        attempt = done + 1;
      }
      const utm = Object.fromEntries(
        Object.entries(body.params).filter(([k]) => /^utm_[a-z]+$/.test(k)),
      );
      const session = await db.viewSession.create({
        data: {
          workspaceId: v.workspaceId,
          videoId: v.id,
          viewerId: viewer?.id ?? null,
          device: { ...parseDevice(req.headers['user-agent']), embedded: !!body.embedded },
          referrer: body.referrer ?? null,
          utm,
          locale: body.locale ?? null,
        },
      });
      await emit(v.workspaceId, 'session.started', () => sessionEventData(session.id), req.log);
      return reply.code(201).send({
        sessionId: session.id,
        sessionToken: sessionToken(session.id),
        attempt,
        viewer: viewer ? toManifestViewer(viewer) : null,
      });
    },
  );

  app.post(
    '/events',
    {
      config: {
        csrf: false,
        rateLimit: {
          max: EVENT_BATCHES_PER_SESSION,
          timeWindow: '1 minute',
          hook: 'preHandler', // after body parsing, so the session token can be the key
          keyGenerator: bySessionToken,
        },
      },
    },
    async (req, reply) => {
      const body = parse(batchSchema, req.body);
      const session = await sessionFrom(body.sessionToken);
      const job = {
        workspaceId: session.workspaceId,
        sessionId: session.id,
        receivedAt: Date.now(),
        events: body.events,
      };
      if (ingestMode() === 'inline') return reply.code(202).send(await ingestBatch(job));
      await enqueueEvents(job);
      return reply.code(202).send({ queued: body.events.length });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/public/sessions/:id/responses',
    {
      config: {
        csrf: false,
        rateLimit: {
          max: RESPONSES_PER_SESSION,
          timeWindow: '1 minute',
          keyGenerator: (req) => `resp:${(req.params as { id: string }).id}`,
        },
      },
    },
    async (req) => {
      const body = parse(responseSchema, req.body);
      const session = await sessionFrom(body.sessionToken, req.params.id);
      const db = forWorkspace(prisma(), session.workspaceId);
      const row = await db.interaction.findFirst({
        where: { id: body.interactionId, videoId: session.videoId },
      });
      if (!row) throw notFound('Interaction');
      const it = toInteraction(row);
      const parsed = parseAnswer(it.type, body.answer);
      if (!parsed.success) throw badRequest(parsed.error);
      const answer = parsed.data;
      const prior = await db.response.count({
        where: { sessionId: session.id, interactionId: it.id },
      });
      const allowed = attemptsAllowed(it);
      if (prior >= allowed) throw conflict('No attempts left for this question');

      let viewer = null;
      if (it.type === 'button' || it.type === 'hotspot') {
        // Feedback needs a feedback action; a lead needs the button's lead capture switched on.
        if (answer.feedback !== undefined && clickAction(it)?.type !== 'feedback')
          throw badRequest('This element does not ask for feedback');
        const lead = answer.lead as { email: string; name?: string } | undefined;
        if (lead) {
          if (!(it.config as { captureLead?: boolean }).captureLead)
            throw badRequest('This element does not collect contact details');
          viewer = await identify(session.workspaceId, session.id, session.viewerId, {
            email: lead.email.toLowerCase(),
            name: lead.name || undefined,
            attributes: {},
          });
        }
        // One response per viewer and element: later answers (a lead, then feedback) merge in.
        const existing = await db.response.findFirst({
          where: { sessionId: session.id, interactionId: it.id },
          orderBy: { attemptNo: 'desc' },
        });
        const stored = existing
          ? await db.response.update({
              where: { id: existing.id },
              data: {
                answer: { ...(existing.answer as object), ...answer },
                timecode: body.timecode,
              },
            })
          : await db.response.create({
              data: {
                workspaceId: session.workspaceId,
                sessionId: session.id,
                interactionId: it.id,
                answer: answer as object,
                attemptNo: 1,
                timecode: body.timecode,
              },
            });
        await db.viewSession.update({
          where: { id: session.id },
          data: { lastActiveAt: new Date() },
        });
        await emit(
          session.workspaceId,
          'response.submitted',
          () => responseEventData(stored),
          req.log,
        );
        return {
          isCorrect: null,
          score: 0,
          feedback: null,
          correctAnswer: null,
          attemptsLeft: 1,
          session: null,
          viewer: viewer && toManifestViewer(viewer),
        };
      }

      if ('fileKey' in answer) {
        const prefix = `recordings/${session.workspaceId}/${session.id}/`;
        if (!String(answer.fileKey).startsWith(prefix)) throw badRequest('Unknown recording');
      }
      if (it.type === 'question.multiple_choice') {
        const cfg = it.config as InteractionConfig<'question.multiple_choice'>;
        const valid = new Set(cfg.options.map((o) => o.id));
        const ids = answer.optionIds as string[];
        if (!ids.every((i) => valid.has(i)) || (!cfg.multiple && ids.length > 1))
          throw badRequest('Choose one of the listed options');
      }
      if (it.type === 'form') {
        const cfg = INTERACTION_CONFIGS.form.parse(it.config);
        const idn = checkForm(cfg, answer);
        if (
          idn &&
          cfg.identifiesViewer &&
          (idn.email || idn.name || Object.keys(idn.attributes).length)
        )
          viewer = await identify(session.workspaceId, session.id, session.viewerId, idn);
      }
      if (it.type === 'gate') {
        const cfg = INTERACTION_CONFIGS.gate.parse(it.config);
        if (cfg.mode === 'email') {
          if (!answer.email) throw badRequest('Enter your email to continue');
          viewer = await identify(session.workspaceId, session.id, session.viewerId, {
            email: String(answer.email).toLowerCase(),
            attributes: {},
          });
        } else {
          // Payment verification lands with billing (Phase 8).
          throw new HttpError(
            501,
            'payments_not_configured',
            'Payments are not set up for this video yet',
          );
        }
      }

      const result = scoreAnswer(it, answer);
      const stored = await db.response.create({
        data: {
          workspaceId: session.workspaceId,
          sessionId: session.id,
          interactionId: it.id,
          answer: answer as object,
          isCorrect: result.isCorrect,
          score: result.isCorrect === null ? null : result.score,
          attemptNo: prior + 1,
          timecode: body.timecode,
        },
      });
      await db.viewSession.update({
        where: { id: session.id },
        data: { lastActiveAt: new Date() },
      });
      const attemptsLeft = allowed - prior - 1;
      const sessionResult = isQuestion(it.type)
        ? await rescoreSession(session.workspaceId, session.id, session.videoId)
        : null;
      await emit(
        session.workspaceId,
        'response.submitted',
        () => responseEventData(stored),
        req.log,
      );
      const cfg = it.config as { showCorrectAnswer?: boolean };
      const reveal =
        result.isCorrect === false && cfg.showCorrectAnswer && attemptsLeft === 0
          ? correctAnswerFor(it)
          : result.isCorrect === true
            ? correctAnswerFor(it)
            : null;
      return {
        isCorrect: result.isCorrect,
        score: result.score,
        feedback: feedbackFor(it, answer, result.isCorrect),
        correctAnswer: reveal,
        attemptsLeft,
        session: sessionResult && {
          score: sessionResult.score,
          maxScore: sessionResult.maxScore,
          percent: sessionResult.percent,
          passed: sessionResult.passed,
        },
        viewer: viewer && toManifestViewer(viewer),
      };
    },
  );

  /** Viewer questions to Genie, answered from the transcript (when the author enabled it). */
  app.post<{ Params: { id: string } }>(
    '/public/sessions/:id/ask',
    { config: { csrf: false, rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
      const body = parse(
        z.object({
          sessionToken: z.string().max(200),
          question: z.string().trim().min(2).max(300),
        }),
        req.body,
      );
      const session = await sessionFrom(body.sessionToken, req.params.id);
      const v = await prisma().video.findUniqueOrThrow({ where: { id: session.videoId } });
      if (
        !parseSettings(v.settings).genie.enabled &&
        !(await hasAssistantButton(session.workspaceId, v.id))
      )
        throw new HttpError(403, 'genie_disabled', 'Questions are turned off for this video');
      await assertAiAllowed(session.workspaceId);
      const r = await ask(
        { workspaceId: session.workspaceId, videoId: v.id, userId: null },
        body.question,
        'viewer_ask',
      );
      return {
        found: r.found,
        answer: r.answer,
        citations: r.citations.map(({ start, end }) => ({ start, end })),
      };
    },
  );

  /**
   * A button's "Send an API request" action. The server makes the call described by the stored
   * interaction; the viewer only sends current variable values. Returns the mapped fields.
   */
  app.post<{ Params: { id: string; interactionId: string } }>(
    '/public/sessions/:id/interactions/:interactionId/request',
    {
      config: {
        csrf: false,
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
          keyGenerator: (req) => `apireq:${(req.params as { id: string }).id}`,
        },
      },
    },
    async (req) => {
      const body = parse(
        z.object({
          sessionToken: z.string().max(200),
          variables: z
            .record(
              z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
              z.union([z.string().max(500), z.number(), z.boolean()]),
            )
            .refine((v) => Object.keys(v).length <= 50, 'Too many variables')
            .default({}),
        }),
        req.body,
      );
      const session = await sessionFrom(body.sessionToken, req.params.id);
      const row = await forWorkspace(prisma(), session.workspaceId).interaction.findFirst({
        where: { id: req.params.interactionId, videoId: session.videoId },
      });
      const action = row && clickAction(toInteraction(row));
      if (!action || action.type !== 'api') throw notFound('Request');
      const parsed = clickActionSchema.safeParse(action);
      if (!parsed.success || parsed.data.type !== 'api') throw badRequest('Request is not set up');
      const { values } = await runApiRequest(parsed.data, body.variables);
      return { values };
    },
  );

  /** Video-level identity ("ask for email first"): attach an email to the session. */
  app.post<{ Params: { id: string } }>(
    '/public/sessions/:id/identify',
    { config: { csrf: false, rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req) => {
      const body = parse(
        z.object({
          sessionToken: z.string().max(200),
          email: z.string().trim().toLowerCase().email().max(254),
          name: z.string().trim().max(200).optional(),
        }),
        req.body,
      );
      const session = await sessionFrom(body.sessionToken, req.params.id);
      const viewer = await identify(session.workspaceId, session.id, session.viewerId, {
        email: body.email,
        name: body.name || undefined,
        attributes: {},
      });
      return { viewer: toManifestViewer(viewer) };
    },
  );

  app.post<{ Params: { id: string }; Querystring: { token?: string; interactionId?: string } }>(
    '/public/sessions/:id/recordings',
    {
      config: { csrf: false, rateLimit: { max: 20, timeWindow: '1 minute' } },
      bodyLimit: MAX_RECORDING_BYTES,
    },
    async (req, reply) => {
      const session = await sessionFrom(req.query.token, req.params.id);
      const type = String(req.headers['content-type'] ?? '')
        .split(';')[0]!
        .trim();
      const spec = RECORDING_TYPES[type];
      const buf = req.body as Buffer;
      if (!spec || !Buffer.isBuffer(buf)) throw badRequest('Unsupported recording type');
      if (buf.length < 16 || !spec.magic(buf)) throw badRequest('The file does not match its type');
      const it = await forWorkspace(prisma(), session.workspaceId).interaction.findFirst({
        where: { id: String(req.query.interactionId ?? ''), videoId: session.videoId },
      });
      if (!it || !['question.audio', 'question.video', 'question.drawing'].includes(it.type))
        throw badRequest('This element does not accept recordings');
      const fileKey = `recordings/${session.workspaceId}/${session.id}/${it.id}-${randomBytes(6).toString('hex')}.${spec.ext}`;
      await storage().putObject(fileKey, buf, type);
      return reply.code(201).send({ fileKey });
    },
  );

  app.get<{ Params: { id: string }; Querystring: { token?: string; via?: string } }>(
    '/public/sessions/:id/certificate',
    { config: open },
    async (req, reply) => {
      const session = await sessionFrom(req.query.token, req.params.id);
      const db = forWorkspace(prisma(), session.workspaceId);
      const [video, viewer, button] = await Promise.all([
        db.video.findUniqueOrThrow({ where: { id: session.videoId } }),
        session.viewerId ? db.viewer.findFirst({ where: { id: session.viewerId } }) : null,
        req.query.via
          ? db.interaction.findFirst({
              where: { id: String(req.query.via).slice(0, 64), videoId: session.videoId },
            })
          : null,
      ]);
      const cert = parseSettings(video.settings).certificate;
      // A "Give a certificate" button awards it when clicked; otherwise it is the end-of-video
      // certificate, which must be switched on and needs the video finished.
      const viaButton = !!button && clickAction(toInteraction(button))?.type === 'certificate';
      if (req.query.via && !viaButton) throw notFound('Certificate');
      if (!viaButton && !cert.enabled) throw notFound('Certificate');
      if (!viaButton && !session.completed)
        throw forbidden('Finish the video to get your certificate');
      if (cert.requirePass && session.passed === false)
        throw forbidden('A passing score is required for the certificate');
      const ctx = {
        ...buildMergeContext({ viewer: viewer && toManifestViewer(viewer) }),
        video: { title: video.title },
      };
      const pdf = renderCertificatePdf({
        title: renderMergeTags(cert.title, ctx),
        body: renderMergeTags(cert.body, ctx),
        name: viewer?.name ?? viewer?.email ?? '',
        issuer: cert.issuer ? renderMergeTags(cert.issuer, ctx) : null,
        date: (session.completedAt ?? new Date()).toISOString().slice(0, 10),
        score: session.maxScore
          ? `Score: ${Math.round(((session.score ?? 0) / session.maxScore) * 100)}%`
          : null,
      });
      return reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', 'attachment; filename="certificate.pdf"')
        .header('cache-control', 'private, no-store')
        .send(pdf);
    },
  );
};

export default publicRoutes;
