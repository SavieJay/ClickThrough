# Status report

All eight phases in [PLAN.md](PLAN.md) are built, tested and committed. This report covers what
exists, how it was verified, which parts are adapters or stubs, and what is left. Design choices
and their trade-offs are in [DECISIONS.md](DECISIONS.md) (D1–D56).

## Run it

```bash
cp .env.example apps/api/.env      # set MASTER_KEY: openssl rand -base64 32
echo "NEXT_PUBLIC_API_URL=http://localhost:4000" > apps/web/.env.local
pnpm infra:up                       # docker compose: postgres (pgvector), redis, minio
pnpm setup                          # install, prisma generate, migrate, seed
pnpm dev                            # API :4000, worker, web :3000
```

Sign in as **demo@clickthrough.dev / demo-password-123**. The demo workspace is on the
Enterprise plan. It has 3 published videos (a quiz, a branching conversation and a product tour
with lead capture) and 140 synthetic viewer sessions.

## What was built

| Phase                   | Highlights                                                                                                                                                                                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Foundation           | pnpm monorepo, strict TypeScript, env validation, Prisma data model, password + Google/Microsoft sign-in, workspaces, invitations, 4-role RBAC, audit log, seed                                                                                                                         |
| 2. Ingestion            | Presigned multipart uploads, an ffmpeg worker (probe, HLS ladder, thumbnails, sprites), YouTube/Vimeo/Wistia/URL sources, signed media URLs, the library UI                                                                                                                             |
| 3. Editor               | Timeline, overlay canvas, questions, buttons, hotspots, forms, scenes and branching, a rules engine, personalisation, scoring, theming, autosave                                                                                                                                        |
| 4. Player SDK           | Framework-agnostic player: HLS, overlays, server-side grading, batched events, embed script and postMessage bridge, accessibility, i18n                                                                                                                                                 |
| 5. Genie AI             | Transcript chunking, pgvector retrieval, Claude provider (streaming, caching, server-side fallbacks), offline extractive mode, question writing, viewer Q&A, translation                                                                                                                |
| 6. Reporting            | Queued event ingestion, dashboards, per-viewer and per-session reports, CSV and scheduled exports, data-subject export/anonymise/erase, retention                                                                                                                                       |
| 7. Integrations & API   | OpenAPI 3.1 checked against the routes, scoped API keys, per-key rate limits, idempotency keys, signed webhooks with retries/log/replay, HubSpot, a Zapier app, SCORM 1.2/2004, xAPI and cmi5 export                                                                                    |
| 8. Billing & enterprise | Stripe plans with feature flags and a 14-day trial, metered overage, trial and payment emails, verified domains, OIDC and SAML SSO with JIT provisioning and enforcement, SCIM 2.0, custom player domains (on-demand TLS), IP allowlists, billing and security settings UI, SMTP mailer |

## Security requirements

| Requirement                       | Where                                                                                                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OWASP Top 10                      | The rows below; zod validation on every input; scrypt passwords (D4); generic auth errors; rate-limited auth; audit log                                                                           |
| CSRF                              | Synchronizer token for cookie sessions (D5); API keys and SCIM tokens are bearer-only; the SAML ACS relies on the signature + InResponseTo                                                        |
| Strict CSP                        | API: `default-src 'none'`. Web: per-request nonce with `'strict-dynamic'` and no inline scripts (D56); `frame-ancestors 'none'` except player pages, which use each video's embed allowlist (D26) |
| Sanitised user HTML/CSS           | Editor documents are sanitised on save (`services/editor.ts`, `lib/css.ts`)                                                                                                                       |
| Signed media URLs                 | HMAC with expiry in the path (D14)                                                                                                                                                                |
| Encrypted integration secrets     | Envelope encryption with `MASTER_KEY` (D6): HubSpot tokens, webhook secrets, OIDC client secrets                                                                                                  |
| Per-tenant isolation              | `workspaceId` on every tenant table (D3) and the `forWorkspace` query extension, which rejects cross-tenant access; `tenant.test.ts`                                                              |
| SSRF on URL imports               | `lib/safe-fetch.ts`: DNS-pinned, private ranges and odd ports blocked, re-checked per redirect; also used for webhooks, HubSpot and OIDC                                                          |
| Upload validation                 | Allowlisted content types with matching extensions, size limit, ffprobe before transcoding                                                                                                        |
| Rate limiting                     | Redis-backed global per-IP limit, stricter auth limits, per-API-key buckets (D43)                                                                                                                 |
| GDPR export/delete                | Per-viewer export, anonymise and erase, plus workspace retention (D40)                                                                                                                            |
| Cookie-less viewer tracking       | Viewer sessions use no cookies by default (D24)                                                                                                                                                   |
| Enterprise access control (added) | SSO limited to DNS-verified domains (D49), enforcement with owner break-glass (D51), IP allowlists with lockout protection (D54)                                                                  |

