import { UnrecoverableError } from 'bullmq';
import type { Integration } from '@prisma/client';
import { INTEGRATION_PROVIDERS, type IntegrationProviderId } from '@clickthrough/shared';
import { prisma } from '../../lib/db';
import { env } from '../../lib/env';
import { decryptSecret, encryptSecret } from '../../lib/crypto';
import { HttpError, notFound } from '../../lib/errors';
import type { EventEnvelope } from '../webhooks';
import { hubspot } from './hubspot';
import {
  PermanentIntegrationError,
  RetryableIntegrationError,
  type ProviderAdapter,
} from './types';

/**
 * Providers with an adapter run server-side on events. Zapier is "available" too but is
 * driven by REST-hook webhooks rather than an Integration row; the rest are scaffolds.
 */
export const ADAPTERS: Partial<Record<IntegrationProviderId, ProviderAdapter<unknown, unknown>>> = {
  hubspot: hubspot as ProviderAdapter<unknown, unknown>,
};

export function providerMeta(id: string) {
  const meta = INTEGRATION_PROVIDERS.find((p) => p.id === id);
  if (!meta) throw notFound('Integration');
  return meta;
}

export function adapterFor(id: string) {
  const meta = providerMeta(id);
  const adapter = ADAPTERS[meta.id];
  if (!adapter)
    throw new HttpError(
      501,
      'not_implemented',
      meta.id === 'zapier'
        ? 'Zapier connects from the Zapier side with an API key; there is nothing to configure here.'
        : `${meta.name} is coming soon.`,
    );
  return adapter;
}

export const sealCredentials = (creds: unknown) =>
  encryptSecret(JSON.stringify(creds), env().MASTER_KEY);
export const openCredentials = (i: Pick<Integration, 'credentialsEnc'>): unknown =>
  i.credentialsEnc ? JSON.parse(decryptSecret(i.credentialsEnc, env().MASTER_KEY)) : null;

export interface IntegrationJob {
  integrationId: string;
  workspaceId: string;
  event: EventEnvelope;
}

/** The workspace's active integrations that want this event. */
export async function integrationTargets(workspaceId: string, type: string) {
  const rows = await prisma().integration.findMany({
    where: { workspaceId, active: true, provider: { in: Object.keys(ADAPTERS) } },
    select: { id: true, provider: true, config: true },
  });
  return rows.filter((r) => {
    const a = ADAPTERS[r.provider as IntegrationProviderId]!;
    try {
      return a.wants(type, a.parseConfig(r.config));
    } catch {
      return true; // let the job record the bad config
    }
  });
}

async function record(i: Integration, evt: EventEnvelope, status: string, detail: string) {
  await prisma().integrationLog.create({
    data: {
      workspaceId: i.workspaceId,
      integrationId: i.id,
      event: evt.type,
      status,
      detail: detail.slice(0, 1000),
    },
  });
}

/**
 * Worker entry point: run one event through one integration. Permanent failures flag the
 * integration and stop; transient ones rethrow so BullMQ retries with backoff.
 */
export async function processIntegrationJob(job: IntegrationJob, attempt = 1, maxAttempts = 1) {
  const i = await prisma().integration.findFirst({
    where: { id: job.integrationId, workspaceId: job.workspaceId },
  });
  if (!i || !i.active)
    return { status: 'skipped' as const, detail: 'Integration is off or removed' };
  const adapter = ADAPTERS[i.provider as IntegrationProviderId];
  if (!adapter) return { status: 'skipped' as const, detail: 'No adapter' };
  try {
    const creds = adapter.parseCredentials(openCredentials(i));
    const result = await adapter.handle(job.event, creds, adapter.parseConfig(i.config));
    await record(i, job.event, result.status, result.detail);
    if (result.status === 'success')
      await prisma().integration.update({
        where: { id: i.id },
        data: { status: 'connected', lastError: null, lastSyncAt: new Date() },
      });
    return result;
  } catch (err) {
    const msg = (err as Error).message;
    const retry = err instanceof RetryableIntegrationError && attempt < maxAttempts;
    await record(i, job.event, retry ? 'retrying' : 'failed', msg);
    await prisma().integration.update({
      where: { id: i.id },
      data: { status: 'error', lastError: msg.slice(0, 500) },
    });
    if (retry) throw err;
    if (err instanceof PermanentIntegrationError || err instanceof RetryableIntegrationError)
      throw new UnrecoverableError(msg);
    throw err;
  }
}
