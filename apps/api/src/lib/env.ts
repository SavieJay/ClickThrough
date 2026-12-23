import 'dotenv/config';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((v) => v === 'true' || v === '1');

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url().default('redis://localhost:6379'),

  /** Public origin of the web app (dashboard + hosted player). */
  WEB_ORIGIN: z.string().url().default('http://localhost:3000'),
  /** Public origin of this API. */
  API_ORIGIN: z.string().url().default('http://localhost:4000'),
  COOKIE_DOMAIN: z.string().optional(),
  COOKIE_SECURE: bool,
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(14),

  /**
   * 32-byte key (base64) that wraps per-record data keys (envelope encryption).
   * In production this would be held by a KMS; see docs/DECISIONS.md.
   */
  MASTER_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'MASTER_KEY must be 32 bytes, base64'),

  // Object storage
  STORAGE_DRIVER: z.enum(['s3', 'local']).default('local'),
  S3_ENDPOINT: z.string().url().optional(),
  S3_PUBLIC_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('clickthrough'),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool,
  LOCAL_STORAGE_DIR: z.string().default('.storage'),
  MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(5 * 1024 ** 3),
  MAX_IMPORT_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(2 * 1024 ** 3),
  MEDIA_URL_TTL_SEC: z.coerce
    .number()
    .int()
    .positive()
    .default(6 * 60 * 60),
  YOUTUBE_API_KEY: z.string().optional(),
  QUEUE_PREFIX: z.string().default('ct'),
  WORKER_HEALTH_PORT: z.coerce.number().int().default(4001),
  FFMPEG_PATH: z.string().default('ffmpeg'),
  FFPROBE_PATH: z.string().default('ffprobe'),

  // OAuth (optional; providers are disabled when unset)
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  MICROSOFT_CLIENT_ID: z.string().optional(),
  MICROSOFT_CLIENT_SECRET: z.string().optional(),
  MICROSOFT_TENANT: z.string().default('common'),

  // Email (console driver logs emails; smtp sends them)
  MAIL_DRIVER: z.enum(['console', 'smtp']).default('console'),
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default('ClickThrough <no-reply@clickthrough.local>'),

  // AI
  /** auto: Anthropic when ANTHROPIC_API_KEY is set, otherwise the offline extractive provider. */
  AI_PROVIDER: z.enum(['auto', 'anthropic', 'offline']).default('auto'),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default('claude-opus-5-5'),
  /** hash: local lexical embeddings; voyage: Voyage AI semantic embeddings (needs VOYAGE_API_KEY). */
  EMBEDDINGS_PROVIDER: z.enum(['hash', 'voyage']).default('hash'),
  VOYAGE_API_KEY: z.string().optional(),

  // Billing
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  /** Recurring monthly Price ids for each self-serve plan. */
  STRIPE_PRICE_STARTER: z.string().optional(),
  STRIPE_PRICE_CORE: z.string().optional(),
  STRIPE_PRICE_PRO: z.string().optional(),
  /** Optional metered Price for viewer sessions over the plan allowance (Stripe Billing Meter). */
  STRIPE_PRICE_OVERAGE: z.string().optional(),
  STRIPE_METER_EVENT_NAME: z.string().default('clickthrough_viewer_sessions'),
  /** Stripe API base URL (overridable for tests against a stub). */
  STRIPE_API_BASE: z.string().url().default('https://api.stripe.com'),

  /** queue: events are stored by the worker (production); inline: stored in the request. */
  EVENT_INGEST: z.enum(['queue', 'inline']).default('queue'),
  /** Event batches processed in parallel per worker process. Keep below the Prisma pool size
   *  (DATABASE_URL ?connection_limit=, default 2 × CPUs + 1). */
  EVENTS_CONCURRENCY: z.coerce.number().int().min(1).max(200).default(10),
  /** Days to keep raw player events when a workspace sets no retention of its own. */
  DEFAULT_EVENT_RETENTION_DAYS: z.coerce.number().int().min(1).default(395),
  RATE_LIMIT_DISABLED: bool,
  /** Reverse proxies in front of the API whose X-Forwarded-For entries are trusted for the
   *  client IP (rate limits, IP allowlists, audit). 0 when the API is exposed directly. */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(1),
  /** Off (default): no plans or limits; every workspace gets every feature. */
  BILLING_ENABLED: bool,
  /** Off (default): SSO, verified domains and SCIM are unavailable. */
  SSO_ENABLED: bool,
  /** Requests per minute for each API key (session traffic is limited per IP). */
  API_KEY_RATE_LIMIT: z.coerce.number().int().min(1).default(300),
  /** HubSpot API base URL (overridable for tests and sandboxes). */
  HUBSPOT_API_BASE: z.string().url().default('https://api.hubapi.com'),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().optional(),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  // Compose files and .env templates pass unset optional settings as empty strings.
  const set = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ''));
  const parsed = envSchema.safeParse(set);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  if (parsed.data.NODE_ENV === 'production' && DEV_MASTER_KEYS.has(parsed.data.MASTER_KEY))
    throw new Error(
      'Invalid environment configuration:\n  MASTER_KEY: the development key cannot be used in ' +
        'production. Generate one with: openssl rand -base64 32',
    );
  return parsed.data;
}

/** Keys published in docker-compose.yml and .env.example. */
const DEV_MASTER_KEYS = new Set([
  'ZGV2LW9ubHktbWFzdGVyLWtleS0zMi1ieXRlcy0hISE=',
  'AhH+i1/pj0X4Bv7e5KHCiTIEYX7H9Wb9hb+oIJC8hi8=',
]);

let cached: Env | undefined;
export function env(): Env {
  cached ??= loadEnv();
  return cached;
}
