# Decisions

Choices made where the brief was ambiguous or a trade-off was needed. Newest at the bottom.

### D1. Fastify over NestJS

Fastify is lighter, fast, and its plugin/hook model maps directly onto our auth → RBAC → tenant
pipeline. Route modules stay small without a DI framework.

### D2. Workspace selection via `X-Workspace-Id` header

Users can belong to several workspaces. Rather than prefix every path with `/workspaces/:id`, the
dashboard sends `X-Workspace-Id`. API keys are bound to one workspace, so public API paths stay
clean (`/v1/videos`).

### D3. Denormalised `workspaceId` on every tenant table

Lets one Prisma extension (`lib/tenant.ts`) enforce isolation for all models, including children
like `Response` and `Event`, without joins.

### D4. Password hashing with scrypt (node:crypto)

Avoids native build dependencies (argon2/bcrypt) while remaining a memory-hard KDF
(N=2^15, r=8, p=1). Hash format is self-describing so parameters can be raised later.

### D5. Sessions are opaque DB rows; CSRF via synchronizer token

Session tokens are random 256-bit values stored as SHA-256 hashes. Cookies are `HttpOnly`,
`SameSite=Lax`, `Secure` in production. Each session has a CSRF token returned by `/auth/me` that
must be echoed in `x-csrf-token` on non-GET requests. Login/signup and public endpoints opt out.

### D6. Envelope encryption with a master key from env

Each secret gets a fresh AES-256-GCM data key wrapped by `MASTER_KEY`. In production the master
key should live in a KMS; the `encryptSecret`/`decryptSecret` functions are the seam.

### D7. Prisma 6 (not 7)

Prisma 6 is stable and well understood; v7 changes client generation and config. Upgrade later.

### D8. Agent-safe test database reset

Tests run `prisma migrate deploy` once and `TRUNCATE` all tables between tests in the dedicated
`clickthrough_test` database, instead of `migrate reset`.

### D9. Trial = 14 days of the Pro plan

New workspaces start `trialing` on Pro with no card, so users can try every gated feature.

### D10. shadcn/ui components are vendored by hand

The shadcn CLI fetches from its registry; we hand-write the same pattern (Radix-free where possible,
`cva` + `tailwind-merge`) in `apps/web/components/ui`.

### D11. Role model

Roles are cumulative: viewer ⊂ editor ⊂ admin ⊂ owner. Members can only assign roles at or below
their own; a workspace must always keep an owner. API key scopes map onto the same permissions.

### D12. Invitation tokens returned in non-production

`POST /v1/invitations` returns the raw token when `NODE_ENV !== 'production'` to make local and
E2E testing possible without an SMTP server. Production only emails it.

### D13. Local storage driver for dev/test

MinIO is the default in Docker Compose, but `STORAGE_DRIVER=local` writes to disk and emulates
presigned multipart uploads: part URLs point at `PUT /v1/uploads/local/:token` (HMAC-signed,
expiring). This keeps the browser upload path identical (presigned PUT per part → ETag →
complete) and lets tests run the full pipeline without S3.

### D14. Signed media URLs carry the signature in the path

`/media/{videoId}/{exp}/{sig}/hls/master.m3u8`. Relative segment and variant URIs inside HLS
playlists resolve under the same signed prefix, so no playlist rewriting is needed, and the
expiry is rounded to the hour so URLs are CDN-cacheable. The original upload is never served.
With S3 the endpoint 302-redirects to a short-lived presigned GET.

### D15. Third-party sources play in their own players

YouTube, Vimeo and Wistia are not downloaded (terms of service). We store the provider id,
fetch oEmbed metadata, and the player wraps the provider's official player API. YouTube oEmbed
has no duration; set `YOUTUBE_API_KEY` to fetch it from the Data API, otherwise the editor reports
it once the player loads.

### D16. URL imports are copied and transcoded; HLS URLs stream from source

A direct file URL (or presigned S3 URL) is downloaded by the worker through the SSRF-safe fetcher
(public IPs only, connection pinned to the validated address, redirects re-validated, size cap)
and run through the same pipeline as uploads. `.m3u8` URLs are played directly.

### D17. Video deletes are soft

`DELETE /v1/videos/:id` sets `deletedAt` and unpublishes, so viewer reports survive.
A retention job (Phase 6) purges media and rows after the workspace retention period.

### D18. HLS ladder

360p/540p/720p/1080p (only rungs at or below the source height), H.264 + AAC, 4-second segments
with keyframes every 2 seconds. Sprite sheet of ≤100 tiles with a WebVTT index for scrub previews.
Embedded text subtitles are extracted to WebVTT; otherwise the pluggable
`TranscriptionProvider` (no-op by default) may generate captions.

### D19. The editor saves whole documents

The editor keeps the full document (interactions, scenes, edges, settings, theme) in a client
store and autosaves it 1.2 s after edits settle with `PUT /editor` and the loaded `version`.
The server replaces children in one transaction and bumps the version; a stale version gets
`409` and the editor stops and asks to reload instead of merging. Simpler and safer than
per-field patches, and it makes undo/redo a purely client-side history (100 steps; rapid
edits to the same field coalesce into one step).

