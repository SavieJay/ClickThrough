import { z } from 'zod';
import { LMS_FORMATS, WEBHOOK_EVENTS } from '@clickthrough/shared';

/** Response shapes for the public API reference. Responses may carry more fields than listed. */
const ts = z.string().datetime().describe('ISO 8601 timestamp');

export const ErrorSchema = z
  .object({
    error: z.object({
      code: z.string().describe('Stable machine-readable code, e.g. not_found, bad_request'),
      message: z.string(),
      details: z.unknown().optional(),
    }),
  })
  .describe('Error');

export const VideoSchema = z
  .object({
    id: z.string(),
    publicId: z.string(),
    title: z.string(),
    description: z.string().nullable(),
    sourceType: z.string(),
    status: z.enum(['uploading', 'processing', 'ready', 'failed']),
    durationSec: z.number().nullable(),
    thumbnailUrl: z.string().nullable(),
    published: z.boolean(),
    publishedAt: ts.nullable(),
    folder: z.object({ id: z.string(), name: z.string() }).nullable(),
    tags: z.array(z.object({ id: z.string(), name: z.string(), color: z.string().nullable() })),
    interactionCount: z.number().int().optional(),
    viewCount: z.number().int().optional(),
    createdAt: ts,
    updatedAt: ts,
  })
  .passthrough()
  .describe('Video');

export const VideoPageSchema = z.object({
  data: z.array(VideoSchema),
  nextCursor: z.string().nullable(),
});

export const InteractionSchema = z
  .object({
    id: z.string(),
    type: z.string(),
    title: z.string().nullable().optional(),
    startTime: z.number(),
    endTime: z.number(),
    pauseVideo: z.boolean(),
    config: z.record(z.unknown()),
  })
  .passthrough()
  .describe('Interaction');

const Totals = z.object({
  views: z.number().int(),
  uniqueViewers: z.number().int(),
  completions: z.number().int(),
  completionRate: z.number().nullable(),
  avgWatchSeconds: z.number().nullable(),
  avgScore: z.number().nullable(),
  passRate: z.number().nullable(),
});

export const OverviewSchema = z
  .object({
    totals: Totals,
    series: z.array(
      z.object({ date: z.string(), views: z.number().int(), completions: z.number().int() }),
    ),
    topVideos: z.array(
      z.object({ id: z.string(), title: z.string(), views: z.number().int() }).passthrough(),
    ),
  })
  .passthrough();

export const VideoReportSchema = z
  .object({
    video: z.object({ id: z.string(), title: z.string() }).passthrough(),
    totals: Totals,
    dropoff: z.array(
      z.object({ pct: z.number(), viewers: z.number(), share: z.number().nullable() }),
    ),
    interactions: z.array(
      z
        .object({ id: z.string(), label: z.string(), shown: z.number(), responses: z.number() })
        .passthrough(),
    ),
  })
  .passthrough();

export const SessionSummarySchema = z
  .object({
    id: z.string(),
    startedAt: ts,
    video: z.object({ id: z.string(), title: z.string() }),
    viewer: z
      .object({ id: z.string(), name: z.string().nullable(), email: z.string().nullable() })
      .nullable(),
    watchedSeconds: z.number(),
    progressPct: z.number(),
    completed: z.boolean(),
    scorePct: z.number().nullable(),
    passed: z.boolean().nullable(),
  })
  .passthrough()
  .describe('SessionSummary');

export const SessionPageSchema = z.object({
  sessions: z.array(SessionSummarySchema),
  nextCursor: z.string().nullable(),
});
export const SessionDetailSchema = z
  .object({
    session: SessionSummarySchema,
    path: z.array(z.string()),
    responses: z.array(
      z
        .object({
          interactionId: z.string(),
          label: z.string(),
          answer: z.string(),
          isCorrect: z.boolean().nullable(),
        })
        .passthrough(),
    ),
    events: z.array(z.object({ type: z.string(), at: ts }).passthrough()),
  })
  .passthrough();

export const ViewerSummarySchema = z
  .object({
    id: z.string(),
    name: z.string().nullable(),
    email: z.string().nullable(),
    sessions: z.number().int(),
  })
  .passthrough();
export const ViewerPageSchema = z.object({
  viewers: z.array(ViewerSummarySchema),
  nextCursor: z.string().nullable(),
});
export const ViewerDetailSchema = z
  .object({
    viewer: z.object({ id: z.string(), anonymized: z.boolean() }).passthrough(),
    stats: z
      .object({ sessions: z.number(), completed: z.number(), avgScore: z.number().nullable() })
      .passthrough(),
    sessions: z.array(SessionSummarySchema),
  })
  .passthrough();

export const ScheduleSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    kind: z.enum(['responses', 'sessions', 'viewers']),
    frequency: z.enum(['daily', 'weekly']),
    nextRunAt: ts,
  })
  .passthrough()
  .describe('ScheduledExport');

export const WebhookSchema = z
  .object({
    id: z.string(),
    url: z.string(),
    description: z.string().nullable(),
    events: z.array(z.enum(WEBHOOK_EVENTS)),
    source: z.enum(['api', 'zapier']),
    active: z.boolean(),
    disabledReason: z.string().nullable(),
    createdAt: ts,
    updatedAt: ts,
  })
  .describe('Webhook');

export const WebhookWithSecretSchema = WebhookSchema.extend({
  secret: z.string().describe('Signing secret (whsec_…). Shown only once.'),
});

export const DeliverySchema = z
  .object({
    id: z.string(),
    event: z.string(),
    eventId: z.string(),
    status: z.enum(['pending', 'success', 'failed', 'dead']),
    attempts: z.number().int(),
    responseCode: z.number().int().nullable(),
    error: z.string().nullable(),
    durationMs: z.number().int().nullable(),
    replayOfId: z.string().nullable(),
    nextRetryAt: ts.nullable(),
    lastAttemptAt: ts.nullable(),
    createdAt: ts,
  })
  .passthrough()
  .describe('WebhookDelivery');

export const ApiKeyInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  scopes: z.array(z.string()),
  workspace: z.object({ id: z.string(), name: z.string() }),
});

export const LmsFormatParam = z.enum(LMS_FORMATS);
