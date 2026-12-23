# Deploying ClickThrough

A basic single-server deployment: one Linux host running Docker Compose with Caddy (automatic
HTTPS), the web app, the API, a worker, Postgres and Redis. It suits a pilot or a small
production install. [Scaling](#scaling) covers what to change as traffic grows.

```
            ┌──────────── one host (docker compose) ─────────────┐
 browsers ──▶ caddy :443 ── app.example.com ──▶ web :3000          │
            │            └─ api.example.com ──▶ api :4000 ─┐       │
            │                                   worker ────┼─▶ postgres
            │                                              └─▶ redis
            │   migrate (one-shot, runs before api/worker)        │
            └─────────────────────────────────────────────────────┘
```

Files: [`deploy/compose.prod.yml`](../deploy/compose.prod.yml),
[`deploy/Caddyfile`](../deploy/Caddyfile), [`deploy/.env.example`](../deploy/.env.example).

## 1. Prepare the server

- A Linux VM with Docker Engine and the Compose plugin. 2 vCPU and 4 GB RAM is enough to start;
  video transcoding (ffmpeg in the worker) is the heaviest load.
- Ports 80 and 443 open. Caddy needs both to obtain certificates.
- Two DNS records pointing at the server: `app.example.com` (dashboard and player) and
  `api.example.com` (API). Both must be under the same parent domain so the session cookie works
  across them.

## 2. Configure

```bash
git clone <this repository> clickthrough && cd clickthrough
cp deploy/.env.example deploy/.env
openssl rand -base64 32   # use for MASTER_KEY
openssl rand -base64 32   # use for POSTGRES_PASSWORD
```

Edit `deploy/.env`:

| Setting                                | Notes                                                                                                                                                                        |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_DOMAIN`, `API_DOMAIN`             | The two hostnames above.                                                                                                                                                     |
| `MASTER_KEY`                           | Encrypts integration secrets. **Back it up**: without it they can't be decrypted. The API refuses to start in production with the development key.                           |
| `POSTGRES_PASSWORD`                    | Database password.                                                                                                                                                           |
| `STORAGE_DRIVER`                       | `local` keeps media on the host's `media` volume. Use `s3` (AWS S3, Cloudflare R2, any S3-compatible store) with the `S3_*` settings for durability or more than one server. |
| `MAIL_DRIVER`, `SMTP_URL`, `MAIL_FROM` | Set `MAIL_DRIVER=smtp` to send invitations and password resets.                                                                                                              |
| `ANTHROPIC_API_KEY`                    | Optional. Genie works offline without it.                                                                                                                                    |
| `BILLING_ENABLED`, `SSO_ENABLED`       | Off by default: every workspace has every feature (D57).                                                                                                                     |
| `IMAGE_PREFIX`, `VERSION`              | Which images to run. Keep the defaults to build on the server; see [Published images](#published-images).                                                                    |

The domains are read when the containers start, so changing them needs a restart, not a rebuild.

## 3. Start

Build the images on the server and start:

```bash
docker compose -f deploy/compose.prod.yml --env-file deploy/.env up -d --build
docker compose -f deploy/compose.prod.yml --env-file deploy/.env ps
```

Start-up order: Postgres and Redis become healthy, `migrate` applies database migrations and
exits, then the API and worker start, and Caddy starts once the API and web app are healthy.
Open `https://app.example.com/signup` to create the first account.

To load the demo workspace (3 videos, demo@clickthrough.dev / demo-password-123), use the
`tools` service, which has the full toolchain and isn't started by `up`. Skip this on a real
install; the demo videos stream from a public sample site.

```bash
docker compose -f deploy/compose.prod.yml --env-file deploy/.env run --rm tools npx tsx prisma/seed.ts
```

### Published images

The [Images workflow](../.github/workflows/images.yml) builds the three images on every push to
`claude/dreamy-clarke-bg8evm` and every pull request, starts this exact stack from them and runs
the end-to-end tests through Caddy. On pushes to the repository's default branch (currently
`claude/dreamy-clarke-bg8evm`) it then publishes the tested images to GitHub Container Registry,
tagged with the commit SHA and `latest`:

- `ghcr.io/<github-owner>/clickthrough-api` (API, and migrations)
- `ghcr.io/<github-owner>/clickthrough-worker` (background jobs, with ffmpeg)
- `ghcr.io/<github-owner>/clickthrough-web`