### D20. Scenes that reach the end of the timeline are terminal

Branch validation reports a scene with no way out as a dead end, except the scene(s) with the
latest end time: playback ends there naturally. Dead ends are warnings; missing start scene,
several start scenes, broken targets and bad ranges are errors and block publishing.

### D21. Neutral embed naming

The script embed uses `<div data-clickthrough-id="…">` with `/embed.js`, and the iframe uses
`/embed/:publicId`. The spec's example attribute name belongs to another product, so we use our
own name.

### D22. Editor details

- Freehand drawings are stored as SVG path data in a 0–100 viewBox relative to the element's box,
  validated by a strict path-character regex.
- Hotspot motion uses keyframes; dragging a hotspot that has keyframes edits (or inserts) the
  keyframe at the playhead.
- Branches are edges from an answer option to a scene, from a scene to the next scene ("then"),
  or implicit from button/hotspot "Go to scene" actions (shown dashed in the graph).
- The branch graph (React Flow) is excluded from automated axe checks; every action in it is also
  available from the accessible scene list and the inspector.
- Seeded demo videos stream a public HLS test stream. In sandboxes without internet access the
  editor shows "Playback error" for them; uploaded videos play from local storage.

### D23. Grading happens on the server; the manifest has no answer keys

The public manifest strips correct flags, accepted answers and feedback. The player submits each
answer and shows the result the server returns. Only the editor preview grades locally, using
the author-only preview manifest, and it records nothing.

### D24. Cookie-less viewer sessions

Viewer sessions are identified by an HMAC-signed token kept in memory. The player sets no
cookies. Events that have not been sent yet are buffered in `localStorage` under `ct_events_*`;
they contain no identity data. If a theme enables the consent banner, the player tracks nothing
until the viewer accepts. `maxAttempts` only applies to identified viewers (personalized links
or email gates), because anonymous viewers cannot be told apart.

### D25. Event ingestion is synchronous and idempotent (superseded by D35)

`POST /v1/events` validates each batch, drops event ids it already holds, and updates session
aggregates using only the new events. Watched seconds come from heartbeats, capped at 15 s per
heartbeat. Phase 6 moves this behind a queue without changing the contract. Beacons are sent as
`text/plain` so the browser does not need a CORS preflight.

### D26. Embeds and CSP

`/v/:id` and `/embed/:id` get a per-video `frame-ancestors` CSP from a Next.js proxy, built from
the video's domain allowlist. Responses are cached for 60 s. If the API cannot be reached, the
proxy allows framing (fail open), because the API still refuses to serve an unpublished or
expired video. The dashboard can never be framed. The script embed (`/embed.js`, 1.2 KB gzipped)
only injects iframes and relays postMessage events. The player never runs in the host page's
DOM.

### D27. Player bundle

The player is plain TypeScript and DOM, with no framework. The SDK entry has to stay under
40 KB gzipped, and a unit test enforces this. hls.js and the YouTube, Vimeo and Wistia adapters
are loaded only when a video needs them. The player imports only zod-free modules from
`@clickthrough/shared`.

Limits:

- Only enter animations are applied.
- Certificates support Latin-1 text only (other characters print as `?`).
- Payment gates return 501 until billing exists (Phase 8).

### D28. Genie providers and defaults

- Claude, through the official Anthropic SDK, is the default LLM. The model comes from
  `ANTHROPIC_MODEL` and defaults to `claude-opus-5-5`.
- Every Genie task asks for JSON through structured outputs and validates it with zod.
- Requests send an explicit effort: `low` for Q&A, rewrites, chapters, summaries and
  translations, and `medium` for question writing.
- Requests use streaming, cache the instructions and the transcript block, and opt into
  server-side fallbacks (`fallbacks: "default"`). If a safety classifier declines a request, it
  is re-run on a fallback model instead of failing. A request that is still refused comes back
  as a 422 `ai_declined`.
- `LLMProvider` is a small interface (`generate(request) → validated JSON`), so another vendor
  can be added without touching the tasks.

### D29. Offline mode when no key is set

Without `ANTHROPIC_API_KEY`, Genie uses `OfflineProvider`, an extractive engine. It works as
follows:

- answers quote the best-matching transcript sentences;
- questions are fill-in-the-blank or true/false, built from transcript sentences;
- chapters are titled with keywords;
- summaries pick the most central sentences.

The UI labels this mode, and the provider never claims to translate: translation returns 503. We
chose this over hiding Genie so that the demo and the tests work with no keys and no network.

### D30. Embeddings: local hashing by default, Voyage optional

Anthropic has no embeddings endpoint. The default embedder is local: it hashes unigrams and
bigrams into a signed, sub-linear vector with 512 dimensions, L2-normalised. That needs no
service and is good enough for keyword-heavy questions about a single video. Setting
`EMBEDDINGS_PROVIDER=voyage` with `VOYAGE_API_KEY` switches to Voyage semantic embeddings,
truncated to 512 dimensions so the same `vector(512)` column and HNSW index work.

