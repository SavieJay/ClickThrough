import { z } from 'zod';
import { videoRuleSchema } from './rules';
import { safeUrl, variableDefSchema } from './interactions';

export const chapterSchema = z.object({
  time: z.number().min(0),
  title: z.string().min(1).max(200),
});

export const endScreenSchema = z.object({
  enabled: z.boolean().default(true),
  heading: z.string().max(200).default('Thanks for watching'),
  body: z.string().max(2000).optional(),
  showReplay: z.boolean().default(true),
  cta: z
    .object({ label: z.string().max(60), url: safeUrl })
    .nullable()
    .default(null),
});

export const certificateSchema = z.object({
  enabled: z.boolean().default(false),
  title: z.string().max(200).default('Certificate of Completion'),
  body: z
    .string()
    .max(1000)
    .default('This certifies that {{viewer.name | the viewer}} completed {{video.title}}.'),
  issuer: z.string().max(200).optional(),
  requirePass: z.boolean().default(true),
});

/** Video playback/gating settings. Stored in Video.settings. */
export const videoSettingsSchema = z.object({
  disableSeeking: z.boolean().default(false),
  /** Seeking forward past the furthest watched point is blocked (rewind allowed). */
  preventSkipAhead: z.boolean().default(false),
  requireCompletion: z.boolean().default(false),
  passingScore: z.number().min(0).max(100).nullable().default(null),
  maxAttempts: z.number().int().min(1).max(100).nullable().default(null),
  certificate: certificateSchema.default({}),
  /** Set via the API; stored hashed as passwordHash. */
  passwordProtected: z.boolean().default(false),
  domainWhitelist: z.array(z.string().max(253)).max(100).default([]),
  expiresAt: z.string().datetime().nullable().default(null),
  requireIdentity: z.enum(['none', 'email', 'link']).default('none'),
  autoplay: z.boolean().default(false),
  showBranchMarkers: z.boolean().default(true),
  chapters: z.array(chapterSchema).max(200).default([]),
  transcriptPanel: z.boolean().default(false),
  consentBanner: z.boolean().default(false),
  endScreen: endScreenSchema.default({}),
  rules: z.array(videoRuleSchema).max(200).default([]),
  defaultLocale: z.string().max(10).default('en'),
  genie: z
    .object({ enabled: z.boolean().default(false), greeting: z.string().max(300).optional() })
    .default(
      {},
    ) /** Session variables that buttons can set and conditions can test ({{var.name}}). */,
  variables: z
    .array(variableDefSchema)
    .max(50)
    .refine((v) => new Set(v.map((x) => x.name)).size === v.length, 'Variable names must be unique')
    .default([]),
});
export type VideoSettings = z.infer<typeof videoSettingsSchema>;
export function parseSettings(raw: unknown): VideoSettings {
  const r = videoSettingsSchema.safeParse(raw ?? {});
  return r.success ? r.data : videoSettingsSchema.parse({});
}

export const themeSchema = z.object({
  primaryColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#4f46e5'),
  textColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#111827'),
  backgroundColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#ffffff'),
  fontFamily: z.enum(['system', 'serif', 'mono', 'rounded']).default('system'),
  radius: z.number().min(0).max(32).default(10),
  logoUrl: safeUrl.nullable().default(null),
  logoPosition: z
    .enum(['top-left', 'top-right', 'bottom-left', 'bottom-right'])
    .default('top-right'),
  controls: z
    .object({
      playPause: z.boolean().default(true),
      progress: z.boolean().default(true),
      volume: z.boolean().default(true),
      speed: z.boolean().default(true),
      captions: z.boolean().default(true),
      fullscreen: z.boolean().default(true),
      chapters: z.boolean().default(true),
    })
    .default({}),
  /** Sanitized server-side and scoped to the player root. */
  customCss: z.string().max(20_000).default(''),
  hideBranding: z.boolean().default(false),
});
export type Theme = z.infer<typeof themeSchema>;
export function parseTheme(raw: unknown): Theme {
  const r = themeSchema.safeParse(raw ?? {});
  return r.success ? r.data : themeSchema.parse({});
}
