import {
  connectHubspotSchema,
  hubspotConfigSchema,
  type HubspotConfig,
} from '@clickthrough/shared';
import { env } from '../../lib/env';
import { badRequest } from '../../lib/errors';
import type { EventEnvelope } from '../webhooks';
import {
  PermanentIntegrationError,
  RetryableIntegrationError,
  type ProviderAdapter,
  type SyncResult,
} from './types';

/**
 * HubSpot via a private-app access token (scopes: crm.objects.contacts.write,
 * crm.schemas.contacts.write). Contacts are upserted by email, so replays are harmless;
 * notes are created once per completed session (the job id dedupes enqueues).
 */
export interface HubspotCreds {
  accessToken: string;
}

/** Custom contact properties ClickThrough writes; created on connect. */
export const HUBSPOT_PROPERTIES = [
  {
    name: 'clickthrough_last_video',
    label: 'ClickThrough: last video',
    type: 'string',
    fieldType: 'text',
  },
  {
    name: 'clickthrough_last_activity',
    label: 'ClickThrough: last activity',
    type: 'datetime',
    fieldType: 'date',
  },
  {
    name: 'clickthrough_last_progress',
    label: 'ClickThrough: last progress (%)',
    type: 'number',
    fieldType: 'number',
  },
  {
    name: 'clickthrough_last_score',
    label: 'ClickThrough: last score (%)',
    type: 'number',
    fieldType: 'number',
  },
  {
    name: 'clickthrough_report_url',
    label: 'ClickThrough: last session report',
    type: 'string',
    fieldType: 'text',
  },
] as const;

const MAX_INLINE_WAIT_MS = 10_000;