Each chunk stores `embedModel`. Queries only compare vectors from the same model, and a model
change triggers a re-index on first use.

### D31. Retrieval is scoped in SQL and in the service

The k-NN query is raw SQL, because Prisma cannot express `<=>`. Its `WHERE` clause filters by
`workspaceId` and `videoId`, and all values are bound parameters. The vector literal is built
only from numbers we produced. Before indexing or reading, `ensureIndex` also checks that the
video belongs to the caller's workspace through the tenant-scoped client. So even a buggy route
cannot index or read another tenant's transcript.

### D32. Prompt-injection handling

Transcripts and author text are untrusted:

- They go in a separate `<reference>` block. The system prompt tells the model to ignore
  instructions inside it and to return plain text only.
- Output is schema-validated and length-capped. It is only ever rendered as text (React text
  nodes, or `textContent` in the player).
- Generated questions are added to the editor as drafts the author reviews. They pass the same
  interaction schemas as hand-made ones when saved.
- Viewer Q&A responses return only timestamps, not transcript text. Viewer Q&A is limited to 10
  requests per minute per IP and counts against the workspace quota.

### D33. Translations

A translation covers three kinds of text:

- the caption cues;
- every viewer-facing string in interaction configs, found by an allowlist of keys (`prompt`,
  `label`, `heading`, …);
- end-screen, chapter and greeting text.

The results are stored as a path → text overlay, along with the video version they were made
from. Applying the overlay only replaces paths that already hold strings, so ids, URLs, answer
keys and geometry can't change. Editing the video marks a translation `outdated` until it is run
again.

Limits:

- Grading feedback from `/responses` is still in the original language.
- Accepted answers for free-text questions are not translated.

### D34. Dubbing is an adapter stub

`TtsProvider` defines the contract. The default `StubTtsProvider` reports itself unavailable, so
`…/dub` records `dubStatus: unavailable` and returns 501 `tts_not_configured`. A real adapter
needs a TTS vendor plus an audio-mixing step in the media pipeline. That is out of scope for now.

## Phase 6: Reporting

### D35. Event ingestion goes through a queue; the session is recomputed from its events

D25 is superseded. `POST /v1/events` now authenticates the batch, validates it and queues it
on BullMQ (`events`), then returns `202 { queued }`. The job id is the session id plus a hash of
the sorted event ids, so a client retry of the same batch is a single job. The worker stores
the rows with `createMany … skipDuplicates`, which drops ids that are already stored. It then
**recomputes** the session's aggregates from all of its stored events in SQL: watched seconds,
furthest point, completion and the scene path. It does not add deltas. The whole thing runs in
one transaction under `pg_advisory_xact_lock(hashtext(sessionId))`. Out-of-order batches,
redelivered jobs and concurrent workers therefore all converge on the same numbers. Client
timestamps are clamped to the time the API received the batch.

`EVENT_INGEST=inline` stores batches during the request instead, with the same code. Tests use
it, and so can single-process deployments. The default is `queue`.

### D36. Dashboards are computed on the fly

Overview, per-video and drop-off numbers are SQL aggregates over `ViewSession`. They use the
`(workspaceId, startedAt)` and `(workspaceId, videoId, startedAt)` indexes, and the range is
capped at 366 days. That is fast up to a few million sessions per workspace. Past that the plan
is daily rollup tables filled by the worker; the API response shape would not change. Every raw
SQL statement binds `workspaceId` as a parameter. Prisma reads go through the tenant-scoped
client.

- **Audience retention** is "share of views whose furthest point reached x%", in 5% steps, from
  `maxProgressPct`. It counts seeking ahead as reaching. That is the simplest honest definition.
- **Question statistics** use each session's latest attempt.
- **Shown counts** are distinct sessions with an `interaction.shown` event.

### D37. Per-viewer reports for identified viewers, per-session reports for everyone

Anonymous viewers cannot be told apart (D24), so the drill-down unit is the session. The session
report has the answers, path, context and timeline. Once a viewer identifies themselves (a form,
an email gate or a personalised link), a viewer report groups all their sessions. The viewers
list, the viewer CSV and every summary exclude anonymised viewers.

### D38. CSV exports

There are three kinds: `sessions`, `viewers` and `responses`. A `responses` export has one row
per session and one column per question, form, gate or calendar element, using the latest
attempt. Graded questions add a "(correct)" column. If the export spans several videos, each
column name is prefixed with the video's title. Every file starts with a UTF-8 BOM so Excel
detects the encoding. Every cell goes through the formula-injection guard (a leading `= + - @`
gets a `'` prefix). Downloads are audited (`report.export`).

### D39. Scheduled exports: signed links, signed webhooks

