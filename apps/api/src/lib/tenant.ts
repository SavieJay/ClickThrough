import { Prisma, type PrismaClient } from '@prisma/client';

/**
 * Models that carry a `workspaceId` column. Queries through a tenant-scoped
 * client are always filtered by the workspace, and creates are stamped with it,
 * so a route handler cannot read or write another tenant's rows by accident.
 */
export const TENANT_MODELS = new Set<string>([
  'Invitation',
  'VerifiedDomain',
  'SsoConnection',
  'ScimToken',
  'ApiKey',
  'Folder',
  'Tag',
  'Video',
  'Interaction',
  'Scene',
  'Edge',
  'Viewer',
  'ViewSession',
  'Response',
  'Event',
  'Webhook',
  'WebhookDelivery',
  'Integration',
  'IntegrationLog',
  'AuditLog',
  'Membership',
  'TranscriptChunk',
  'VideoTranslation',
  'AiUsage',
  'ScheduledExport',
  'ExportRun',
]);

const WHERE_OPS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'delete',
  'deleteMany',
  'upsert',
]);

export class TenantViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantViolationError';
  }
}

function stamp(data: unknown, workspaceId: string): unknown {
  if (Array.isArray(data)) return data.map((d) => stamp(d, workspaceId));
  if (data && typeof data === 'object') {
    const row = data as Record<string, unknown>;
    if (row.workspaceId !== undefined && row.workspaceId !== workspaceId) {
      throw new TenantViolationError('Attempted to write a row for another workspace');
    }
    // Relation-style create (`workspace: { connect }`) is rejected to keep a single path.
    if ('workspace' in row) {
      throw new TenantViolationError(
        'Use workspaceId, not the workspace relation, in tenant writes',
      );
    }
    return { ...row, workspaceId };
  }
  return data;
}

export function forWorkspace(db: PrismaClient, workspaceId: string) {
  if (!workspaceId) throw new TenantViolationError('workspaceId is required');
  return db.$extends({
    name: 'tenant-scope',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!model || !TENANT_MODELS.has(model)) return query(args);
          const a = (args ?? {}) as Record<string, unknown>;
          if (WHERE_OPS.has(operation)) {
            a.where = { ...((a.where as object) ?? {}), workspaceId };
          }
          if (
            operation === 'create' ||
            operation === 'createMany' ||
            operation === 'createManyAndReturn'
          ) {
            a.data = stamp(a.data, workspaceId);
          }
          if (operation === 'upsert') {
            a.create = stamp(a.create, workspaceId);
          }
          return query(a);
        },
      },
    },
  });
}

export type TenantDb = ReturnType<typeof forWorkspace>;
export { Prisma };
