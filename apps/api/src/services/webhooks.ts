import type { Webhook, WebhookDelivery } from '@prisma/client';
import type { WebhookEvent } from '@clickthrough/shared';
import { prisma } from '../lib/db';
import { env } from '../lib/env';
import { decryptSecret, encryptSecret, hmacSha256, randomToken } from '../lib/crypto';
import { QUEUES, queue } from '../lib/queue';
import { safeRequest, SsrfError } from '../lib/safe-fetch';
import { integrationTargets, type IntegrationJob } from './integrations';

/**
 * Outgoing webhooks.
 *
 * Every event gets a stable id (`evt_…`) and one WebhookDelivery row per subscribed endpoint.
 * Deliveries run on the worker, signed with the endpoint's own secret:
 *
 *   x-clickthrough-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 *
 * Failed deliveries are retried on a fixed schedule (RETRY_DELAYS_SEC, about 45 hours in total),
 * then marked dead. An endpoint with many dead deliveries in a row is disabled. 410 Gone means
 * "unsubscribe": Zapier hooks are deleted, other endpoints disabled.
 */
export const RETRY_DELAYS_SEC = [60, 300, 1800, 7200, 21600, 43200, 86400];
export const MAX_ATTEMPTS = RETRY_DELAYS_SEC.length + 1;
const DISABLE_AFTER_DEAD = 15;
const BODY_LOG_LIMIT = 2048;

export interface EventEnvelope<T = Record<string, unknown>> {
  id: string;
  type: WebhookEvent | 'webhook.test';
  createdAt: string;
  data: T;
}

export const newSecret = () => `whsec_${randomToken(24)}`;
export const sealSecret = (secret: string) => encryptSecret(secret, env().MASTER_KEY);
export const openSecret = (w: Pick<Webhook, 'secretEnc'>) =>
  decryptSecret(w.secretEnc, env().MASTER_KEY);

export function signPayload(secret: string, ts: number, body: string): string {
  return `t=${ts},v1=${hmacSha256(secret, `${ts}.${body}`)}`;
}

/** Verify a signature header, as a receiver would (exported for docs, tests and the SDK). */
export function verifySignature(
  secret: string,
  header: string,
  body: string,
  toleranceSec = 300,
  now = Date.now(),
): boolean {
  const parts = Object.fromEntries(
    header.split(',').map((kv) => kv.split('=') as [string, string]),
  );
  const ts = Number(parts.t);
  if (!Number.isInteger(ts) || Math.abs(now / 1000 - ts) > toleranceSec || !parts.v1) return false;
  return hmacSha256(secret, `${ts}.${body}`) === parts.v1;
}

export function envelope<T extends Record<string, unknown>>(
  type: EventEnvelope['type'],
  data: T,
): EventEnvelope<T> {
  return { id: `evt_${randomToken(16)}`, type, createdAt: new Date().toISOString(), data };
}

async function enqueueDelivery(id: string, delaySec = 0) {
  await queue(QUEUES.webhooks).add(
    'deliver',
    { deliveryId: id },
    { jobId: `${id}-${Date.now()}`, delay: delaySec * 1000, attempts: 1 },
  );
}

/**
 * Publish an event to the workspace's subscribed webhooks and integrations. Never throws:
 * a broken subscriber must not break the request that produced the event.
 */
export async function emit(
  workspaceId: string,
  type: WebhookEvent,
  data: Record<string, unknown> | (() => Promise<Record<string, unknown> | null>),
  log?: { warn: (o: object, m: string) => void },
  /** Limit delivery, e.g. to what a button's Integrations settings switched on. */
  only?: { webhooks: boolean; providers: string[] },
): Promise<EventEnvelope | null> {
  try {
    const hooks =
      only && !only.webhooks
        ? []
        : await prisma().webhook.findMany({
            where: { workspaceId, active: true, events: { has: type } },
            select: { id: true },
          });
    const integrations = (await integrationTargets(workspaceId, type)).filter(
      (i) => !only || only.providers.includes(i.provider),
    );
    if (!hooks.length && !integrations.length) return null;
    const payload = typeof data === 'function' ? await data() : data;
    if (!payload) return null;
    const evt = envelope(type, payload);
    for (const h of hooks) {
      const d = await prisma().webhookDelivery.create({
        data: {
          workspaceId,
          webhookId: h.id,
          event: type,
          eventId: evt.id,
          payload: evt as object,
          nextRetryAt: new Date(),
        },
      });
      await enqueueDelivery(d.id);
    }
    for (const i of integrations)
      await queue(QUEUES.integrations).add(
        'event',
        { integrationId: i.id, workspaceId, event: evt } satisfies IntegrationJob,
        // One job per integration so a retry never repeats another provider's side effects.
        {
          jobId: `int-${i.id}-${evt.id}`,
          attempts: 5,
          backoff: { type: 'exponential', delay: 30_000 },
        },
      );
    return evt;
  } catch (err) {
    log?.warn({ err: (err as Error).message, type }, 'event emit failed');
    return null;
  }
}