Schedules are daily or weekly at an hour in UTC (Core plan and above). Every 5 minutes the
worker claims the schedules that are due. It moves `nextRunAt` with a compare-and-set, so two
workers never run the same one. Each run covers the time since the previous run. The file is
stored in object storage and never sent as an email attachment. Recipients get a link that
expires after 7 days, `/v1/exports/download/:runId?exp&sig` (HMAC over the run id and expiry
with a key derived from `MASTER_KEY`), so they need no account.

A webhook receives a JSON `export.ready` notice with that link. The request carries:

- `x-clickthrough-timestamp`;
- `x-clickthrough-signature: sha256=HMAC(key, "<timestamp>.<body>")`.

The URL goes through the SSRF guard when it is saved and again when it is called, with no
redirects. Phase 7 replaces the per-workspace key with webhook endpoint secrets.

### D40. Data-subject requests: export, anonymise, erase

These need `viewer:privacy` (admin and above) and are audited.

- **Export** returns one JSON file: the viewer, their sessions, answers and events.
- **Anonymise** keeps the analytics but removes the person. It clears name, email, external id
  and attributes, clears referrer and UTM on their sessions, and replaces free-text, form,
  gate, audio, video and drawing answers with `{ redacted: true }`. Graded choice answers stay,
  so pass rates are unchanged.
- **Erase** deletes the viewer, their sessions (cascading to answers and events) and their
  recordings in storage. Their views disappear from the dashboards.

The workspace setting `retentionDays` (Settings page) runs nightly at 03:15 UTC. It deletes
sessions older than the window together with their recordings, then removes viewers who have no
sessions left and have not been updated within the window. Raw player events are always
pruned after `DEFAULT_EVENT_RETENTION_DAYS` (395), or sooner if the workspace window is
shorter. Session aggregates keep the dashboards meaningful after that.

### D41. Charts are dependency-free SVG

The report charts are small React SVG components. Each chart has one series in a single
validated blue, so no legend is needed. Each has a hover tooltip, an `aria-label` and a "Show
as table" view, so no value is available only as a graphic. The SVG is drawn at its measured
width, so axis text stays at a readable size. The demo seed adds 140 deterministic synthetic
sessions (example.com viewers) so the reports are not empty.

### D42. Public API: one spec, checked against the routes

The public API is the same `/v1` API the dashboard uses, reached with an API key. There is no
second set of routes. `src/openapi/spec.ts` lists every operation available to API keys with
its scope, query/body (the shared zod schemas) and response schema, and generates OpenAPI 3.1.
A test builds the document, validates it with swagger-parser, and calls every operation with a
key that has exactly the documented scope (it must not get 403) and with a key that lacks it
(it must get 403). So the document cannot drift from the code. The recursive interaction
`conditions` type is documented as a free-form object.

### D43. Per-key rate limits and stored idempotency

Rate limits are counted per API key (`API_KEY_RATE_LIMIT`, default 300/min) and per IP for
everything else, in Redis. Idempotency keys are stored in Postgres, not Redis, so a replayed
answer survives a Redis flush. The row id is `sha256(principal + key)`. A row is claimed with
`createMany … skipDuplicates`, so two concurrent requests cannot both run. The stored response
is replayed only for the same request hash. Responses that should be retried for real (5xx,
401/403/409/429) are not stored, and their claim is released. Keys expire after 24 hours; the
nightly job removes them.

### D44. Webhooks: database-driven deliveries

Each endpoint has its own secret, encrypted with `MASTER_KEY`. It is shown once at creation or
rotation. The signature header follows the common `t=…,v1=…` scheme over `t.body`.

Each delivery is a row that records status, attempts, `nextRetryAt`, response and duration.
The queue job is only a trigger. A 5-minute tick re-queues any delivery that is more than 15
minutes overdue, so a lost job delays a delivery but never drops it. Replay creates a new
delivery with the same event id, and the log shows it as a replay.

Endpoints that keep failing are turned off after 15 dead deliveries in a row, and at once on
`410 Gone`. A Zapier hook that answers 410 is deleted, which is the REST-hook contract. Every
attempt re-runs the SSRF check, with no redirects. The old per-schedule export webhook URL
(D39) remains as a simple notice; `export.ready` is also sent to webhook endpoints.

### D45. Integrations: adapters behind one queue; HubSpot via private-app token

An integration is a row per workspace and provider with encrypted credentials and a JSON
config. `emit` adds one job per integration that `wants` the event. One job per provider keeps
retries from repeating another provider's side effects. HubSpot uses a private-app token rather
than OAuth: it needs no app registration or public callback URL, and a workspace admin can
create one in a minute. Marketplace OAuth can be added later behind the same adapter.

- **Contacts:** upserted by email through the batch upsert endpoint, so replays are harmless.
- **Rate limits:** a 429 with a short `Retry-After` (10 s or less) is waited out in the job.
  A longer one goes back to the queue's backoff.
- **Auth failures:** a 401 or 403 marks the integration `error` and stops retrying.

