import { z, type ZodTypeAny } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  API_SCOPES,
  createWebhookSchema,
  importVideoSchema,
  interactionBaseSchema,
  listDeliveriesSchema,
  listVideosSchema,
  lmsExportSchema,
  personalizedLinksSchema,
  updateVideoSchema,
  updateWebhookSchema,
  WEBHOOK_EVENTS,
  zapierSubscribeSchema,
  type ApiScope,
} from '@clickthrough/shared';
import * as S from './schemas';

/**
 * The public REST API, described once. `/v1/openapi.json` is generated from this list, and the
 * contract tests walk it: every operation must exist, and an API key holding only the listed
 * scope must be allowed through.
 */
export interface Operation {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string; // OpenAPI style: /videos/{id}
  tag: string;
  summary: string;
  description?: string;
  scope: ApiScope | 'any';
  query?: z.AnyZodObject;
  body?: ZodTypeAny;
  status?: number;
  response?: ZodTypeAny | 'csv' | 'zip' | 'json-file' | null;
  /** Mutating operations accept Idempotency-Key unless false. */
  idempotent?: boolean;
}

const range = z.object({
  from: z
    .string()
    .optional()
    .describe('Start date (YYYY-MM-DD or ISO date-time). Default: 30 days ago.'),
  to: z.string().optional().describe('End date. Default: now. At most 366 days after `from`.'),
});
const sessionQuery = range.extend({
  videoId: z.string().optional(),
  viewerId: z.string().optional(),
  q: z.string().optional().describe('Search viewer name or email'),
  completed: z.enum(['true', 'false']).optional(),
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});
const scheduleBody = z.object({
  name: z.string(),
  kind: z.enum(['responses', 'sessions', 'viewers']),
  videoId: z.string().nullable().optional(),
  frequency: z.enum(['daily', 'weekly']),
  hourUtc: z.number().int().min(0).max(23).optional(),
  weekday: z.number().int().min(0).max(6).nullable().optional(),
  emails: z.array(z.string().email()).optional(),
  webhookUrl: z.string().url().nullable().optional(),
  enabled: z.boolean().optional(),
});
const accepted = z.object({ deliveryId: z.string() });
// Display rules are recursive; documented as an object rather than expanded.
const interactionBody = interactionBaseSchema.omit({ id: true, conditions: true }).extend({
  conditions: z
    .record(z.unknown())
    .nullable()
    .optional()
    .describe('Display rules (see the editor documentation)'),
});

