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

### D25. Event ingestion is synchronous and idempotent (for now)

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