Salesforce, GA4, Meta Pixel, Google Sheets, Mailchimp and Slack are listed as "coming soon".
They answer 501, and webhooks or Zapier cover them in the meantime.

### D46. Zapier app as a workspace package

`packages/zapier-app` is a CommonJS Zapier platform app with one REST-hook trigger per event
and custom auth that tests the key with `GET /v1/api-key`. Its `samples.json` is generated from
the API's event samples, and an API test fails if the two drift. Tests validate the definition
with Zapier's own schema and run every operation through `zapier-platform-core`'s app tester
against a local stub. Publishing to Zapier (`zapier push`) needs a Zapier account and is not
part of CI.

### D47. LMS packages stream the hosted player

Packages contain a launch page, the manifest and a bridge script. They do not contain the
video. The page embeds `/embed/:publicId`, so packages stay small, republished edits reach
learners without re-uploading, and analytics keep working. The trade-off is that learners need
network access to ClickThrough, and a video's embed allowlist must include the LMS domain.

- **Bridge:** listens only to messages from the player iframe's origin and window.
- **Mastery:** the LMS's own mastery or passing score wins over the package's.
- **Leaving early:** suspends the attempt (SCORM `exit=suspend`) instead of completing it.
- **Validation:** every manifest is checked with xmllint. Structure is checked with
  fast-xml-parser: identifiers resolve, and every referenced file is in the zip. cmi5 is
  validated against the official CourseStructure XSD, vendored as a test fixture under
  Apache-2.0.
- **SCORM schemas:** ADL's XSDs are hosted where this environment cannot fetch them, so SCORM
  manifests get the structural checks only.
- **Runtime tests:** the runtime runs in a separate VM context against mock SCORM 1.2 and 2004
  APIs and a mock LRS.

## Phase 8: Billing & enterprise

### D48. Plans are code; gates answer 402

The four plans (Starter, Core, Pro, Enterprise) live in `packages/shared/src/plans.ts`, so the
API, the web app and the pricing page read the same limits and feature flags. `effectivePlan`
decides what a workspace gets: an expired trial or a canceled subscription falls back to
Starter, and `past_due` keeps the paid plan while Stripe retries the card.

- **Features** (`assertFeature`) fail with **402 `plan_required`**. `details.plan` names the
  cheapest plan that has the feature, so the UI can link to the upgrade.
- **Hard limits** (videos, seats) fail with **402 `limit_reached`** and report `max` and `used`.
  Seats count active members plus pending invitations.
- **Soft limit:** viewer sessions never stop playback. Sessions over the plan's allowance are
  billed as metered usage.
- **Downgrades never break published work.** Published videos keep playing. Branching is
  checked when you publish, not when a video is played. Audit history beyond 7 days is hidden,
  not deleted. Anyone can clear an IP allowlist, on any plan.
- **New workspaces** trial Pro for 14 days with no card. Emails go out 3 days before the trial
  ends and when it ends (sent once each, tracked on the subscription).

### D49. SSO and SCIM only vouch for verified domains

A workspace's identity provider is controlled by that workspace's admins. If it could sign in
any email address, an admin could take over accounts that belong to other people. So SSO sign-in,
just-in-time provisioning and SCIM all accept only addresses in a domain the workspace has proved
it owns with a DNS TXT record (`_clickthrough.<domain>`). A domain can be verified by one
workspace only.

Within a verified domain the IdP is authoritative. Its sign-in links to the existing account
with that email, so people who joined by password can move to SSO without losing their history.
A person deactivated in ClickThrough, or whose membership SCIM deactivated, cannot sign in through
SSO. New people get the connection's default role, which is never owner.

### D50. SSO protocols: maintained libraries, server-side state

- **OIDC** uses `openid-client`: discovery, authorization code with PKCE, `state` and `nonce`,
  and ID-token validation. Every request to the IdP goes through the SSRF-guarded fetch
  (the one used for URL imports, D16), and the issuer is checked by discovery when the connection is saved. State lives in a
  short-lived httpOnly cookie scoped to `/v1/auth/sso`.
- **SAML** uses `@node-saml/node-saml`. Assertions must be signed. Unsolicited responses are
  refused: `InResponseTo` must match a request this API issued. Request IDs and assertion IDs
  live in Redis, so any API instance can finish a login, and a replayed response fails because
  its request ID is consumed on first use.
- **Client secrets** are envelope-encrypted with `MASTER_KEY` and never returned by the API.
- **Operator-trusted IdPs:** an operator whose IdP runs on a private network adds it to
  `SSRF_ALLOWED_HOSTS`. The variable is read from the environment only, never from user input.
- **Failures** in the browser flow redirect to `/login?error=<code>`. The page shows a fixed
  message for each code and never echoes free text from the URL.

### D51. SSO enforcement with a break-glass path

When enforcement is on, password sign-up and sign-in, and Google/Microsoft sign-in, are refused
for emails in the workspace's verified domains (403 `sso_required`, with the SSO start URL). The
password is checked first, so the refusal does not reveal which emails have accounts.