export const OPERATIONS: Operation[] = [
  // ── Meta
  {
    method: 'get',
    path: '/api-key',
    tag: 'Meta',
    summary: 'Describe the calling API key',
    scope: 'any',
    response: S.ApiKeyInfoSchema,
  },

  // ── Videos
  {
    method: 'get',
    path: '/videos',
    tag: 'Videos',
    summary: 'List videos',
    scope: 'videos:read',
    query: listVideosSchema,
    response: S.VideoPageSchema,
  },
  {
    method: 'post',
    path: '/videos/import',
    tag: 'Videos',
    summary: 'Import a video from a URL',
    description:
      'YouTube, Vimeo, Wistia or a direct MP4/HLS link. The URL is fetched with SSRF protection.',
    scope: 'videos:write',
    body: importVideoSchema,
    status: 201,
    response: S.VideoSchema,
  },
  {
    method: 'get',
    path: '/videos/{id}',
    tag: 'Videos',
    summary: 'Get a video',
    scope: 'videos:read',
    response: S.VideoSchema,
  },
  {
    method: 'patch',
    path: '/videos/{id}',
    tag: 'Videos',
    summary: 'Update a video',
    scope: 'videos:write',
    body: updateVideoSchema,
    response: S.VideoSchema,
  },
  {
    method: 'delete',
    path: '/videos/{id}',
    tag: 'Videos',
    summary: 'Delete a video',
    scope: 'videos:write',
    status: 204,
    response: null,
  },
  {
    method: 'post',
    path: '/videos/{id}/publish',
    tag: 'Videos',
    summary: 'Publish a video',
    scope: 'videos:write',
    response: S.VideoSchema.and(z.object({ shareUrl: z.string() })),
  },
  {
    method: 'post',
    path: '/videos/{id}/unpublish',
    tag: 'Videos',
    summary: 'Unpublish a video',
    scope: 'videos:write',
    response: z.object({ published: z.literal(false) }),
  },
  {
    method: 'get',
    path: '/videos/{id}/interactions',
    tag: 'Videos',
    summary: 'List interactive elements',
    scope: 'videos:read',
    response: z.array(S.InteractionSchema),
  },
  {
    method: 'post',
    path: '/videos/{id}/interactions',
    tag: 'Videos',
    summary: 'Add an interactive element',
    scope: 'videos:write',
    body: interactionBody,
    status: 201,
    response: S.InteractionSchema,
  },
  {
    method: 'patch',
    path: '/videos/{id}/interactions/{interactionId}',
    tag: 'Videos',
    summary: 'Update an interactive element',
    scope: 'videos:write',
    body: interactionBody.partial(),
    response: S.InteractionSchema,
  },
  {
    method: 'delete',
    path: '/videos/{id}/interactions/{interactionId}',
    tag: 'Videos',
    summary: 'Remove an interactive element',
    scope: 'videos:write',
    status: 204,
    response: null,
  },
  {
    method: 'post',
    path: '/videos/{id}/personalized-links',
    tag: 'Videos',
    summary: 'Create personalised links from CSV',
    description:
      'CSV with an `email` or `external_id` column; other columns become viewer attributes. Returns CSV with a `link` column.',
    scope: 'videos:write',
    body: personalizedLinksSchema,
    response: 'csv',
  },
  {
    method: 'get',
    path: '/videos/{id}/lms-export',
    tag: 'Videos',
    summary: 'Download an LMS package',
    description:
      'SCORM 1.2, SCORM 2004 4th edition, xAPI or cmi5 zip that plays the published video and reports progress and score to the LMS.',
    scope: 'videos:read',
    query: lmsExportSchema,
    response: 'zip',
  },

  // ── Reports
  {
    method: 'get',
    path: '/reports/overview',
    tag: 'Reports',
    summary: 'Workspace dashboard',
    scope: 'reports:read',
    query: range,
    response: S.OverviewSchema,
  },
  {
    method: 'get',
    path: '/reports/videos/{id}',
    tag: 'Reports',
    summary: 'Video report',
    scope: 'reports:read',
    query: range,
    response: S.VideoReportSchema,
  },
  {
    method: 'get',
    path: '/reports/sessions',
    tag: 'Reports',
    summary: 'List viewing sessions',
    scope: 'reports:read',
    query: sessionQuery,
    response: S.SessionPageSchema,
  },
  {
    method: 'get',
    path: '/reports/sessions/{id}',
    tag: 'Reports',
    summary: 'Session report',
    scope: 'reports:read',
    response: S.SessionDetailSchema,
  },
  {
    method: 'get',
    path: '/reports/viewers',
    tag: 'Reports',
    summary: 'List identified viewers',
    scope: 'viewers:read',
    query: z.object({
      q: z.string().optional(),
      cursor: z.string().optional(),
      limit: z.number().int().optional(),
    }),
    response: S.ViewerPageSchema,
  },
  {
    method: 'get',
    path: '/reports/viewers/{id}',
    tag: 'Reports',
    summary: 'Viewer report',
    scope: 'viewers:read',
    response: S.ViewerDetailSchema,
  },
  {
    method: 'get',
    path: '/reports/csv',
    tag: 'Reports',
    summary: 'Download a CSV export',
    scope: 'exports:write',
    query: range.extend({
      kind: z.enum(['responses', 'sessions', 'viewers']),
      videoId: z.string().optional(),
    }),
    response: 'csv',
  },

  // ── Privacy
  {
    method: 'get',
    path: '/viewers/{id}/export',
    tag: 'Privacy',
    summary: "Export a viewer's data (JSON)",
    scope: 'viewers:write',
    response: 'json-file',
  },
  {
    method: 'post',
    path: '/viewers/{id}/anonymize',
    tag: 'Privacy',
    summary: 'Anonymise a viewer',
    scope: 'viewers:write',
    response: z.object({ anonymized: z.boolean() }).passthrough(),
  },
  {
    method: 'delete',
    path: '/viewers/{id}',
    tag: 'Privacy',
    summary: 'Erase a viewer and all of their data',
    scope: 'viewers:write',
    response: z.object({ erased: z.boolean() }).passthrough(),
  },

  // ── Scheduled exports
  {
    method: 'get',
    path: '/exports/schedules',
    tag: 'Exports',
    summary: 'List scheduled exports',
    scope: 'exports:write',
    response: z.object({ schedules: z.array(S.ScheduleSchema) }),
  },
  {
    method: 'post',
    path: '/exports/schedules',
    tag: 'Exports',
    summary: 'Create a scheduled export',
    scope: 'exports:write',
    body: scheduleBody,
    status: 201,
    response: S.ScheduleSchema,
  },
  {
    method: 'put',
    path: '/exports/schedules/{id}',
    tag: 'Exports',
    summary: 'Replace a scheduled export',
    scope: 'exports:write',
    body: scheduleBody,
    response: S.ScheduleSchema,
  },
  {
    method: 'delete',
    path: '/exports/schedules/{id}',
    tag: 'Exports',
    summary: 'Delete a scheduled export',
    scope: 'exports:write',
    status: 204,
    response: null,
  },
  {
    method: 'post',
    path: '/exports/schedules/{id}/run',
    tag: 'Exports',
    summary: 'Run a scheduled export now',
    scope: 'exports:write',
    status: 202,
    response: z.object({ queued: z.boolean() }),
  },
  {
    method: 'get',
    path: '/exports/runs',
    tag: 'Exports',
    summary: 'List recent export runs',
    scope: 'exports:write',
    response: z.object({
      runs: z.array(
        z.object({ id: z.string(), status: z.string(), rows: z.number() }).passthrough(),
      ),
    }),
  },
  {
    method: 'get',
    path: '/exports/runs/{id}/download',
    tag: 'Exports',
    summary: 'Download an export file',
    scope: 'exports:write',
    response: 'csv',
  },

  // ── Webhooks
  {
    method: 'get',
    path: '/webhook-events',
    tag: 'Webhooks',
    summary: 'Event catalog with sample payloads',
    scope: 'webhooks:write',
    response: z.object({
      events: z.array(
        z.object({
          type: z.enum(WEBHOOK_EVENTS),
          description: z.string(),
          sample: z.record(z.unknown()),
        }),
      ),
    }),
  },
  {
    method: 'get',
    path: '/webhooks',
    tag: 'Webhooks',
    summary: 'List webhook endpoints',
    scope: 'webhooks:write',
    response: z.object({ webhooks: z.array(S.WebhookSchema.passthrough()) }),
  },
  {
    method: 'post',
    path: '/webhooks',
    tag: 'Webhooks',
    summary: 'Create a webhook endpoint',
    description: 'The response includes the signing secret, which is not shown again.',
    scope: 'webhooks:write',
    body: createWebhookSchema,
    status: 201,
    response: S.WebhookWithSecretSchema,
  },
  {
    method: 'get',
    path: '/webhooks/{id}',
    tag: 'Webhooks',
    summary: 'Get a webhook endpoint',
    scope: 'webhooks:write',
    response: S.WebhookSchema,
  },
  {
    method: 'patch',
    path: '/webhooks/{id}',
    tag: 'Webhooks',
    summary: 'Update a webhook endpoint',
    description: 'Setting `active: true` on a disabled endpoint re-enables it.',
    scope: 'webhooks:write',
    body: updateWebhookSchema,
    response: S.WebhookSchema,
  },
  {
    method: 'delete',
    path: '/webhooks/{id}',
    tag: 'Webhooks',
    summary: 'Delete a webhook endpoint',
    scope: 'webhooks:write',
    status: 204,
    response: null,
  },
  {
    method: 'post',
    path: '/webhooks/{id}/rotate-secret',
    tag: 'Webhooks',
    summary: 'Rotate the signing secret',
    scope: 'webhooks:write',
    response: z.object({ secret: z.string() }),
  },
  {
    method: 'post',
    path: '/webhooks/{id}/test',
    tag: 'Webhooks',
    summary: 'Send a test event',
    scope: 'webhooks:write',
    status: 202,
    response: accepted,
  },
  {
    method: 'get',
    path: '/webhooks/{id}/deliveries',
    tag: 'Webhooks',
    summary: 'Delivery log',
    scope: 'webhooks:write',
    query: listDeliveriesSchema,
    response: z.object({
      deliveries: z.array(S.DeliverySchema),
      nextCursor: z.string().nullable(),
    }),
  },
  {
    method: 'get',
    path: '/webhook-deliveries/{id}',
    tag: 'Webhooks',
    summary: 'Get a delivery with its payload and response',
    scope: 'webhooks:write',
    response: S.DeliverySchema.extend({
      payload: z.record(z.unknown()),
      responseBody: z.string().nullable(),
    }),
  },
  {
    method: 'post',
    path: '/webhook-deliveries/{id}/replay',
    tag: 'Webhooks',
    summary: 'Replay a delivery',
    description: 'Sends the same payload (same event id) again as a new delivery.',
    scope: 'webhooks:write',
    status: 202,
    response: accepted,
  },

  // ── Zapier (REST hooks; used by the Zapier app)
  {
    method: 'post',
    path: '/zapier/hooks',
    tag: 'Zapier',
    summary: 'Subscribe a Zapier hook',
    scope: 'webhooks:write',
    body: zapierSubscribeSchema,
    status: 201,
    response: z.object({ id: z.string() }),
  },
  {
    method: 'delete',
    path: '/zapier/hooks/{id}',
    tag: 'Zapier',
    summary: 'Unsubscribe a Zapier hook',
    scope: 'webhooks:write',
    status: 204,
    response: null,
  },
  {
    method: 'get',
    path: '/zapier/samples/{event}',
    tag: 'Zapier',
    summary: 'Recent events for Zap setup',
    description:
      'The latest real events of this type (or a sample when there are none yet), newest first.',
    scope: 'webhooks:write',
    response: z.array(z.record(z.unknown())),
  },
];