The images don't depend on your domains, so one build serves any install. To run them instead
of building, set `IMAGE_PREFIX=ghcr.io/<github-owner>/clickthrough` (lowercase) in
`deploy/.env`, and `VERSION` to a commit SHA (recommended: you choose when to upgrade) or
`latest` (the newest tested build), then:

```bash
docker compose -f deploy/compose.prod.yml --env-file deploy/.env pull
docker compose -f deploy/compose.prod.yml --env-file deploy/.env up -d --no-build
```

The packages are public, like the repository: a server can pull them without logging in. A
package's visibility can be changed in its settings on GitHub; to pull a private one, first run
`docker login ghcr.io` on the server with a GitHub token that has the `read:packages` scope.

A manual run of the workflow (Actions → Images → Run workflow) builds and tests without
publishing. If you later make `main` the default branch, add it to the workflow's `push`
branches (in both workflows) so publishing follows it.

## Health and logs

| Check                       | Endpoint                                                  |
| --------------------------- | --------------------------------------------------------- |
| API alive                   | `https://api.example.com/healthz`                         |
| API ready (database, Redis) | `https://api.example.com/readyz`                          |
| Web app                     | `https://app.example.com/healthz`                         |
| Worker                      | `http://worker:4001/healthz` (inside the Compose network) |

All services log JSON to stdout: `docker compose -f deploy/compose.prod.yml logs -f api worker`.
Set `OTEL_EXPORTER_OTLP_ENDPOINT` on the API to export traces.

## Upgrades and rollbacks

Building on the server:

```bash
git pull
VERSION=$(git rev-parse --short HEAD) docker compose -f deploy/compose.prod.yml --env-file deploy/.env up -d --build
```

With published images, set `VERSION` in `deploy/.env` to the new commit SHA, then `pull` and
`up -d --no-build` as above.

Images are tagged with `VERSION`, so a rollback is the previous `VERSION` with `up -d --no-build`.
Migrations only move forward; before an upgrade that includes migrations, take a database
backup.

## Backups

- **Postgres** holds everything except media. Back it up daily:
  `docker compose -f deploy/compose.prod.yml exec -T postgres pg_dump -U clickthrough -Fc clickthrough > backup-$(date +%F).dump`.
  Restore with `pg_restore --clean --if-exists -d clickthrough`.
- **Media**: with `STORAGE_DRIVER=local`, back up the `media` volume; with S3 use the bucket's
  versioning or replication.
- **`MASTER_KEY`**: keep a copy outside the server.
- Redis holds queues only (persisted with AOF). Losing it loses queued jobs, not stored data.

## Security notes

- Only Caddy publishes ports. The API trusts one proxy hop for the client IP
  (`TRUST_PROXY_HOPS=1`); if you put another proxy or load balancer in front of Caddy, raise it
  to 2. Never expose the API port directly with a non-zero value, or clients could forge their IP.
- Cookies are `Secure` in production, and HSTS is sent on every response.
- Custom player domains: customers CNAME their domain to `APP_DOMAIN`. Caddy asks the API before
  issuing a certificate, so only verified domains get one.
- Keep the host patched and restrict SSH. The containers run the apps as an unprivileged user.

## Scaling

What to change, roughly in order:

1. **Media to S3/R2** (`STORAGE_DRIVER=s3`). Required before running more than one API or worker
   host. Uploads then go straight to the bucket.
2. **Managed Postgres and Redis.** Point `DATABASE_URL` and `REDIS_URL` at them and remove the two
   services. Redis must not evict keys (`maxmemory-policy noeviction`).
3. **More workers.** `docker compose ... up -d --scale worker=3`. Workers share the queues; one
   worker stores about 1,500 viewer events per second (docs/LOADTEST.md). Transcoding runs one
   video at a time per worker.
4. **More API instances** behind a load balancer. The API is stateless (sessions are in
   Postgres, rate limits in Redis).

Each API and worker process opens up to `DB_POOL` database connections; keep the total under
Postgres's `max_connections` (100 by default).

## What this setup doesn't do

- No zero-downtime deploys: containers restart in place (a few seconds of errors).
- No off-site backups or monitoring alerts. Add them with your host's tooling.
- Image sizes on disk: web about 290 MB, API about 640 MB, worker about 1.1 GB. Most of the
  worker is Debian's ffmpeg, kept over a static build so security fixes arrive with each rebuild.