- **Break-glass:** workspace owners are exempt, so a broken IdP cannot lock everyone out.
- **No blind lockouts:** the admin who turns enforcement on must have signed in with that
  connection at least once.
- **Downgrades:** SSO is an Enterprise feature. If the plan drops, discovery and SSO sign-in stop
  and password sign-in works again. Nobody is locked out by a downgrade.
- **Existing sessions** stay valid when enforcement is turned on. They expire normally.

### D52. SCIM provisions memberships, not accounts

ClickThrough accounts can belong to several workspaces, so a SCIM `User` maps to the person's
membership in the workspace: the SCIM id is the membership id.

- **Deprovisioning** (`PATCH active=false` or `DELETE`) deactivates the membership. The person
  loses access at once, and their history and authored content stay.
- **Owners** cannot be deactivated through SCIM.
- **Profile changes** (names) only apply to people in the workspace's verified domains, because
  profiles are shared across workspaces.
- **Tokens** are random `ctscim_` bearer tokens stored as SHA-256, shown once, revocable.
- **Scope:** Users only. Groups and Bulk are not implemented. The filters IdPs actually send
  (`userName eq`, `externalId eq`, `emails eq`) are supported.

### D53. Custom player domains serve player pages only

A workspace can put its player on a subdomain such as `videos.example.com`. Ownership is proved
with a TXT record, and the subdomain is CNAME'd to the web host. Apex domains are refused because
they cannot carry a CNAME.

- **Certificates:** in production, Caddy's on-demand TLS asks
  `GET /v1/public/custom-domains/check?domain=` before issuing a certificate, so certificates
  are issued only for verified, entitled domains (`deploy/Caddyfile`).
- **What is served:** with `APP_HOSTS` set, the web proxy treats any other host as a custom
  domain. It serves only `/v/:id`, `/embed/:id` and `embed.js` there, and only for that
  workspace's videos (checked through the embed-policy endpoint). The dashboard, sign-in and
  cookies never appear on a customer's domain.
- **CORS:** a verified custom domain gets CORS on `/v1/public/*` only, without credentials.
  The app origin keeps credentialed CORS.
- **Share links** from the editor use the custom domain once it is live. Webhook and
  integration payloads keep the app URL, which works for every video.

### D54. IP allowlists

Workspaces can restrict dashboard and API-key access to IPv4/IPv6 addresses and CIDR ranges.
Matching uses Node's `BlockList`. Ranges wider than /8 (IPv4) or /16 (IPv6) are refused as
likely mistakes.

- **Lockout protection:** saving a list that does not include the admin's current address is
  refused.
- **Clearing** the list is allowed on any plan.
- **Viewers** watching published videos are not affected: the allowlist protects the workspace,
  not the audience.
- **Client IP:** comes from Fastify's `trustProxy`. Deployments must strip client-supplied
  `X-Forwarded-For` at the edge (Caddy does).

### D55. Stripe is the source of truth; a labelled manual adapter for development

- **With `STRIPE_SECRET_KEY`:** plan changes go through Checkout and the Customer Portal.
  Webhooks are verified, deduplicated by event id, and handled by re-reading the subscription
  from Stripe, so out-of-order delivery cannot leave stale state.
- **Without a key, outside production:** the clearly labelled **manual** adapter applies plan
  changes immediately, so the app and E2E tests work offline. In production with no key, billing
  is off rather than free.
- **Usage metering:** viewer sessions are reported hourly as Stripe meter events. Each event is
  a delta since the last report, with an idempotent identifier, and the previous month is
  settled on the 1st.
- **Enterprise** is sales-led (no self-serve checkout).

### D56. Nonce-based CSP for every page

Until Phase 8, dashboard pages took a static CSP from `next.config.ts`. Its `script-src`
included `'unsafe-inline'`, because Next.js emits inline bootstrap scripts. Now `proxy.ts`
builds the policy for every page request:

- **Nonce:** a fresh random nonce, with `script-src 'nonce-…' 'strict-dynamic'`. Next.js reads
  the nonce from the request's CSP header and adds it to its own scripts. Scripts those load
  (the YouTube, Vimeo and Wistia APIs) are allowed by `'strict-dynamic'`. There is no
  `'unsafe-inline'` for scripts; development builds add `'unsafe-eval'` for hot reload.
- **Framing:** `frame-ancestors 'none'` on every page except the player pages, which keep each
  video's embed allowlist (D26).
- **Cost:** pages render per request (`dynamic = 'force-dynamic'` in the root layout), because
  a prerendered page cannot carry a per-request nonce. The dashboard is client-rendered and
  per-user anyway, so little is lost.
- **Styles** keep `'unsafe-inline'`. Overlay positioning and themes use inline styles, and
  style injection is far less dangerous than script injection.

A unit test checks the policy shape and that each request gets a new nonce. A production-build
check confirmed that every emitted `<script>` carries the nonce and that pages hydrate with no
CSP violations.

## After Phase 8

### D57. Billing and SSO are feature-flagged off by default

