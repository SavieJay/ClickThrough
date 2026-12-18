import fp from 'fastify-plugin';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/db';
import { sha256 } from '../lib/crypto';
import { HttpError } from '../lib/errors';

/**
 * Idempotency-Key support for state-changing requests (Stripe-style).
 *
 * - The first request with a key runs and its response (status + JSON body) is stored.
 * - A retry with the same key and the same request replays that response, with
 *   `Idempotent-Replayed: true`, without running the handler again.
 * - The same key with a different method, path or body is a client bug: 422.
 * - A retry while the first request is still running: 409.
 *
 * Keys are scoped to the caller (API key, or user + workspace), kept for 24 hours, and only
 * successful or client-error responses are stored: after a 5xx, the key is released so the
 * client can retry. 401/403/409/429 are not stored either, since they do not reflect the
 * result of running the request.
 */
const HEADER = 'idempotency-key';
const TTL_MS = 24 * 3600_000;
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const NOT_STORED = new Set([401, 403, 409, 429]);

declare module 'fastify' {
  interface FastifyRequest {
    idempotencyId?: string;
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(value ?? null);
}

export default fp(async (app) => {
  app.addHook('preHandler', async (req, reply) => {
    const raw = req.headers[HEADER];
    if (raw === undefined || !MUTATING.has(req.method)) return;
    const key = Array.isArray(raw) ? raw[0] : raw;
    if (!key || key.length > 255 || !/^[\x21-\x7e]+$/.test(key))
      throw new HttpError(
        400,
        'bad_request',
        'Idempotency-Key must be 1–255 visible ASCII characters',
      );
    const p = req.principal;
    if (!p) return; // unauthenticated requests are rejected later anyway
    const workspaceId =
      p.kind === 'api_key'
        ? p.apiKey.workspaceId
        : typeof req.headers['x-workspace-id'] === 'string'
          ? req.headers['x-workspace-id']
          : null;
    const principal =
      p.kind === 'api_key' ? `key:${p.apiKey.id}` : `user:${p.user.id}:${workspaceId}`;
    const id = sha256(`${principal}\n${key}`);
    const path = req.url.split('?')[0]!;
    const requestHash = sha256(`${req.method}\n${req.url}\n${canonical(req.body)}`);

    await prisma().idempotencyKey.deleteMany({ where: { id, expiresAt: { lt: new Date() } } });
    const claimed = await prisma().idempotencyKey.createMany({
      data: [
        {
          id,
          workspaceId,
          method: req.method,
          path,
          requestHash,
          expiresAt: new Date(Date.now() + TTL_MS),
        },
      ],
      skipDuplicates: true,
    });
    if (claimed.count === 1) {
      req.idempotencyId = id;
      return;
    }
    const prior = await prisma().idempotencyKey.findUnique({ where: { id } });
    if (!prior) throw new HttpError(409, 'idempotency_in_progress', 'Retry this request');
    if (prior.requestHash !== requestHash)
      throw new HttpError(
        422,
        'idempotency_key_reused',
        'This Idempotency-Key was used with a different request',
      );
    if (prior.state !== 'done')
      throw new HttpError(
        409,
        'idempotency_in_progress',
        'A request with this Idempotency-Key is still being processed',
      );
    reply.header('idempotent-replayed', 'true');
    return reply.code(prior.statusCode ?? 200).send(prior.responseBody ?? undefined);
  });

  app.addHook('onSend', async (req, reply, payload) => {
    const id = req.idempotencyId;
    if (!id) return payload;
    req.idempotencyId = undefined;
    const status = reply.statusCode;
    let body: Prisma.InputJsonValue | typeof Prisma.DbNull = Prisma.DbNull;
    let storable = status < 500 && !NOT_STORED.has(status);
    if (storable && typeof payload === 'string' && payload.length) {
      try {
        body = JSON.parse(payload) as Prisma.InputJsonValue;
      } catch {
        storable = false;
      }
    } else if (storable && payload !== undefined && payload !== null && payload !== '') {
      storable = false; // streams and buffers are not replayable
    }
    if (storable)
      await prisma().idempotencyKey.update({
        where: { id },
        data: { state: 'done', statusCode: status, responseBody: body },
      });
    else
      await prisma()
        .idempotencyKey.delete({ where: { id } })
        .catch(() => undefined);
    return payload;
  });

  // A request that fails before onSend (e.g. aborted) must not leave the key locked.
  app.addHook('onResponse', async (req) => {
    if (req.idempotencyId)
      await prisma()
        .idempotencyKey.delete({ where: { id: req.idempotencyId } })
        .catch(() => undefined);
  });
});

/** Drop expired idempotency records (called by the daily maintenance job). */
export async function purgeIdempotencyKeys(now = new Date()) {
  return (await prisma().idempotencyKey.deleteMany({ where: { expiresAt: { lt: now } } })).count;
}