## Verification

All results below are from the final run on this branch.

| Check                                   | Result                                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `pnpm lint`, `pnpm typecheck`, Prettier | Clean                                                                                                        |
| `pnpm test`                             | 211 tests pass: API 125 (19 files, real Postgres + Redis), shared 63, player 17, Zapier app 3, web 3 (proxy) |
| `pnpm -r build`                         | API (tsup), player bundle and Next.js production build succeed                                               |
| Playwright E2E                          | 9/9 pass, with axe (WCAG 2 A/AA) on the key pages of each flow                                               |
| Seed                                    | 3 ready, published demo videos on an Enterprise workspace                                                    |
| `docker compose config`                 | Valid                                                                                                        |

The E2E suite includes the brief's required flow (`reporting.spec.ts`, `player.spec.ts`,
`editor.spec.ts`):

1. Sign up, upload a video, add a question and a branch, publish.
2. Watch as an anonymous viewer and answer.
3. Check the per-viewer report and the CSV.
4. Run axe checks on the editor and the player.

`enterprise.spec.ts` covers the billing and security settings and the SSO sign-in entry points.

### What could not be verified here

The build environment has no Docker daemon and no access to most third-party hosts. Where that
mattered, the code was tested against local stand-ins that speak the real protocol:

- **`docker compose up`:** not run, because there is no Docker daemon. Postgres and Redis ran
  natively instead. The compose file validates, and CI uses the same service images.
- **Stripe:** tested against a fake Stripe HTTP server, with real signatures from the Stripe
  SDK.
- **HubSpot:** tested against a local stub.
- **Zapier:** tested with Zapier's schema validator and app tester.
- **Identity providers:**
  - OIDC was tested against a local provider that issues signed ID tokens (jose).
  - SAML was tested with assertions signed by an openssl certificate (xml-crypto).
  - A sign-in through Okta or Entra ID has not been tried.
- **DNS TXT checks:** tested through a swappable resolver.
- **On-demand TLS:** the Caddy config is an example; issuing real certificates was not tried.
- **SMTP:** tested against a local SMTP server.
- **SCORM:** ADL's XSDs are not reachable from here, so SCORM manifests get structural checks.
  cmi5 is checked against its official XSD.

## Adapters and stubs (all clearly labelled)

| Area                 | Default without configuration                                                   | Real implementation                             |
| -------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------- |
| Billing              | **Manual adapter** (outside production): plan changes apply at once; UI says so | Stripe, with `STRIPE_*` keys and prices         |
| Genie AI             | **Offline** extractive mode (D29)                                               | Claude, with `ANTHROPIC_API_KEY`                |
| Embeddings           | Local hashing embeddings (D30)                                                  | Voyage, with `VOYAGE_API_KEY`                   |
| Dubbing              | **Stub**: answers 501 `tts_not_configured` (D34)                                | Needs a TTS vendor and audio mixing (not built) |
| Email                | Console mailer                                                                  | SMTP (`MAIL_DRIVER=smtp`, `SMTP_URL`)           |
| Storage              | Local disk in dev/test                                                          | S3/MinIO                                        |
| CRM / marketing apps | Salesforce, GA4, Meta Pixel, Sheets, Mailchimp, Slack are "coming soon" (501)   | HubSpot, Zapier and webhooks work today         |

## Known limitations and suggested next steps

- **Dubbing** needs a TTS provider and audio mixing.
- **SCIM** supports Users only. Groups (for role mapping) and Bulk are not implemented.
- **Turning on SSO enforcement** does not end existing password sessions; they expire normally
  (D51). Revoking them at enforcement time would be a small follow-up.
- **SAML** handles sign-in only. Single logout and encrypted assertions are not supported.
- **Custom domains:** webhook and integration payloads still link to the app domain (D53).
  An admin on a downgraded plan who left an IP allowlist in place can clear it through the
  API; the settings UI hides the section without the feature.
- **Enterprise checkout** is sales-led. There is no self-serve contract flow.
- **Zapier:** publishing the app (`zapier push`) needs a Zapier account.
- **Prisma** stays on v6 (D7). Upgrading to v7 is a separate task.