const jsonSchema = (s: ZodTypeAny) => {
  const out = zodToJsonSchema(s, { target: 'openApi3', $refStrategy: 'none' }) as Record<
    string,
    unknown
  >;
  delete out.$schema;
  return out;
};

export const toExpressPath = (p: string) => p.replace(/\{(\w+)\}/g, ':$1');

export function buildOpenApi(serverUrl: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of OPERATIONS) {
    const params = [...op.path.matchAll(/\{(\w+)\}/g)].map((m) => ({
      name: m[1],
      in: 'path',
      required: true,
      schema: { type: 'string' },
    }));
    const query = op.query
      ? Object.entries(
          (jsonSchema(op.query).properties ?? {}) as Record<string, Record<string, unknown>>,
        ).map(([name, schema]) => ({
          name,
          in: 'query',
          required: !(op.query!.shape[name] as ZodTypeAny).isOptional(),
          ...(schema.description ? { description: schema.description } : {}),
          schema,
        }))
      : [];
    const mutating = op.method !== 'get';
    const headers =
      mutating && op.idempotent !== false
        ? [{ $ref: '#/components/parameters/IdempotencyKey' }]
        : [];
    const status = String(op.status ?? 200);
    const success =
      op.response === null || op.response === undefined
        ? { description: 'No content' }
        : op.response === 'csv'
          ? {
              description: 'CSV file (UTF-8 with BOM)',
              content: { 'text/csv': { schema: { type: 'string' } } },
            }
          : op.response === 'zip'
            ? {
                description: 'Zip package',
                content: { 'application/zip': { schema: { type: 'string', format: 'binary' } } },
              }
            : op.response === 'json-file'
              ? {
                  description: 'JSON attachment',
                  content: { 'application/json': { schema: { type: 'object' } } },
                }
              : {
                  description: 'OK',
                  content: { 'application/json': { schema: jsonSchema(op.response) } },
                };
    const scopes = op.scope === 'any' ? [] : [op.scope];
    (paths[op.path] ??= {})[op.method] = {
      operationId: `${op.method}${op.path.replace(/\{(\w+)\}/g, 'By_$1').replace(/[^A-Za-z0-9]+(.)?/g, (_m, c: string | undefined) => (c ? c.toUpperCase() : ''))}`,
      tags: [op.tag],
      summary: op.summary,
      ...(op.description ? { description: op.description } : {}),
      security: [{ apiKey: scopes }],
      'x-required-scope': op.scope,
      parameters: [...params, ...query, ...headers],
      ...(op.body
        ? {
            requestBody: {
              required: true,
              content: { 'application/json': { schema: jsonSchema(op.body) } },
            },
          }
        : {}),
      responses: {
        [status]: success,
        '400': { $ref: '#/components/responses/Error' },
        '401': { $ref: '#/components/responses/Error' },
        '403': { $ref: '#/components/responses/Error' },
        '404': { $ref: '#/components/responses/Error' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'ClickThrough API',
      version: '1.0.0',
      description: [
        'Authenticate with an API key: `Authorization: Bearer ctk_…`. Keys belong to one workspace and carry scopes;',
        'each operation lists the scope it needs (`x-required-scope`).',
        '',
        'Each key may make a limited number of requests per minute (see the `x-ratelimit-*` headers; 429 with `retry-after` when exceeded).',
        '',
        'Send `Idempotency-Key: <unique value>` on POST/PUT/PATCH/DELETE to make retries safe: a retry with the same key and body',
        'returns the stored response (with `idempotent-replayed: true`) for 24 hours; the same key with a different request returns 422.',
        '',
        'Errors are JSON: `{ "error": { "code", "message", "details" } }`.',
      ].join('\n'),
    },
    servers: [{ url: `${serverUrl}/v1` }],
    tags: [...new Set(OPERATIONS.map((o) => o.tag))].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: {
        apiKey: {
          type: 'http',
          scheme: 'bearer',
          description: `API key (ctk_…). Scopes: ${API_SCOPES.join(', ')}.`,
        },
      },
      parameters: {
        IdempotencyKey: {
          name: 'Idempotency-Key',
          in: 'header',
          required: false,
          description:
            'Unique value (1–255 visible ASCII characters) that makes this request safe to retry for 24 hours.',
          schema: { type: 'string', maxLength: 255 },
        },
      },
      responses: {
        Error: {
          description: 'Error',
          content: { 'application/json': { schema: jsonSchema(S.ErrorSchema) } },
        },
        RateLimited: {
          description: 'Too many requests',
          headers: {
            'retry-after': { schema: { type: 'integer' }, description: 'Seconds to wait' },
          },
          content: { 'application/json': { schema: jsonSchema(S.ErrorSchema) } },
        },
      },
    },
  };
}
