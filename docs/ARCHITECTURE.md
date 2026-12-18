# Architecture

```mermaid
flowchart LR
  subgraph Browser
    D[Dashboard / Editor<br/>Next.js]
    P[Player SDK<br/>hosted page, iframe, script embed]
  end
  subgraph Backend
    A[API<br/>Fastify /v1]
    W[Worker<br/>BullMQ]
  end
  PG[(Postgres + pgvector)]
  R[(Redis<br/>queues, rate limits, cache)]
  S[(S3 / MinIO<br/>originals, HLS, thumbnails)]
  X[Third parties<br/>YouTube, Vimeo, Wistia, HubSpot, Stripe, LLM]

  D -- cookie session + CSRF --> A
  P -- events batch / sendBeacon --> A
  P -- HLS segments --> S
  A --> PG
  A --> R
  A -- presigned URLs --> S
  R --> W
  W --> PG
  W --> S
  W --> X
  A --> X
```

## Request flow

1. `plugins/auth.ts` resolves the principal on every request: a session cookie (`ct_session`,
   stored hashed) or an API key (`Authorization: Bearer ctk_…`, stored hashed).
2. Cookie-authenticated writes must carry `x-csrf-token` matching the session.
3. Workspace routes use `requireWorkspace(permission)`. Users pick the workspace with
   `x-workspace-id` and must be members; API keys are bound to one workspace and checked by scope.
   The workspace IP allowlist (enterprise) is enforced here.
4. The handler gets `req.ctx.db`, a Prisma client extended to inject `workspaceId` into every
   read/update/delete filter and stamp it on every create for tenant tables. Writing a row for
   another workspace throws `TenantViolationError`.

## Data model

See `apps/api/prisma/schema.prisma`. Highlights:

- Every tenant table carries `workspaceId` (denormalised on children such as `Interaction`,
  `Response`, `Event`) so isolation is enforced uniformly at the query layer.
- `Video.version` enables optimistic concurrency for editor autosave.
- Interaction geometry is stored as percentages of the frame (`x`, `y`, `width`, `height`).
- `Event.id` is client-generated, which makes ingestion idempotent.
- Secrets (`Webhook.secretEnc`, `Integration.credentialsEnc`) use envelope encryption
  (`lib/crypto.ts`).

## Processes

| Process | Entry                    | Responsibility                                  |
| ------- | ------------------------ | ----------------------------------------------- |
| api     | `apps/api/src/server.ts` | HTTP API, auth, ingestion, graceful shutdown    |
| worker  | `apps/api/src/worker.ts` | Transcoding, aggregation, webhooks, exports     |
| web     | `apps/web`               | Dashboard, editor, hosted player `/v/:publicId` |
