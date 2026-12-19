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

| Process | Entry                    | Responsibility                                                          |
| ------- | ------------------------ | ----------------------------------------------------------------------- |
| api     | `apps/api/src/server.ts` | HTTP API, auth, ingestion, graceful shutdown                            |
| worker  | `apps/api/src/worker.ts` | Transcoding, AI indexing, event ingestion, scheduled exports, retention |
| web     | `apps/web`               | Dashboard, editor, hosted player `/v/:publicId`                         |

## Video ingestion

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API
  participant S as Storage (S3/MinIO)
  participant Q as Redis (BullMQ)
  participant W as Worker
  B->>A: POST /videos/uploads (name, size, type)
  A->>S: CreateMultipartUpload
  A-->>B: videoId, partSize, presigned part URLs
  loop each part (3 in parallel, retried)
    B->>S: PUT part → ETag
  end
  B->>A: POST /videos/:id/upload/complete (ETags)
  A->>S: CompleteMultipartUpload
  A->>Q: enqueue media job
  W->>S: download original
  W->>W: ffprobe → HLS ladder, thumbnail, sprite+VTT, captions
  W->>S: upload outputs under videos/{id}/
  W->>A: (DB) status=ready, duration, manifest
  B->>A: GET /media/{id}/{exp}/{sig}/hls/master.m3u8
```

Source adapters (`apps/api/src/sources`) implement `getMetadata()` and `getPlayableSource()` per
source type; the player package implements the matching client-side bindings.
Failed jobs retry 3× with exponential backoff, then land in the `dead-letter` queue.

## Genie (AI assistant)

```mermaid
flowchart LR
  T[Transcript<br/>captions VTT or pasted text] --> C[chunkCues<br/>~600-char windows]
  C --> E[EmbeddingProvider<br/>hash-512 or Voyage]
  E --> V[(TranscriptChunk<br/>vector 512, HNSW)]
  Q[Question] --> E2[embed query] --> K[k-NN by cosine<br/>WHERE workspaceId AND videoId]
  V --> K --> L[LLMProvider<br/>Anthropic or offline]
  L --> Z[zod-validated JSON]
```

- `apps/api/src/ai/llm.ts` defines `LLMProvider`. `AnthropicProvider` uses the official SDK:
  - streaming requests;
  - structured outputs (`output_config.format`);
  - explicit `effort`;
  - prompt caching on the instructions and the reference material;
  - server-side refusal fallbacks.
- `OfflineProvider` runs extractive heuristics with no network, so Genie works without a key and
  tests are deterministic.
- `apps/api/src/ai/genie.ts` holds indexing, retrieval, the tasks (answer, questions, chapters,
  summary, rewrite, translate) and metering. Each call writes an `AiUsage` row, and the
  per-plan monthly quota is checked before each call.
- Transcripts get indexed in these cases:
  - after the media pipeline produces captions (an `ai` queue job);
  - when an author saves a transcript;
  - on first use, if the embedding model has changed since the last index.
- Translations run on the `ai` queue (`VideoTranslation`). The translated caption track is
  written next to the original captions. The text overlay is applied to the viewer manifest
  when the viewer asks for `?lang=`.

## Reporting

```
player ──POST /v1/events──▶ api: verify token, validate ──▶ BullMQ "events" (jobId = session + batch hash)
                                                              │
                                                    worker: ingestBatch
                                                      tx + advisory lock(session)
                                                      INSERT … ON CONFLICT DO NOTHING
                                                      recompute session aggregates from events
answers ──POST …/responses──▶ api: grade, store Response, update score (synchronous)

dashboards / CSV ◀── SQL aggregates over ViewSession, Response, Event (bound workspaceId)
worker "exports" queue: tick every 5 min (due schedules → run → storage → email link / signed webhook)
                        retention daily 03:15 UTC
```

- Answers stay synchronous because the viewer needs the grading result immediately.
- Session aggregates, such as watched time, furthest point, completion and path, are derived
  from events. They can be rebuilt at any time by recomputing from stored events (D35).
- Report pages live under `/app/reports` (overview, sessions, viewers, scheduled exports) and
  `/app/videos/:id/analytics`. Privacy actions are on the viewer report. Retention is on
  `/app/settings`.

## Public API, webhooks and integrations

```
API key ──▶ rate limit (per key) ──▶ auth (scopes → permissions) ──▶ idempotency preHandler ──▶ route
                                                                   (IdempotencyKey row: claim → replay)

domain change (publish, session, answer, identify, export) ──▶ emit(workspace, type, data)
   ├─ WebhookDelivery row per subscribed endpoint ──▶ BullMQ "webhooks" ──▶ deliver(): signed POST,
   │                                                   retry schedule via nextRetryAt; tick re-queues overdue
   └─ one job per integration that wants the event ──▶ BullMQ "integrations" ──▶ adapter.handle()
                                                        (HubSpot upsert/note) → IntegrationLog
```

- `emit` never throws and builds payloads only when someone is subscribed. It runs after the
  change is committed.
- Every attempt and its outcome is stored, so the delivery log and replay work from the
  database, not the queue.
- Integration credentials are envelope-encrypted with `MASTER_KEY`. Adapters (`services/integrations`)
  share one interface: `parseCredentials`, `parseConfig`, `connect`, `wants` and `handle`.
  Scaffolded providers have catalogue entries but no adapter, and answer 501.
- The OpenAPI document is generated from `src/openapi/spec.ts` (zod → JSON Schema) and checked
  against the live routes by a test.
- LMS packages (`services/lms`) are built in memory with fflate. The browser bridge is one
  self-contained function shipped with `Function.prototype.toString()`, so tests run the exact
  code that goes into the zip.
- The Zapier app lives in `packages/zapier-app` and is validated with the Zapier platform
  schema and tester.

## Billing and enterprise

```
plans.ts (shared) ──▶ effectivePlan(ws) ──▶ assertFeature / assertLimit (402) in routes
Stripe Checkout/Portal ──▶ webhook (verified, deduped) ──▶ re-read subscription ──▶ Subscription row
worker "billing" job (hourly) ──▶ meter events (viewer sessions) + trial emails

Browser ─▶ /v1/auth/sso/start/:id ─▶ IdP ─▶ OIDC callback / SAML ACS
            (PKCE+state+nonce cookie)         (InResponseTo + assertion IDs in Redis)
         ─▶ provisionSsoUser: email domain ∈ verified domains? ─▶ user + membership ─▶ session

IdP SCIM client ─▶ /scim/v2 (ctscim_ bearer, hashed) ─▶ memberships (active, scimExternalId)

videos.customer.com ─▶ Caddy (on-demand TLS, asks /v1/public/custom-domains/check)
                    ─▶ web proxy: only /v/:id and /embed/:id of that workspace
```

- **Code:** billing (`services/billing.ts`), SSO (`services/sso.ts`, `routes/sso.ts`), SCIM
  (`routes/scim.ts`), domains (`routes/domains.ts`, `lib/dns-verify.ts`) and security settings
  (`routes/security.ts`, `services/custom-domains.ts`).
- **Membership** gains `active`, `provisionedBy` (`invite`/`sso`/`scim`) and `scimExternalId`.
  `requireWorkspace` refuses inactive memberships and enforces the workspace IP allowlist.
- **CORS** is decided per request: the app origin gets credentialed CORS; a verified custom
  domain gets uncredentialed CORS on `/v1/public/*` only.
- **Settings UI:** `/app/settings/billing` (plans, trial, usage) and `/app/settings/security`
  (domains, SSO, SCIM, IP allowlist, custom domain).
