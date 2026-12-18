# ClickThrough — Build Plan

ClickThrough is an interactive video platform. Teams import a video, layer interactions on a
timeline, publish by link or embed, and get per-viewer reports.

## Folder structure

```
.
├── apps/
│   ├── api/            Fastify + Prisma REST API (/v1), auth, RBAC, ingestion, webhooks
│   │   ├── prisma/     schema.prisma, migrations, seed.ts
│   │   └── src/
│   │       ├── lib/        env, db, crypto, logger, storage, queue
│   │       ├── plugins/    auth, rbac, tenant scoping, rate limit, errors
│   │       ├── routes/     one module per resource
│   │       ├── services/   domain logic (videos, interactions, reporting, ...)
│   │       └── worker/     BullMQ worker entry (transcode, webhooks, exports)
│   └── web/            Next.js App Router dashboard, editor, hosted player page
├── packages/
│   ├── shared/         zod schemas, types, rules engine, personalization, scoring
│   └── player/         framework-agnostic player SDK (HLS + adapters + overlay renderer)
├── docs/               PLAN, ARCHITECTURE, DECISIONS, API, PLAYER_SDK
├── docker-compose.yml  postgres(pgvector), redis, minio, api, web, worker
└── .github/workflows/  CI
```

## Phases

1. Foundation — monorepo, tooling, env validation, Prisma data model, auth, workspaces,
   invitations, RBAC, audit log, seed.
2. Video ingestion — presigned multipart upload, ffmpeg worker (HLS, thumbnails, sprites),
   VideoSource adapters (YouTube/Vimeo/Wistia/URL), library UI.
3. Interactive editor — timeline, overlay canvas, interaction types, branching, rules, theming.
4. Player SDK — HLS playback, overlay renderer, event batching, embeds, a11y, i18n.
5. Genie AI — transcript chunking, pgvector RAG, LLMProvider (Anthropic), AI editor helpers.
6. Reporting — ingest pipeline, per-viewer reports, dashboards, exports, privacy tools.
7. Integrations & API — OpenAPI, API keys, webhooks, HubSpot/Zapier, SCORM/xAPI/cmi5.
8. Billing & enterprise — Stripe plans, feature flags, trial, SSO, custom domains, IP allowlists.
