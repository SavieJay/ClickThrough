import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/db';

export interface AuditActor {
  workspaceId?: string | null;
  actorId?: string | null;
  actorType?: 'user' | 'api_key' | 'system';
  ip?: string | null;
}

export async function audit(
  actor: AuditActor,
  action: string,
  target?: { type: string; id: string } | null,
  meta: Prisma.InputJsonValue = {},
): Promise<void> {
  await prisma().auditLog.create({
    data: {
      workspaceId: actor.workspaceId ?? null,
      actorId: actor.actorType === 'api_key' ? null : (actor.actorId ?? null),
      actorType: actor.actorType ?? 'user',
      action,
      targetType: target?.type ?? null,
      targetId: target?.id ?? null,
      meta: actor.actorType === 'api_key' ? { ...(meta as object), apiKeyId: actor.actorId } : meta,
      ip: actor.ip ?? null,
    },
  });
}