/** Send one delivery attempt. Returns the updated row. */
export async function deliver(deliveryId: string): Promise<WebhookDelivery | null> {
  const d = await prisma().webhookDelivery.findUnique({
    where: { id: deliveryId },
    include: { webhook: true },
  });
  if (!d || d.status === 'success' || d.status === 'dead') return d;
  const hook = d.webhook;
  if (!hook.active && d.event !== 'webhook.test') {
    return prisma().webhookDelivery.update({
      where: { id: d.id },
      data: { status: 'dead', error: 'Endpoint is disabled', nextRetryAt: null },
    });
  }

  const body = JSON.stringify(d.payload);
  const ts = Math.floor(Date.now() / 1000);
  const started = Date.now();
  let code: number | null = null;
  let text: string | null = null;
  let error: string | null = null;
  let permanent = false;
  try {
    const res = await safeRequest(hook.url, {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/json',
        'x-clickthrough-event': d.event,
        'x-clickthrough-delivery': d.id,
        'x-clickthrough-event-id': d.eventId,
        'x-clickthrough-timestamp': String(ts),
        'x-clickthrough-signature': signPayload(openSecret(hook), ts, body),
      },
      maxRedirects: 0,
      timeoutMs: 10_000,
    });
    code = res.statusCode;
    text = (await res.body.text()).slice(0, BODY_LOG_LIMIT);
  } catch (err) {
    error = (err as Error).message.slice(0, 500);
    permanent = err instanceof SsrfError;
  }

  const attempts = d.attempts + 1;
  const ok = code !== null && code >= 200 && code < 300;
  const gone = code === 410;
  const exhausted = attempts >= MAX_ATTEMPTS || permanent || gone;
  const status = ok ? 'success' : exhausted ? 'dead' : 'failed';
  const delay = ok || exhausted ? null : RETRY_DELAYS_SEC[attempts - 1]!;
  const updated = await prisma().webhookDelivery.update({
    where: { id: d.id },
    data: {
      status,
      attempts,
      responseCode: code,
      responseBody: text,
      error: error ?? (ok ? null : code ? `HTTP ${code}` : null),
      durationMs: Date.now() - started,
      lastAttemptAt: new Date(),
      nextRetryAt: delay ? new Date(Date.now() + delay * 1000) : null,
    },
  });
  if (d.event === 'webhook.test') return updated;

  if (ok) {
    if (hook.failureStreak)
      await prisma().webhook.update({ where: { id: hook.id }, data: { failureStreak: 0 } });
  } else if (gone) {
    if (hook.source === 'zapier') await prisma().webhook.delete({ where: { id: hook.id } });
    else
      await prisma().webhook.update({
        where: { id: hook.id },
        data: { active: false, disabledReason: 'The endpoint answered 410 Gone.' },
      });
  } else if (status === 'dead') {
    const h = await prisma().webhook.update({
      where: { id: hook.id },
      data: { failureStreak: { increment: 1 } },
    });
    if (h.failureStreak >= DISABLE_AFTER_DEAD)
      await prisma().webhook.update({
        where: { id: hook.id },
        data: {
          active: false,
          disabledReason: `Disabled after ${DISABLE_AFTER_DEAD} deliveries in a row failed.`,
        },
      });
  }
  if (delay) await enqueueDelivery(d.id, delay);
  return updated;
}

/** Re-send a delivery's payload as a new delivery (same event id, so receivers can dedupe). */
export async function replay(delivery: WebhookDelivery): Promise<WebhookDelivery> {
  const d = await prisma().webhookDelivery.create({
    data: {
      workspaceId: delivery.workspaceId,
      webhookId: delivery.webhookId,
      event: delivery.event,
      eventId: delivery.eventId,
      payload: delivery.payload as object,
      replayOfId: delivery.id,
      nextRetryAt: new Date(),
    },
  });
  await enqueueDelivery(d.id);
  return d;
}

/** Queue a signed `webhook.test` ping to one endpoint. */
export async function sendTest(hook: Webhook): Promise<WebhookDelivery> {
  const evt = envelope('webhook.test', {
    message: 'Test event from ClickThrough',
    webhookId: hook.id,
  });
  const d = await prisma().webhookDelivery.create({
    data: {
      workspaceId: hook.workspaceId,
      webhookId: hook.id,
      event: 'webhook.test',
      eventId: evt.id,
      payload: evt as object,
      nextRetryAt: new Date(),
    },
  });
  await enqueueDelivery(d.id);
  return d;
}

/**
 * Safety net for deliveries whose delayed job was lost (e.g. Redis flushed): re-queue failed
 * deliveries that are overdue. Runs with the 5-minute maintenance tick.
 */
export async function requeueOverdueDeliveries(now = new Date()): Promise<number> {
  const overdue = await prisma().webhookDelivery.findMany({
    where: {
      status: { in: ['failed', 'pending'] },
      nextRetryAt: { lt: new Date(now.getTime() - 15 * 60_000) },
    },
    select: { id: true },
    take: 500,
  });
  for (const d of overdue) await enqueueDelivery(d.id);
  return overdue.length;
}
