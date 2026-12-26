# Status report

All eight phases in [PLAN.md](PLAN.md) are built, tested and committed. This report covers what
exists, how it was verified, which parts are adapters or stubs, and what is left. Design choices
and their trade-offs are in [DECISIONS.md](DECISIONS.md) (D1–D69).

Since the build phases: billing and SSO are feature-flagged off by default with full access for
every workspace (D57); the core flow, embeds and phone-sized players were walked through and fixed
(see [Post-build fixes](#post-build-fixes)); event ingestion was load-tested
([LOADTEST.md](LOADTEST.md)); a basic production deployment was added ([DEPLOY.md](DEPLOY.md));
and the images were slimmed, made domain-independent and given a CI workflow that tests them
before publishing (D61). Most recently, buttons gained a full edit panel, 28 click actions,
session variables and per-button integrations ([Buttons](#buttons), D62–D69).

## Run it

```bash
cp .env.example apps/api/.env      # set MASTER_KEY: openssl rand -base64 32
echo "NEXT_PUBLIC_API_URL=http://localhost:4000" > apps/web/.env.local
pnpm infra:up                       # docker compose: postgres (pgvector), redis
pnpm bootstrap                      # install, prisma generate, migrate, seed
pnpm dev                            # API :4000, worker, web :3000
```

Sign in as **demo@clickthrough.dev / demo-password-123**. The demo workspace has 3 published
videos (a quiz, a branching conversation and a product tour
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

## Buttons

The Button panel follows the brief's sections:

| Section             | What it does                                                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Timing              | Show and hide times in `m:ss.t` with a playhead button; pause: don't pause, at show time, or at hide time (holds until clicked); scene                                 |
| Content & behaviour | Button text with merge tags; 28 click actions in five groups, each with its own fields (menus with their own choices, a video picker, API requests with field mapping) |
| Style               | Font and weight, colours, size, radius; transition (none, fade, zoom, slide with direction, bounce, rotate) and duration; 11 looping animations; position and match    |
| Settings            | Spotlight, capture lead, after-click state (no change, hide, disable, change colours), internal label, tooltip, devices, playbar marker                                |
| Variables           | Set, copy or increment (+1) a variable on click; create variables in place; starting values under Settings → Variables                                                 |
| Conditional logic   | "Use a condition?" with show if / hide if on variables, answers, clicks, viewer details and more; other setups open the full logic editor                              |
| Integrations        | Send to HubSpot (when connected, else Connect), ClickFunnels (coming soon), send to webhooks as `button.clicked`                                                       |

The player implements every action and setting. API requests run on the server (D66).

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

| Check                                   | Result                                                                                                          |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `pnpm lint`, `pnpm typecheck`, Prettier | Clean                                                                                                           |
| `pnpm test`                             | 242 tests pass: API 138 (22 files, real Postgres + Redis), shared 73, player 21, Zapier app 3, web 7            |
| `pnpm -r build`                         | API (tsup), player bundle and Next.js production build succeed                                                  |
| Playwright E2E (`pnpm dev`)             | 10 pass, 1 skipped (enterprise: needs both flags on), with axe (WCAG 2 A/AA) on the key pages of each flow      |
| `docker compose --profile app up`       | All containers healthy; full E2E suite passes against it (9 pass, 1 skipped)                                    |
| `deploy/compose.prod.yml` up            | Built images, Caddy (local CA), migrations, all services healthy; 7/7 core E2E specs pass over HTTPS            |
| Images                                  | Web 291 MB, API 641 MB, worker 1,083 MB on disk (were 1,047 and 1,218); unprivileged, read-only app files       |
| Embeds                                  | Plain HTML host page on another origin: desktop Chromium, Pixel 7 and iPhone 13 emulation                       |
| Load test                               | No accepted event lost up to ~20,000 simulated viewers; ~1,500 events/s per worker ([LOADTEST.md](LOADTEST.md)) |
| Seed                                    | 3 ready, published demo videos on an Enterprise workspace                                                       |
| GitHub Actions                          | CI (lint, format, typecheck, unit tests, build) and Images (build, stack, E2E, publish) pass on push            |
| `docker compose config`, actionlint     | Valid (dev and production compose, both workflows); Caddyfile validated with Caddy 2.10.2                       |

The E2E suite includes the brief's required flow (`reporting.spec.ts`, `player.spec.ts`,
`editor.spec.ts`):

1. Sign up, upload a video, add a question and a branch, publish.
2. Watch as an anonymous viewer and answer.
3. Check the per-viewer report and the CSV.
4. Run axe checks on the editor and the player.

`enterprise.spec.ts` covers the billing and security settings and the SSO sign-in entry points.
`buttons.spec.ts` builds two buttons in the Button panel (a held button that increments a
variable, and a second one shown only when the variable is set), reloads, publishes, and plays
them as an anonymous viewer.

### What could not be verified here

The build environment has no access to most third-party hosts. Where that mattered, the code was
tested against local stand-ins that speak the real protocol:

- **Docker:** images were pulled through Google's Docker Hub mirror (Docker Hub itself answers
  429 here) and built through this machine's proxy, so both compose files ran with real
  containers. The [Images workflow](../.github/workflows/images.yml) repeats that on GitHub's
  runners on every push to this branch and every pull request, and passes there: all three images
  build from the unmodified Dockerfiles, the stack comes up healthy, and 8/8 core specs pass
  (including the button flow). It
  then publishes the tested images to GitHub Container Registry (public; anonymous access
  checked). Pulling their layers from this sandbox is blocked by its network policy, so a full
  pull-and-run of the published images has only happened on GitHub's runners, before pushing.
- **Real Safari/WebKit and real phones:** only Chromium is installed; phones were emulated
  (viewport, touch, user agent). iOS Safari plays HLS natively rather than through hls.js, so it
  deserves a check on a device.
- **Stripe:** tested against a fake Stripe HTTP server, with real signatures from the Stripe
  SDK.
- **HubSpot:** tested against a local stub.
- **Zapier:** tested with Zapier's schema validator and app tester.
- **Identity providers:**
  - OIDC was tested against a local provider that issues signed ID tokens (jose).
  - SAML was tested with assertions signed by an openssl certificate (xml-crypto).
  - A sign-in through Okta or Entra ID has not been tried.
- **DNS TXT checks:** tested through a swappable resolver.
- **TLS:** Caddy served the stack with its local CA; Let's Encrypt issuance needs a public host.
- **SMTP:** tested against a local SMTP server.
- **SCORM:** ADL's XSDs are not reachable from here, so SCORM manifests get structural checks.
  cmi5 is checked against its official XSD.

## Post-build fixes

Found by walking the core flow in a browser, embedding the player on a plain page, load-testing
ingestion and rehearsing the deployment:

| Problem                                                                                                                                                   | Fix                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| A correct answer scored nothing: new questions were worth 0 points (report "—", player "0%")                                                              | New questions default to 10 points; the player no longer shows null as 0%  |
| Watch time lost on every pause and at the end (report said 4 s for 8 s watched)                                                                           | Heartbeats flush accumulated time on pause and at the end                  |
| On phone-sized players the question's Submit button sat under the control bar                                                                             | A blocking question sits above the controls and fills players under 520 px |
| `pnpm setup` is a pnpm built-in, so the documented setup never ran                                                                                        | Renamed to `pnpm bootstrap`                                                |
| `docker compose up` needed MinIO images that no longer exist on Docker Hub                                                                                | Local disk storage by default; S3 stays supported (D58)                    |
| Compose `app` profile: web called `localhost:4000` from inside its container; API URL ignored; worker raced migrations                                    | `API_INTERNAL_URL`, build arg, healthcheck-gated start-up                  |
| Viewer rate limits per IP cut off a classroom behind one NAT at ~20 viewers                                                                               | Limits per viewer session (D59)                                            |
| Ingestion worker: 9 database round trips per batch                                                                                                        | 6 round trips, ~50% more throughput; `EVENTS_CONCURRENCY`                  |
| `trustProxy: true` let clients forge their IP with `X-Forwarded-For`                                                                                      | `TRUST_PROXY_HOPS` (default 1)                                             |
| Production could boot with the published development `MASTER_KEY`                                                                                         | Refused at start-up                                                        |
| Signup promised a trial with billing off; timeline showed raw event names; branch graph didn't fit new scenes; Next.js dev badge covered embedded players | Copy follows the flag; labels; re-fit; badge off                           |
| No HSTS on the app domain                                                                                                                                 | Set at the Caddy edge for every site                                       |
| Production compose never started: empty optional settings (`S3_ENDPOINT=""`) failed the API's config check                                                | Empty settings count as unset                                              |
| Web healthcheck hit `/login`, which a custom-domain host answers with 404                                                                                 | `/healthz` answers on every host                                           |
| A slim API image would have shipped Prisma's OpenSSL 1.1 engine (no OpenSSL to detect while installing)                                                   | Stages that generate the client install OpenSSL first                      |
| Development-mode containers asked for the dev-only log formatter                                                                                          | Pretty logs only when it's installed                                       |
| Buttons ignored their custom background, text colour, corner radius and weight in the player                                                              | Applied through CSS variables                                              |
| "Pause video" on a button or text overlay locked the player as if it were a question                                                                      | A soft pause for non-question elements (D64)                               |
| The web image had the API URL compiled in, so a published image fit only one domain                                                                       | `API_PUBLIC_URL` is read at runtime                                        |

## Adapters and stubs (all clearly labelled)

| Area                 | Default without configuration                                                               | Real implementation                             |
| -------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Billing              | **Manual adapter** (outside production): plan changes apply at once; UI says so             | Stripe, with `STRIPE_*` keys and prices         |
| Genie AI             | **Offline** extractive mode (D29)                                                           | Claude, with `ANTHROPIC_API_KEY`                |
| Embeddings           | Local hashing embeddings (D30)                                                              | Voyage, with `VOYAGE_API_KEY`                   |
| Dubbing              | **Stub**: answers 501 `tts_not_configured` (D34)                                            | Needs a TTS vendor and audio mixing (not built) |
| Email                | Console mailer                                                                              | SMTP (`MAIL_DRIVER=smtp`, `SMTP_URL`)           |
| Storage              | Local disk in dev/test                                                                      | S3/MinIO                                        |
| CRM / marketing apps | Salesforce, GA4, Meta Pixel, Sheets, Mailchimp, Slack, ClickFunnels are "coming soon" (501) | HubSpot, Zapier and webhooks work today         |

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
- **Demo videos** stream a public sample HLS file, so the seeded demo needs internet access.
- **Worker image** is about 1.1 GB, mostly Debian's ffmpeg (kept for its security updates, D61).
- **Button conditions and variables** run in the player, so they shape what a viewer sees but
  can't enforce access (D65). **API request buttons** can't send custom headers or secrets (D66).
