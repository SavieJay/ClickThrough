# ClickThrough

Interactive video for teams. Import or upload a video, layer questions, buttons, hotspots, forms
and branching paths on a timeline, publish it by link or embed, and see a per-viewer report of what
each person watched, answered and clicked. Connect it to other tools through a scoped REST API
(OpenAPI at `/v1/openapi.json`), signed webhooks, Zapier and HubSpot, or ship videos to an LMS as
SCORM 1.2, SCORM 2004, xAPI or cmi5 packages. Plans are billed through Stripe with a 14-day
trial. Enterprise workspaces get SAML/OIDC single sign-on, SCIM provisioning, a custom player
domain and IP allowlists.

> **Status:** all eight build phases are complete. See the final report in
> [docs/STATUS.md](docs/STATUS.md) and the plan in [docs/PLAN.md](docs/PLAN.md).

## Quick start

Requirements: Node 20+, pnpm 10, Docker (or local Postgres 16 with pgvector, Redis 7, and ffmpeg).

```bash
cp .env.example apps/api/.env          # then set MASTER_KEY: openssl rand -base64 32
echo "NEXT_PUBLIC_API_URL=http://localhost:4000" > apps/web/.env.local
pnpm infra:up                           # postgres, redis (docker compose)
pnpm bootstrap                          # install, generate Prisma client, migrate, seed
pnpm dev                                # API on :4000, web on :3000
```

Sign in at http://localhost:3000/login with **demo@clickthrough.dev / demo-password-123**.

Genie, the AI assistant, works without keys in offline mode: its suggestions are quoted from the
transcript. For results written by Claude and for translation, set `ANTHROPIC_API_KEY` in
`apps/api/.env`.

`pnpm dev` also starts the worker. It stores player events (D35), so views appear under
**Reports** a moment after they happen. The demo workspace is seeded with 140 synthetic
sessions so the dashboards have data.

Billing and SSO are switched off by default (`BILLING_ENABLED`, `SSO_ENABLED`): every workspace
gets every feature with no limits, and the billing and SSO screens are hidden (D57).

To run everything in containers instead: `docker compose --profile app up --build`. To deploy to
a server (Caddy with automatic HTTPS, Postgres, Redis, migrations), see
[docs/DEPLOY.md](docs/DEPLOY.md). To try an embed on a plain page, see
[examples/embed](examples/embed/index.html).

## Repository layout

| Path                  | What                                                          |
| --------------------- | ------------------------------------------------------------- |
| `apps/api`            | Fastify + Prisma REST API (`/v1`), BullMQ worker              |
| `apps/web`            | Next.js dashboard, editor and hosted player page              |
| `packages/shared`     | zod schemas, RBAC, plans, rules engine and other shared logic |
| `packages/player`     | Framework-agnostic embeddable player SDK                      |
| `packages/zapier-app` | Zapier app (REST-hook triggers); deploy with the Zapier CLI   |
| `docs/`               | Architecture, decisions, API reference, player SDK, status    |
| `deploy/`             | Example production edge config (Caddy, on-demand TLS)         |

## Scripts

| Command                                    | Does                                          |
| ------------------------------------------ | --------------------------------------------- |
| `pnpm dev`                                 | API + web in watch mode                       |
| `pnpm test`                                | Unit + API integration tests (needs PG/Redis) |
| `pnpm --filter @clickthrough/web test:e2e` | Playwright E2E                                |
| `pnpm lint` / `pnpm typecheck`             | ESLint / TypeScript                           |
| `pnpm db:migrate` / `pnpm db:seed`         | Prisma migrations / demo data                 |

API tests use the database in `TEST_DATABASE_URL`
(default `postgresql://postgres:postgres@localhost:5432/clickthrough_test`) and truncate it
between tests. **Never point it at a database you care about.**

## Docs

- [Architecture](docs/ARCHITECTURE.md)
- [Decisions](docs/DECISIONS.md)
- [API reference](docs/API.md)
- [Player SDK](docs/PLAYER_SDK.md)
- [Event ingestion load test](docs/LOADTEST.md)
- [Deployment](docs/DEPLOY.md)
- [Status report](docs/STATUS.md)
- [Contributing](CONTRIBUTING.md)