async function call(
  token: string,
  method: string,
  path: string,
  body?: unknown,
  waits = 2,
): Promise<{ status: number; json: Record<string, unknown> }> {
  let res: Response;
  try {
    res = await fetch(`${env().HUBSPOT_API_BASE}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': 'ClickThrough/1.0',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new RetryableIntegrationError(`HubSpot unreachable: ${(err as Error).message}`);
  }
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    /* non-JSON error page */
  }
  if (res.status === 429) {
    const ra = Number(res.headers.get('retry-after'));
    const ms = Number.isFinite(ra) && ra > 0 ? ra * 1000 : 10_000;
    if (waits > 0 && ms <= MAX_INLINE_WAIT_MS) {
      await new Promise((r) => setTimeout(r, ms));
      return call(token, method, path, body, waits - 1);
    }
    throw new RetryableIntegrationError('HubSpot rate limit reached', ms);
  }
  if (res.status === 401)
    throw new PermanentIntegrationError('HubSpot rejected the access token (401).');
  if (res.status === 403)
    throw new PermanentIntegrationError('The HubSpot token is missing a required scope (403).');
  if (res.status >= 500) throw new RetryableIntegrationError(`HubSpot answered ${res.status}`);
  return { status: res.status, json };
}

function fail(path: string, r: { status: number; json: Record<string, unknown> }): never {
  const msg = typeof r.json.message === 'string' ? r.json.message : `HTTP ${r.status}`;
  throw new PermanentIntegrationError(`HubSpot ${path}: ${msg}`.slice(0, 500));
}

interface Viewer {
  email: string | null;
  name: string | null;
  attributes: Record<string, unknown>;
}
interface Session {
  id: string;
  progressPct: number;
  scorePct: number | null;
  completed: boolean;
  passed: boolean | null;
  reportUrl: string;
}
interface EventData {
  viewer?: Viewer | null;
  video?: { title: string; shareUrl: string };
  session?: Session;
  response?: { type: string; label: string; rawAnswer: unknown };
  click?: { label: string; timecode: number | null };
}

const scalar = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
    ? String(v).slice(0, 1000)
    : null;

/** Build the contact properties for an event; exported for tests. */
export function contactProperties(
  evt: EventEnvelope,
  config: HubspotConfig,
): Record<string, string> {
  const d = evt.data as EventData;
  const v = d.viewer!;
  const props: Record<string, string> = { email: v.email! };
  if (v.name) {
    const [first, ...rest] = v.name.trim().split(/\s+/);
    props.firstname = first!;
    if (rest.length) props.lastname = rest.join(' ');
  }
  // Form fields with an `attribute` are already merged into the viewer's attributes.
  const fields = v.attributes;
  for (const [key, prop] of Object.entries(config.fieldMap)) {
    const val = scalar(fields[key]);
    if (val !== null) props[prop] = val;
  }
  if (d.video) props.clickthrough_last_video = d.video.title.slice(0, 250);
  props.clickthrough_last_activity = new Date(evt.createdAt).toISOString();
  if (d.session) {
    props.clickthrough_last_progress = String(d.session.progressPct);
    if (d.session.scorePct !== null) props.clickthrough_last_score = String(d.session.scorePct);
    props.clickthrough_report_url = d.session.reportUrl;
  }
  return props;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export function noteBody(d: EventData): string {
  const s = d.session!;
  const parts = [`Watched <b>${esc(d.video?.title ?? 'a video')}</b> to ${s.progressPct}%.`];
  if (s.scorePct !== null)
    parts.push(
      `Score: ${s.scorePct}%${s.passed === null ? '' : s.passed ? ' (passed)' : ' (not passed)'}.`,
    );
  parts.push(`<a href="${esc(s.reportUrl)}">Session report</a>`);
  return parts.join(' ');
}

export function clickNoteBody(d: EventData): string {
  const at =
    d.click?.timecode != null
      ? ` at ${Math.floor(d.click.timecode / 60)}:${String(Math.floor(d.click.timecode % 60)).padStart(2, '0')}`
      : '';
  const parts = [
    `Clicked <b>${esc(d.click?.label ?? 'a button')}</b> in <b>${esc(d.video?.title ?? 'a video')}</b>${at}.`,
  ];
  if (d.session) parts.push(`<a href="${esc(d.session.reportUrl)}">Session report</a>`);
  return parts.join(' ');
}

/** Button clicks are synced when the button itself asks for HubSpot, whatever `events` says. */
const PER_BUTTON = 'button.clicked';

export const hubspot: ProviderAdapter<HubspotCreds, HubspotConfig> = {
  id: 'hubspot',
  parseCredentials(input) {
    const token = connectHubspotSchema.shape.accessToken.parse(
      (input as HubspotCreds)?.accessToken,
    );
    if (!token) throw badRequest('A HubSpot private-app access token is required');
    return { accessToken: token };
  },
  parseConfig: (input) => hubspotConfigSchema.parse(input ?? {}),
  wants: (type, config) => type === PER_BUTTON || (config.events as string[]).includes(type),

  async connect({ accessToken }) {
    let info;
    try {
      info = await call(accessToken, 'GET', '/account-info/v3/details');
    } catch (err) {
      throw badRequest((err as Error).message);
    }
    if (info.status !== 200) throw badRequest(`HubSpot answered ${info.status} to the token check`);
    for (const p of HUBSPOT_PROPERTIES) {
      const r = await call(accessToken, 'POST', '/crm/v3/properties/contacts', {
        ...p,
        groupName: 'contactinformation',
        description: 'Written by ClickThrough',
      }).catch((err: Error) => {
        throw badRequest(err.message);
      });
      // 409 = already exists (reconnect), which is fine.
      if (r.status >= 400 && r.status !== 409) fail('create property', r);
    }
    return { account: `HubSpot portal ${String(info.json.portalId ?? 'unknown')}` };
  },

  async handle(evt, { accessToken }, config): Promise<SyncResult> {
    if (evt.type !== PER_BUTTON && !(config.events as string[]).includes(evt.type))
      return { status: 'skipped', detail: `${evt.type} is not synced` };
    const d = evt.data as EventData;
    if (evt.type === 'response.submitted' && d.response?.type !== 'form')
      return { status: 'skipped', detail: 'Only form submissions are synced' };
    if (evt.type === 'session.completed' && !d.session?.completed)
      return { status: 'skipped', detail: 'Session not completed' };
    if (!d.viewer?.email) return { status: 'skipped', detail: 'Viewer has no email' };

    const up = await call(accessToken, 'POST', '/crm/v3/objects/contacts/batch/upsert', {
      inputs: [
        { idProperty: 'email', id: d.viewer.email, properties: contactProperties(evt, config) },
      ],
    });
    if (up.status >= 300) fail('upsert contact', up);
    const contactId = (up.json.results as { id: string }[] | undefined)?.[0]?.id;
    if (!contactId) fail('upsert contact', up);

    const noteFor =
      evt.type === 'session.completed' ? noteBody : evt.type === PER_BUTTON ? clickNoteBody : null;
    if (noteFor && config.createNotes) {
      const note = await call(accessToken, 'POST', '/crm/v3/objects/notes', {
        properties: { hs_timestamp: evt.createdAt, hs_note_body: noteFor(d) },
        // 202 = note → contact (HubSpot-defined association type).
        associations: [
          {
            to: { id: contactId },
            types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 202 }],
          },
        ],
      });
      if (note.status >= 300) fail('create note', note);
      return { status: 'success', detail: `Updated contact ${contactId} and added a note` };
    }
    return { status: 'success', detail: `Updated contact ${contactId}` };
  },
};