Real Stripe and identity-provider testing is deferred, so both areas ship switched off:

- `BILLING_ENABLED=false` (default): `effectivePlan` returns Enterprise for every workspace, so
  all features are on and no limit applies. The `/v1/billing` routes are not registered, the
  hourly metering and trial-email job is not scheduled, and the Plan & billing tab is hidden.
- `SSO_ENABLED=false` (default): the SSO login, SSO admin, verified-domain and SCIM routes
  (including `/scim/v2`) are not registered, and stored SSO enforcement is ignored at login. The
  web hides "Sign in with SSO" and the SSO/SCIM settings.
- `GET /v1/meta/features` reports both flags to the web app; `GET /v1/workspace` now includes
  the workspace's effective `features` so settings screens no longer need the billing API.

The rest of the code is unchanged, so turning a flag on restores Phase 8 behaviour. The API
tests for billing, plans and SSO set both flags; a separate test covers the defaults. The
enterprise E2E spec skips itself unless the running API has both flags on.

### D58. Local disk is the default media store; MinIO is gone from Compose

The `minio/minio` and `minio/mc` images no longer pull from Docker Hub ("repository does not
exist"), so `docker compose up` failed before any app code ran. Compose now starts only Postgres
and Redis. Media goes to local disk (`STORAGE_DRIVER=local`, now also the code default), which the
API already serves through signed URLs. In the containerised `app` profile the API and worker share
a `media` volume. S3 remains supported for production (AWS S3, Cloudflare R2 or any S3-compatible
store) by setting `STORAGE_DRIVER=s3` and the `S3_*` variables. This supersedes the MinIO default
in D13.

### D59. Viewer rate limits are per session

The ingestion load test (docs/LOADTEST.md) showed the per-IP viewer limits would cut off a
classroom or office behind one NAT address at about 20 viewers. `/v1/events` is now limited to
120 batches a minute per session token (checked after body parsing; requests without a token fall
back to the IP), `/v1/public/sessions/:id/responses` to 60 a minute per session, and session starts
to 300 a minute per IP. Session tokens are signed, so the per-session budget cannot be multiplied
without starting sessions, which stays IP-limited.

### D60. Production deployment: one Compose host behind Caddy

`deploy/compose.prod.yml` runs Caddy, web, API, worker, Postgres and Redis on one host, with a
one-shot `migrate` service that the API and worker wait for. Caddy terminates TLS for the app and
API domains, issues on-demand certificates only for custom domains the API has verified, and sets
HSTS on every site. Only Caddy publishes ports. Because the API sits behind exactly one proxy, it
now trusts a fixed number of proxy hops (`TRUST_PROXY_HOPS`, default 1) instead of every
`X-Forwarded-For` entry, which let clients forge their IP and slip past IP allowlists and rate
limits. In production the API refuses to start with the development `MASTER_KEY` from
`.env.example`. Kubernetes manifests and zero-downtime deploys are left for later; DEPLOY.md says
what to change as traffic grows.

### D61. Slim, domain-independent images, tested in CI before they're published

The runtime images now hold only what they run. The web image uses Next.js standalone output
(traced server files, static assets and `public/`), switched on by `NEXT_OUTPUT=standalone`
inside the Docker build so local `next start` is unchanged. The API Dockerfile has three
targets: `api` (production dependencies, the bundle and the Prisma CLI, so it also runs
`migrate`), `worker` (the same plus ffmpeg) and `build` (the full toolchain, used by the
`tools` service for seeding and maintenance). Debian's ffmpeg is kept over smaller static builds:
it parses untrusted uploads, and Debian's packages get security fixes with every rebuild. The
browser's API URL is runtime configuration (`API_PUBLIC_URL`, passed to the page in a `<meta>`
tag and used for the CSP), so one image serves any domain; `NEXT_PUBLIC_API_URL` remains the
build-time fallback for local development. `.github/workflows/images.yml` builds the images,
starts `deploy/compose.prod.yml` from them with Caddy's local CA (`CADDY_GLOBAL_OPTIONS`), runs
the core end-to-end tests through Caddy and, only on pushes to the default branch, publishes them
to GitHub Container Registry tagged with the commit SHA and `latest`. Both workflows run on pushes
to `claude/dreamy-clarke-bg8evm`, the repository's only and default branch; pushes queue rather
than cancel each other, so a publish never stops halfway.

## Button editing

### D62. A dedicated Button panel, in the order of the brief, with our own wording

Buttons get their own inspector panel in place of the four tabs other elements use. It has seven
collapsible sections: Timing, Content & behaviour, Style, Settings, Variables, Conditional logic
and Integrations. Which sections are open is remembered in `localStorage`, and a closed section
shows a one-line summary. Times read and write as `m:ss.t`. The field also accepts plain seconds
and `h:mm:ss`, refuses typos such as `1:75`, and has a button that takes the playhead. The
wording is our own:

- The brief's "gelatine" and "jumbotron" effects are **Jelly** and **Grow**.
- Its menu, pop-out and card actions are **Open a menu**, **Open a side panel** and **Show a
  card**.
