import { z } from 'zod';

/** Events a webhook (or Zapier hook) can subscribe to. */
export const WEBHOOK_EVENTS = [
  'video.published',
  'video.unpublished',
  'session.started',
  'session.completed',
  'response.submitted',
  'viewer.identified',
  'button.clicked',
  'export.ready',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const WEBHOOK_EVENT_DESCRIPTIONS: Record<WebhookEvent, string> = {
  'video.published': 'A video was published (or republished).',
  'video.unpublished': 'A video was taken offline.',
  'session.started': 'A viewer started watching a video.',
  'session.completed': 'A viewer reached the end of a video.',
  'response.submitted': 'A viewer answered a question or submitted a form.',
  'viewer.identified': 'A viewer gave their email (form, gate or personalised link).',
  'button.clicked': 'A viewer clicked a button that has “Send to webhooks” switched on.',
  'export.ready': 'A scheduled export finished and can be downloaded.',
};

const webhookUrl = z
  .string()
  .trim()
  .url()
  .max(2048)
  .refine((u) => /^https?:\/\//i.test(u), 'Use an http(s) URL');

export const createWebhookSchema = z.object({
  url: webhookUrl,
  description: z.string().trim().max(200).nullable().optional(),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length),
  active: z.boolean().default(true),
});
export const updateWebhookSchema = createWebhookSchema.partial();

export const listDeliveriesSchema = z.object({
  status: z.enum(['pending', 'success', 'failed', 'dead']).optional(),
  event: z.enum(WEBHOOK_EVENTS).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(64).optional(),
});

/** Zapier REST-hook subscription (created by the Zapier app with the user's API key). */
export const zapierSubscribeSchema = z.object({
  hookUrl: webhookUrl,
  event: z.enum(WEBHOOK_EVENTS),
});

export const LMS_FORMATS = ['scorm12', 'scorm2004', 'xapi', 'cmi5'] as const;
export type LmsFormat = (typeof LMS_FORMATS)[number];
export const LMS_FORMAT_LABELS: Record<LmsFormat, string> = {
  scorm12: 'SCORM 1.2',
  scorm2004: 'SCORM 2004 (4th edition)',
  xapi: 'xAPI (Tin Can)',
  cmi5: 'cmi5',
};
export const lmsExportSchema = z.object({
  format: z.enum(LMS_FORMATS),
  /** Completion rule reported to the LMS. */
  completion: z.enum(['watched', 'passed']).default('watched'),
  /** Passing score (0–100) for SCORM/cmi5 mastery; defaults to the video's passing score. */
  masteryScore: z.coerce.number().int().min(0).max(100).optional(),
});

/** CRM / marketing integrations. `available` providers are implemented end to end. */
export const INTEGRATION_PROVIDERS = [
  {
    id: 'hubspot',
    name: 'HubSpot',
    category: 'CRM',
    status: 'available',
    description:
      'Create or update contacts from identified viewers and log completed videos as notes.',
  },
  {
    id: 'zapier',
    name: 'Zapier',
    category: 'Automation',
    status: 'available',
    description:
      'Trigger Zaps from viewer events using the ClickThrough Zapier app and an API key.',
  },
  {
    id: 'salesforce',
    name: 'Salesforce',
    category: 'CRM',
    status: 'coming_soon',
    description: 'Sync identified viewers to leads and contacts.',
  },
  {
    id: 'ga4',
    name: 'Google Analytics 4',
    category: 'Analytics',
    status: 'coming_soon',
    description: 'Send player events to a GA4 property via the Measurement Protocol.',
  },
  {
    id: 'meta_pixel',
    name: 'Meta Pixel',
    category: 'Analytics',
    status: 'coming_soon',
    description: 'Send conversions when viewers complete videos or submit forms.',
  },
  {
    id: 'google_sheets',
    name: 'Google Sheets',
    category: 'Productivity',
    status: 'coming_soon',
    description: 'Append each response as a row in a spreadsheet.',
  },
  {
    id: 'clickfunnels',
    name: 'ClickFunnels',
    category: 'Marketing',
    status: 'coming_soon',
    description: 'Add viewers who click a button to your ClickFunnels contacts with a tag.',
  },
  {
    id: 'mailchimp',
    name: 'Mailchimp',
    category: 'Email',
    status: 'coming_soon',
    description: 'Add identified viewers to an audience with tags.',
  },
  {
    id: 'slack',
    name: 'Slack',
    category: 'Notifications',
    status: 'coming_soon',
    description: 'Post a message to a channel when someone completes a video.',
  },
] as const;
export type IntegrationProviderId = (typeof INTEGRATION_PROVIDERS)[number]['id'];
export const INTEGRATION_PROVIDER_IDS = INTEGRATION_PROVIDERS.map((p) => p.id) as [
  IntegrationProviderId,
  ...IntegrationProviderId[],
];

export const HUBSPOT_SYNC_EVENTS = [
  'viewer.identified',
  'response.submitted',
  'session.completed',
] as const;

export const hubspotConfigSchema = z.object({
  events: z.array(z.enum(HUBSPOT_SYNC_EVENTS)).default([...HUBSPOT_SYNC_EVENTS]),
  createNotes: z.boolean().default(true),
  /** Viewer attribute / form field key → HubSpot contact property internal name. */
  fieldMap: z
    .record(
      z.string().trim().min(1).max(64),
      z
        .string()
        .trim()
        .regex(
          /^[a-z][a-z0-9_]{0,99}$/,
          'Use the property’s internal name (lowercase, underscores)',
        ),
    )
    .refine((m) => Object.keys(m).length <= 50, 'Map at most 50 fields')
    .default({}),
});
export type HubspotConfig = z.infer<typeof hubspotConfigSchema>;

export const connectHubspotSchema = z.object({
  /** Private-app access token; omit to keep the stored one while updating settings. */
  accessToken: z.string().trim().min(10).max(500).optional(),
  config: hubspotConfigSchema.default({}),
});

export const updateIntegrationSchema = z.object({
  active: z.boolean().optional(),
  config: z.record(z.unknown()).optional(),
});