- "Genie AI" is this product's own assistant, so it keeps its name in the code and appears as
  **Open the AI assistant**.

The internal **Label** is the element's existing `title`, which reports, the timeline and
integrations already use, so nothing needed migrating. **Match another element** copies its size
or position once rather than linking the two: a live link would need layout constraints the
stage doesn't have. Hotspots and menu choices use the same action editor, limited to the actions
that make sense there.

### D63. Button settings live in the element's JSON; old rows get defaults when read

The new settings live in the interaction's `config` and `style` JSON and are described by zod
schemas with defaults, so there is no database migration. The API now parses each stored row
when it reads it, so buttons saved before these settings existed come back with defaults
(`variables: []`, integrations off, and so on). A row that no longer validates is returned as
stored, and the editor's save validation reports it, rather than failing the whole document.

### D64. "Pause at show time" is a soft pause; "pause at hide time" holds until clicked

**At show time** pauses when the button appears, and Play or a click continues. Before this
change, any element with `pauseVideo` locked the player as if it were a question, which left
viewers stuck on buttons and text overlays. Only questions and other blocking elements block
now. **At hide time** stops playback at the button's hide time and keeps the button on screen
until it is clicked. Play then nudges the button and announces "Click the button to continue."
instead of resuming. Several held buttons release together when any of them is clicked.

### D65. Session variables: per viewer session, evaluated in the player

Each video declares its variables (a name and a starting value) under Settings → Variables;
buttons can also create one. A click can set a variable to a value (merge tags allowed), copy
another variable, or add 1. Text shows a variable as `{{var.name}}`, and conditions test it with
the new `variable` fact. Variables last for one viewing and are not stored with the session.
Button conditions and variables are worked out in the player, so they decide what a viewer
sees, not what they are allowed to do. Server-side gates (grading, gates and paywalls, the
certificate pass rule) never depend on them.

### D66. "Send an API request" runs on our server, never in the viewer's browser

The author sets the method (GET or POST), the URL, an optional JSON body, and which reply
fields to save into variables. The manifest and translations leave out the URL and body, so
viewers never see them. The player sends only the current variable values (at most 50, 500
characters each) to `POST /v1/public/sessions/:id/interactions/:interactionId/request`. The
server then makes the call:

- `{{var.name}}` values are percent-encoded in the URL, and the call is refused if they change
  its host.
- In the body, values are escaped as JSON string contents, and the result must still parse.
- The call goes through the same SSRF guard as webhooks and URL imports (public addresses only),
  times out after 5 s, and reads at most 64 KB.
- Only the mapped fields come back. Each session gets 20 calls a minute.

Custom headers and stored secrets are left out: they would need per-button secret storage.
Authors who need them can point the button at their own endpoint or use webhooks.

### D67. Clicks reach webhooks and HubSpot per button

The new `button.clicked` webhook event is sent only for buttons whose **Send to webhooks** switch
is on. That keeps a busy video from flooding subscribers with every click. The older "send to
webhooks" click action still works and counts as the switch being on. **Send to HubSpot** adds a
timeline note to the viewer's contact for each click and updates the contact. It needs the
viewer's email, which is why the panel suggests **Capture lead**. Clicks are found during event
ingestion, inside the same transaction that stores them, so a retried batch never notifies twice.
ClickFunnels appears as **Coming soon**: there is no integration behind it yet, and webhooks or
Zapier can reach it in the meantime.

### D68. Feedback, leads and certificates from buttons

- **Feedback and lead answers:** a button's feedback text and the lead it captures are stored as
  the button's answer, one response per button and session. Repeat clicks update it, so reports
  show the latest answer. A captured lead also identifies the viewer, just as a form does.
- **Certificates:** a "Get a certificate" button can issue one before the video ends
  (`?via=<button id>`). The video's pass rule still applies.
- **Assistant:** the assistant answers viewer questions when the video turns it on _or_ when it
  has an "Open the AI assistant" or "Ask the AI a question" button.

### D69. Switching videos, overlays and devices

- **Switch to another video** opens the other video's player page. It keeps the page's query
  parameters, including the personalized-link token, so the viewer stays identified. It also
  sets `t` and `autoplay=1`. `t` respects the target video's seek rules. **Go back to the
  previous video** uses a short stack in `sessionStorage`, so it works within a tab and needs no
  cookies.
- **Overlays:** side panels and cards let the video keep playing; every other overlay pauses it
  and resumes on close if it was playing. Embedded pages must use `https` and load in a
  sandboxed iframe.
- **Sharing:** uses the browser's share sheet where there is one. Otherwise it offers copy
  link, email and plain share links for LinkedIn, X and Facebook (links only, no third-party
  scripts).
- **Devices:** "Desktop only" and "Mobile only" use `(hover: none) and (pointer: coarse)`
  rather than the user agent or screen width. That treats touch tablets as mobile and small
  desktop windows as desktop.
