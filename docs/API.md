# API reference

Base URL: `http://localhost:4000`. All endpoints are under `/v1` and return JSON.
Errors: `{ "error": { "code": "forbidden", "message": "...", "details": ... } }`.

## Authentication

- **Dashboard sessions:** `ct_session` cookie, set by sign-up/login. Send
  `x-csrf-token` (from `/v1/auth/me`) on every non-GET request, and `x-workspace-id` for
  workspace-scoped endpoints.
- **API keys:** `Authorization: Bearer ctk_…`. Bound to one workspace, limited by scopes:
  `videos:read`, `videos:write`, `viewers:read`, `viewers:write`, `reports:read`,
  `exports:write`, `webhooks:write`.

## Health

| Method | Path       | Notes                                  |
| ------ | ---------- | -------------------------------------- |
| GET    | `/healthz` | Liveness                               |
| GET    | `/readyz`  | Checks Postgres and Redis (503 if not) |

## Auth

| Method | Path                                | Body / notes                                |
| ------ | ----------------------------------- | ------------------------------------------- |
| POST   | `/v1/auth/signup`                   | `{ email, password, name, workspaceName? }` |
| POST   | `/v1/auth/login`                    | `{ email, password }` (10/min rate limit)   |
| POST   | `/v1/auth/logout`                   |                                             |
| GET    | `/v1/auth/me`                       | User, CSRF token, workspaces with roles     |
| GET    | `/v1/auth/oauth/providers`          | Enabled providers (`google`, `microsoft`)   |
| GET    | `/v1/auth/oauth/:provider`          | Redirects to the provider (PKCE)            |
| GET    | `/v1/auth/oauth/:provider/callback` | Signs in and redirects to the dashboard     |
| GET    | `/v1/auth/sso/discover?email=…`     | SSO connection for a verified email domain  |
| GET    | `/v1/auth/sso/start/:connectionId`  | Redirects to the identity provider          |

Password and social sign-in answer **403 `sso_required`** (with `details.startUrl`) for
addresses in a domain whose workspace enforces SSO. Workspace owners are exempt. See
[Single sign-on](#single-sign-on).

## Workspace & team

| Method | Path                                 | Permission                             |
| ------ | ------------------------------------ | -------------------------------------- |
| POST   | `/v1/workspaces`                     | signed-in user                         |
| GET    | `/v1/workspace`                      | `workspace:read`                       |
| PATCH  | `/v1/workspace`                      | `workspace:update`                     |
| DELETE | `/v1/workspace`                      | `workspace:delete`                     |
| GET    | `/v1/members`                        | `member:read`                          |
| PATCH  | `/v1/members/:id`                    | `member:update`                        |
| DELETE | `/v1/members/:id`                    | `member:remove`                        |
| GET    | `/v1/invitations`                    | `member:invite`                        |
| POST   | `/v1/invitations`                    | `member:invite`                        |
| DELETE | `/v1/invitations/:id`                | `member:invite`                        |
| GET    | `/v1/invitations/token/:token`       | public                                 |
| POST   | `/v1/invitations/accept`             | public / signed-in                     |
| GET    | `/v1/api-keys`                       | `apikey:manage`                        |
| POST   | `/v1/api-keys`                       | `apikey:manage` — returns the key once |
| DELETE | `/v1/api-keys/:id`                   | `apikey:manage`                        |
| GET    | `/v1/audit-logs?limit&cursor&action` | `audit:read`                           |

List endpoints that paginate return `{ data, nextCursor }`.

## Videos

| Method | Path                       | Permission     | Notes                                                                                              |
| ------ | -------------------------- | -------------- | -------------------------------------------------------------------------------------------------- |
| GET    | `/v1/videos`               | `video:read`   | `search, folderId (or "none"), tagId, status, sort, limit, cursor`                                 |
| GET    | `/v1/videos/:id`           | `video:read`   | Includes `playback` (signed HLS URL or provider id), signed thumbnail/sprite/caption URLs          |
| PATCH  | `/v1/videos/:id`           | `video:write`  | `title, description, folderId, durationSec, tagIds`                                                |
| DELETE | `/v1/videos/:id`           | `video:delete` | Soft delete                                                                                        |
| POST   | `/v1/videos/bulk`          | `video:write`  | `{ action: move\|tag\|untag\|delete, ids, folderId?, tagId? }`                                     |
| POST   | `/v1/videos/import`        | `video:write`  | `{ url, title?, folderId? }` — YouTube, Vimeo, Wistia, MP4/MOV/WebM URL, `.m3u8`, presigned S3 URL |
| POST   | `/v1/videos/:id/reprocess` | `video:write`  | Re-run transcoding                                                                                 |

### Uploading

1. `POST /v1/videos/uploads` `{ filename, size, contentType, title?, folderId? }` →
   `{ videoId, partSize, totalParts, parts: [{ partNumber, url }] }` (first 20 part URLs).
2. `PUT` each slice of the file (`partSize` bytes) to its URL. Keep the `ETag` response header.
   Get more URLs with `POST /v1/videos/:id/upload/parts` `{ partNumbers }`.
3. `POST /v1/videos/:id/upload/complete` `{ parts: [{ partNumber, etag }] }` → status `processing`.
4. To resume, `GET /v1/videos/:id/upload` returns `uploadedParts`; upload only the missing ones.
   `POST /v1/videos/:id/upload/abort` cancels.

Allowed types: MP4/M4V, MOV, WebM, MKV, AVI. Max size `MAX_UPLOAD_BYTES` (default 5 GB).

## Editor

The editor saves the whole interactive document at once, with optimistic concurrency.

| Method | Path                                         | Permission      | Notes                                                                                    |
| ------ | -------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------- |
| GET    | `/v1/videos/:id/editor`                      | `video:read`    | `{ version, interactions, scenes, edges, settings, theme, branchIssues }`                |
| PUT    | `/v1/videos/:id/editor`                      | `video:write`   | Body = document + the `version` you loaded. `409` with `currentVersion` if stale         |
| POST   | `/v1/videos/:id/publish`                     | `video:publish` | Requires status `ready` and no branching errors. Returns the video + `shareUrl`          |
| POST   | `/v1/videos/:id/unpublish`                   | `video:publish` |                                                                                          |
| PUT    | `/v1/videos/:id/password`                    | `video:write`   | `{ password: string \| null }` — stored hashed                                           |
| POST   | `/v1/videos/:id/duplicate`                   | `video:write`   | `{ asTemplate? }` — copies interactions/scenes/settings; media is shared, not re-encoded |
| GET    | `/v1/templates`                              | `video:read`    | Built-in templates plus the workspace's own                                              |
| POST   | `/v1/videos/:id/apply-template`              | `video:write`   | `{ templateId }` — appends the template's elements                                       |
| POST   | `/v1/videos/:id/personalized-links`          | `video:write`   | `{ csv }` with `email` or `external_id` column → CSV with a `link` column (`?vt=` token) |
| GET    | `/v1/videos/:id/interactions`                | `video:read`    | Convenience CRUD for single interactions                                                 |
| POST   | `/v1/videos/:id/interactions`                | `video:write`   |                                                                                          |
| PATCH  | `/v1/videos/:id/interactions/:interactionId` | `video:write`   |                                                                                          |
| DELETE | `/v1/videos/:id/interactions/:interactionId` | `video:write`   |                                                                                          |

Interaction, scene, edge, settings and theme shapes are the zod schemas in
`packages/shared/src/{interactions,schemas/editor,settings,rules}.ts`. Every interaction is
`{ id, type, title, sceneId, startTime, endTime, pauseVideo, x, y, width, height, style, config,
conditions, zIndex }` with geometry in percent of the video frame and a type-specific `config`.
Conditions use the JSON rules format (`{ all|any|not, fact, op, value }`) evaluated by a safe
interpreter — never `eval`. Custom CSS is sanitized and scoped to the player on save.

## Folders & tags

| Method | Path              | Permission    |
| ------ | ----------------- | ------------- |
| GET    | `/v1/folders`     | `video:read`  |
| POST   | `/v1/folders`     | `video:write` |
| PATCH  | `/v1/folders/:id` | `video:write` |
| DELETE | `/v1/folders/:id` | `video:write` |
| GET    | `/v1/tags`        | `video:read`  |
| POST   | `/v1/tags`        | `video:write` |
| DELETE | `/v1/tags/:id`    | `video:write` |

## Media

`GET /media/{videoId}/{exp}/{sig}/{path}` — signed, expiring media delivery (HLS playlists,
segments, thumbnails, sprites, captions). Supports `Range`. URLs come from the video endpoints.

## Public playback (no login)

These endpoints serve viewers. They take no cookies and no CSRF token. Each viewer session is
proven by an HMAC `sessionToken` that `POST /v1/public/sessions` returns. Answer keys never
leave the server: the manifest strips correct options, accepted answers and feedback, and grading
happens in `…/responses`.

| Method | Path                                                          | Notes                                                                                                                                                                                    |
| ------ | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/public/videos/:publicId`                                 | Player manifest. `?vt=` personalized-link token, `?at=` / `x-access-token` unlock token.                                                                                                 |
| GET    | `/v1/public/videos/:publicId/embed-policy`                    | `{ frameAncestors }`, used by the web proxy to build the CSP.                                                                                                                            |
| POST   | `/v1/public/videos/:publicId/unlock`                          | `{ password }` → `{ accessToken }` (12 h). Limited to 10/min.                                                                                                                            |
| POST   | `/v1/public/sessions`                                         | `{ publicId, accessToken?, viewerToken?, params, locale?, referrer?, embedded? }` → 201.                                                                                                 |
| POST   | `/v1/events`                                                  | ≤100 typed events, JSON or `text/plain` (sendBeacon). → 202 `{ queued }`. Idempotent.                                                                                                    |
| POST   | `/v1/public/sessions/:id/responses`                           | `{ sessionToken, interactionId, answer, timecode }` → grading result.                                                                                                                    |
| POST   | `/v1/public/sessions/:id/identify`                            | `{ sessionToken, email, name? }`, merged into the workspace's viewer by email.                                                                                                           |
| POST   | `/v1/public/sessions/:id/recordings`                          | Raw audio, video or PNG body (≤60 MB, magic bytes checked) → `{ fileKey }`.                                                                                                              |
| GET    | `/v1/public/sessions/:id/certificate?token=`                  | PDF certificate when enabled, the session is complete and the pass rule is met. `&via=<button id>` for a "Get a certificate" button: completion is not required, the pass rule still is. |
| POST   | `/v1/public/sessions/:id/interactions/:interactionId/request` | A button's "Send an API request": `{ sessionToken, variables }` → `{ values }`. 20/min per session.                                                                                      |

Error codes include:

- `password_required` (401), `wrong_password` (401) and `expired` (410);
- `identity_required` (403) and `attempts_exhausted` (403);
- 409 when a question has no attempts left;
- `payments_not_configured` (501) for payment gates, until Phase 8.

Authors can play an unpublished draft with the answer keys in place through
`GET /v1/videos/:id/preview-manifest` (`video:read`).

## Genie (AI)

All routes need a workspace session. Generation routes need `video:write` and the `genie_ai` plan
feature (Pro and above), and count against the monthly quota (`aiRequestsPerMonth`). They are also
limited to 20 requests per minute. When no `ANTHROPIC_API_KEY` is set, the API uses the offline
provider (`provider: "offline"`): it quotes and rearranges the transcript, and it cannot
translate.

| Method | Path                                   | Body → result                                                                                   |
| ------ | -------------------------------------- | ----------------------------------------------------------------------------------------------- |
| GET    | `/v1/ai/status`                        | Provider, model, embedding model, languages, `quota { enabled, used, limit }`                   |
| GET    | `/v1/videos/:id/transcript`            | `{ track, cues, indexedChunks }`                                                                |
| PUT    | `/v1/videos/:id/transcript`            | `{ text, lang, label? }`: plain text, WebVTT or SRT. Saved as a caption track and indexed.      |
| POST   | `/v1/videos/:id/ai/reindex`            | → `{ indexedChunks }`                                                                           |
| POST   | `/v1/videos/:id/ai/ask`                | `{ question }` → `{ found, answer, citations: [{ start, end, text }] }`                         |
| POST   | `/v1/videos/:id/ai/questions`          | `{ count ≤ 10, kinds }` → `{ questions: [{ kind, prompt, options, explanation, time }] }`       |
| POST   | `/v1/videos/:id/ai/chapters`           | `{ max }` → `{ chapters: [{ time, title }] }`                                                   |
| POST   | `/v1/videos/:id/ai/summary`            | → `{ summary, keyPoints }`                                                                      |
| POST   | `/v1/ai/rewrite`                       | `{ text, tone: clearer\|concise\|friendly\|formal\|encouraging, videoId? }` → `{ text }`        |
| GET    | `/v1/videos/:id/translations`          | `{ translations: [{ id, lang, status, outdated, dubStatus, … }] }`                              |
| POST   | `/v1/videos/:id/translations`          | `{ lang }` → 202, queued (503 `ai_not_configured` in offline mode)                              |
| DELETE | `/v1/videos/:id/translations/:tid`     | 204                                                                                             |
| POST   | `/v1/videos/:id/translations/:tid/dub` | 501 `tts_not_configured`: the dubbing adapter is a stub                                         |
| POST   | `/v1/public/sessions/:id/ask`          | Viewer: `{ sessionToken, question }` → `{ found, answer, citations: [{ start, end }] }`, 10/min |

Errors:

- `plan_required` (402);
- `ai_quota_exceeded` (429);
- `no_transcript` (409);
- `ai_declined` (422, the model declined);
- `ai_rate_limited` / `ai_unavailable` (503 / 502);
- `genie_disabled` (403, for viewers).

`GET /v1/public/videos/:publicId?lang=es` applies a ready translation. The manifest reports
`lang`, `translations` and `genie { enabled, greeting }`.

## Reports

All routes need a workspace session. Reads need `report:read` (every role). CSV and scheduled
exports need `report:export` (editor and above). Date ranges are `from` / `to` (ISO date or
date-time). The default is the last 30 days and the maximum is 366 days.

| Method | Path                       | Result                                                                                              |
| ------ | -------------------------- | --------------------------------------------------------------------------------------------------- |
| GET    | `/v1/reports/overview`     | `{ range, totals, series: [{ date, views, completions }], topVideos }`                              |
| GET    | `/v1/reports/videos/:id`   | `{ video, totals, series, dropoff: [{ pct, viewers, share }], interactions, paths }`                |
| GET    | `/v1/reports/sessions`     | `?videoId&viewerId&q&completed&from&to&cursor&limit` → `{ sessions, nextCursor }`                   |
| GET    | `/v1/reports/sessions/:id` | `{ session, viewerAttributes, path, responses, events, eventsTruncated }`                           |
| GET    | `/v1/reports/viewers`      | `?q&cursor&limit` → `{ viewers, nextCursor }` (identified, not anonymised)                          |
| GET    | `/v1/reports/viewers/:id`  | `{ viewer, stats, sessions }`                                                                       |
| GET    | `/v1/reports/csv`          | `?kind=responses\|sessions\|viewers&videoId&from&to` → `text/csv` attachment (BOM, formula-guarded) |

`totals` is `{ views, uniqueViewers, completions, completionRate, avgWatchSeconds, avgScore,
passRate }`. Rates are percentages with one decimal, or `null` when there is no data.

## Privacy (data-subject requests)

All routes need `viewer:privacy` (admin and above) and are audited.

| Method | Path                        | Result                                                                                |
| ------ | --------------------------- | ------------------------------------------------------------------------------------- |
| GET    | `/v1/viewers/:id/export`    | JSON attachment: the viewer, sessions, answers and events                             |
| POST   | `/v1/viewers/:id/anonymize` | Removes identity and personal answers; keeps aggregates → `{ anonymized, sessions }`  |
| DELETE | `/v1/viewers/:id`           | Deletes the viewer, sessions, answers, events and recordings → `{ erased, sessions }` |

Retention is set with `PATCH /v1/workspace { retentionDays: number | null }`.

## Scheduled exports

Creating, updating and running schedules needs the `scheduled_exports` plan feature (Core and
above); otherwise the API returns 402 `plan_required`.

| Method | Path                               | Notes                                                                                        |
| ------ | ---------------------------------- | -------------------------------------------------------------------------------------------- |
| GET    | `/v1/exports/schedules`            | `{ schedules }`                                                                              |
| POST   | `/v1/exports/schedules`            | `{ name, kind, videoId?, frequency: daily\|weekly, hourUtc, weekday?, emails, webhookUrl? }` |
| PUT    | `/v1/exports/schedules/:id`        | Same body; recomputes `nextRunAt`                                                            |
| DELETE | `/v1/exports/schedules/:id`        | 204                                                                                          |
| POST   | `/v1/exports/schedules/:id/run`    | 202: queued now                                                                              |
| GET    | `/v1/exports/runs`                 | Last 50 runs: `{ runs: [{ id, kind, status, rows, error, createdAt }] }`                     |
| GET    | `/v1/exports/runs/:id/download`    | CSV (signed in)                                                                              |
| GET    | `/v1/exports/download/:id?exp&sig` | CSV via the emailed link; no session; expires after 7 days; 403 if invalid                   |

A schedule needs at least one email or a webhook URL. Webhook URLs must be public `http(s)`
hosts. A webhook receives:

```http
POST <webhookUrl>
content-type: application/json
x-clickthrough-timestamp: 1766080800
x-clickthrough-signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>">

{ "event": "export.ready", "exportId", "runId", "kind", "rows", "from", "to", "url" }
```

## Public API (API keys)

The machine-readable contract is **`GET /v1/openapi.json`** (OpenAPI 3.1, no auth). Every
operation lists its required scope in `x-required-scope`; a test checks that each documented
operation exists and is reachable with exactly that scope.

| Scope            | Grants                                                        |
| ---------------- | ------------------------------------------------------------- |
| `videos:read`    | List and read videos and interactions; LMS export             |
| `videos:write`   | Create, update and publish videos and interactions            |
| `viewers:read`   | Read viewers and their sessions                               |
| `viewers:write`  | Export, anonymise and erase viewers                           |
| `reports:read`   | Dashboards, video and session reports                         |
| `exports:write`  | CSV exports and scheduled exports                             |
| `webhooks:write` | Webhook endpoints, delivery log, replay, Zapier subscriptions |

`GET /v1/api-key` returns the calling key's name, scopes and workspace (use it to test a key).

### Rate limits

API keys get `API_KEY_RATE_LIMIT` requests per minute **per key** (default 300); other callers
are limited per IP. Every response carries `x-ratelimit-limit`, `x-ratelimit-remaining` and
`x-ratelimit-reset`. Over the limit: `429 rate_limited` with `retry-after` (seconds).

### Idempotency

Send `Idempotency-Key: <1–255 visible ASCII characters>` on any `POST`, `PUT`, `PATCH` or
`DELETE` to make retries safe:

- The first request runs; its response (status < 500, except 401/403/409/429) is stored for
  24 hours.
- A retry with the same key and the same method, path and body gets the stored response with
  `idempotent-replayed: true`, without running again.
- The same key with a different request: `422 idempotency_key_reused`.
- A retry while the first is still running: `409 idempotency_in_progress` (retry later).
- Keys are scoped to the API key (or to the user and workspace for dashboard sessions).

## Webhooks

Endpoints need `webhook:manage` (admin+) or an API key with `webhooks:write`.

| Method | Path                                | Notes                                                                      |
| ------ | ----------------------------------- | -------------------------------------------------------------------------- |
| GET    | `/v1/webhook-events`                | Event catalogue with a sample payload for each                             |
| GET    | `/v1/webhooks`                      | `{ webhooks }` with `last7Days` delivery counts by status                  |
| POST   | `/v1/webhooks`                      | `{ url, description?, events[], active? }`; 201 with `secret` (shown once) |
| GET    | `/v1/webhooks/:id`                  |                                                                            |
| PATCH  | `/v1/webhooks/:id`                  | Any create field; turning on clears the failure streak                     |
| DELETE | `/v1/webhooks/:id`                  | 204                                                                        |
| POST   | `/v1/webhooks/:id/rotate-secret`    | `{ secret }`; the old secret stops working at once                         |
| POST   | `/v1/webhooks/:id/test`             | 202 `{ deliveryId }`: sends a `webhook.test` event                         |
| GET    | `/v1/webhooks/:id/deliveries`       | `?status=pending\|success\|failed\|dead&event&limit&cursor`                |
| GET    | `/v1/webhook-deliveries/:id`        | Payload, response code/body (first 2 KB), error, timings                   |
| POST   | `/v1/webhook-deliveries/:id/replay` | 202 `{ deliveryId }`: new delivery, same event id                          |

**Events:** `video.published`, `video.unpublished`, `session.started`, `session.completed`,
`response.submitted`, `viewer.identified`, `button.clicked`, `export.ready`. Anonymised viewers
appear as `viewer: null`.

`button.clicked` is sent only for buttons whose **Send to webhooks** setting is on (and for
buttons that still use the older "send to webhooks" click action). Its data is
`{ click: { interactionId, type, label, action, timecode, clickedAt }, session, video, viewer }`;
`label` is the button's internal label, or its text when it has none.

**Request:**

```http
POST <url>
content-type: application/json
x-clickthrough-event: session.completed
x-clickthrough-delivery: <delivery id>
x-clickthrough-event-id: evt_…
x-clickthrough-timestamp: 1766080800
x-clickthrough-signature: t=1766080800,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>

{ "id": "evt_…", "type": "session.completed", "createdAt": "…", "data": { "session", "video", "viewer" } }
```

**Verifying (Node):**

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(secret, header, rawBody, toleranceSec = 300) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return (
    parts.v1?.length === expected.length &&
    timingSafeEqual(Buffer.from(parts.v1), Buffer.from(expected))
  );
}
```

Answer with any 2xx within 10 seconds. Redirects are not followed. Retries and replays reuse
the event `id`, so deduplicate on it.

**Retries:** failed attempts retry after 1 min, 5 min, 30 min, 2 h, 6 h, 12 h and 24 h (8
attempts in all), then the delivery is `dead`. A `410 Gone` or a URL that now resolves to a
private address stops retrying at once. After 15 dead deliveries in a row, or on `410`, the
endpoint is turned off with a `disabledReason`; turn it back on with `PATCH { active: true }`.

## Zapier

The Zapier app (`packages/zapier-app`) uses REST hooks with an API key that has
`webhooks:write`:

| Method | Path                        | Notes                                                                 |
| ------ | --------------------------- | --------------------------------------------------------------------- |
| POST   | `/v1/zapier/hooks`          | `{ hookUrl, event }` → 201 `{ id }` (a webhook with `source: zapier`) |
| DELETE | `/v1/zapier/hooks/:id`      | 204                                                                   |
| GET    | `/v1/zapier/samples/:event` | Up to 3 recent real events, flattened; a sample if there are none     |

Zapier receives the same signed deliveries. A `410` from Zapier (the Zap was deleted) removes
the hook.

## Integrations

Session users with `integration:manage` (admin+); not available to API keys.

| Method | Path                              | Notes                                                                   |
| ------ | --------------------------------- | ----------------------------------------------------------------------- |
| GET    | `/v1/integrations`                | Every provider with `status: available\|coming_soon` and its connection |
| PUT    | `/v1/integrations/:provider`      | `{ credentials?, config? }`: connect, or update settings                |
| PATCH  | `/v1/integrations/:provider`      | `{ active?, config? }`                                                  |
| DELETE | `/v1/integrations/:provider`      | 204                                                                     |
| GET    | `/v1/integrations/:provider/logs` | Last 50 sync results                                                    |

Providers that are not built yet answer `501 not_implemented`.

**HubSpot:** `credentials: { accessToken }` (a private-app token with
`crm.objects.contacts.write` and `crm.schemas.contacts.write`). On connect the token is checked
and ClickThrough creates its contact properties (`clickthrough_last_video`,
`clickthrough_last_activity`, `clickthrough_last_progress`, `clickthrough_last_score`,
`clickthrough_report_url`). `config`:

```json
{
  "events": ["viewer.identified", "response.submitted", "session.completed"],
  "createNotes": true,
  "fieldMap": { "company": "company", "role": "jobtitle" }
}
```

Contacts are upserted by email; `fieldMap` copies viewer attributes to HubSpot properties.
Only form responses are synced. A completed session also adds a note to the contact.
Viewers without an email are skipped.

## LMS export

`GET /v1/videos/:id/lms-export?format=scorm12|scorm2004|xapi|cmi5&completion=watched|passed&masteryScore=0–100`
(`video:read`; API scope `videos:read`). The video must be published (409 otherwise). With
`completion=passed`, `masteryScore` defaults to the video's passing score; if there is none,
the request is a 400.

The zip contains the manifest (`imsmanifest.xml`, `tincan.xml` or `cmi5.xml`), an
`index.html` that embeds `/embed/:publicId`, and `clickthrough-lms.js`. That script listens to
the player's `ready`, `answer` and `complete` messages and reports to the LMS:

| Format     | Reports                                                                                                                                                         |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SCORM 1.2  | `lesson_status` incomplete → completed, or passed/failed against the mastery score; score; session time                                                         |
| SCORM 2004 | `completion_status`, `success_status`, `score.scaled`, `session_time`; LMS `scaled_passing_score` wins                                                          |
| xAPI       | `initialized`, `answered` (per question), `completed`, `passed`/`failed`, `terminated`                                                                          |
| cmi5       | Fetch-URL token, `LMS.LaunchData`; `initialized`, `completed`, `passed`/`failed` (moveOn), `terminated`; no completion in Browse/Review; returns to `returnURL` |

If the video has an embed allowlist, add the LMS domain to it.

## Plans and billing

Plan limits and features are defined in `packages/shared/src/plans.ts`. A missing feature
answers **402 `plan_required`** (`details: { feature, plan }`, where `plan` is the cheapest plan
that has it). A full limit answers **402 `limit_reached`** (`details: { limit, max, used }`).

| Method | Path                         | Permission       | Notes                                                                                                                         |
| ------ | ---------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/billing`                | `workspace:read` | Effective plan, subscription (trial days left, status), usage this month, plan catalogue, provider (`stripe`/`manual`/`none`) |
| POST   | `/v1/billing/checkout`       | `billing:manage` | `{ planId: starter\|core\|pro }` → `{ url }` (Stripe Checkout) or `{ url, applied: true }` (manual adapter)                   |
| POST   | `/v1/billing/portal`         | `billing:manage` | `{ url }` of the Stripe Customer Portal                                                                                       |
| POST   | `/v1/billing/stripe/webhook` | Stripe signature | `checkout.session.completed`, `customer.subscription.*`, `invoice.payment_failed`                                             |

Only owners hold `billing:manage`. Enterprise is not self-serve.

## Verified domains

Proves the workspace owns an email domain. Single sign-on and SCIM only accept addresses in
verified domains. All routes need `workspace:update`. Adding a domain needs the Enterprise plan.

| Method | Path                     | Notes                                                                                   |
| ------ | ------------------------ | --------------------------------------------------------------------------------------- |
| GET    | `/v1/domains`            | `{ domains: [{ id, domain, verified, record: { type, name, value } }] }`                |
| POST   | `/v1/domains`            | `{ domain }`. Add a TXT record `_clickthrough.<domain>` = `clickthrough-verify=<token>` |
| POST   | `/v1/domains/:id/verify` | Checks DNS; 400 if the record is missing, 409 if another workspace verified it          |
| DELETE | `/v1/domains/:id`        |                                                                                         |

## Single sign-on

OIDC (authorization code + PKCE) or SAML 2.0 (HTTP-Redirect request, HTTP-POST response,
signed assertions). Configuration needs `workspace:update` and the Enterprise plan.

| Method | Path                                       | Notes                                                                                                                          |
| ------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/v1/sso`                                  | `{ connection, serviceProvider }`. The client secret is never returned (`hasClientSecret`)                                     |
| PUT    | `/v1/sso`                                  | `{ type, enabled, enforce, defaultRole, oidc?: { issuer, clientId, clientSecret? }, saml?: { entryPoint, idpIssuer?, cert } }` |
| DELETE | `/v1/sso`                                  |                                                                                                                                |
| GET    | `/v1/auth/sso/oidc/callback`               | OIDC redirect URI                                                                                                              |
| GET    | `/v1/auth/sso/saml/:connectionId/metadata` | SP metadata (entity ID, ACS URL)                                                                                               |
| POST   | `/v1/auth/sso/saml/:connectionId/acs`      | Assertion consumer service                                                                                                     |

Rules for `PUT /v1/sso`:

- `enabled` needs at least one verified domain.
- The OIDC issuer is checked through discovery when you save.
- `enforce` can be turned on only by someone who has signed in with this connection.

A successful sign-in creates the person and their membership if needed (`defaultRole`, never
owner), then redirects to `/app?workspace=<id>`. A failure redirects to
`/login?error=sso_failed|sso_domain|sso_inactive|sso_config`.

## SCIM 2.0

Base URL `/scim/v2` (outside `/v1`). Authenticate with `Authorization: Bearer ctscim_…`. Errors
use the SCIM error schema. The workspace must be on Enterprise. Provisioned emails must be in a
verified domain.

| Method | Path                                                           | Notes                                                                                   |
| ------ | -------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| GET    | `/scim/v2/ServiceProviderConfig`, `/ResourceTypes`, `/Schemas` | Discovery                                                                               |
| GET    | `/scim/v2/Users?filter=userName eq "…"&startIndex&count`       | Filters: `userName eq`, `externalId eq`, `emails eq`                                    |
| POST   | `/scim/v2/Users`                                               | `{ userName, name?, displayName?, externalId?, active? }`; 409 `uniqueness` if a member |
| GET    | `/scim/v2/Users/:id`                                           | `id` is the membership id                                                               |
| PUT    | `/scim/v2/Users/:id`                                           | Replace; `userName` is immutable                                                        |
| PATCH  | `/scim/v2/Users/:id`                                           | PatchOp: `active`, `displayName`, `name.*`, `externalId` (with or without `path`)       |
| DELETE | `/scim/v2/Users/:id`                                           | Deactivates the membership (history is kept)                                            |

Workspace owners cannot be deactivated through SCIM.

Manage tokens with `workspace:update`:

| Method | Path                  | Notes                                      |
| ------ | --------------------- | ------------------------------------------ |
| GET    | `/v1/scim/tokens`     | `{ baseUrl, tokens }`                      |
| POST   | `/v1/scim/tokens`     | `{ name }` → includes `token` (shown once) |
| DELETE | `/v1/scim/tokens/:id` | Revokes                                    |

## Security settings

All routes need `workspace:update`.

| Method | Path                                      | Notes                                                                                                                          |
| ------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/v1/security/ip-allowlist`               | `{ entries, yourIp }`                                                                                                          |
| PUT    | `/v1/security/ip-allowlist`               | `{ entries: ["203.0.113.0/24", "2001:db8::/32"] }`. Must include `yourIp`; empty clears (any plan); non-empty needs Enterprise |
| GET    | `/v1/security/custom-domain`              | `{ customDomain: { domain, verified, records: [CNAME, TXT] } \| null }`                                                        |
| PUT    | `/v1/security/custom-domain`              | `{ domain }`: a subdomain such as `videos.example.com` (Enterprise)                                                            |
| POST   | `/v1/security/custom-domain/verify`       | Checks the TXT record                                                                                                          |
| DELETE | `/v1/security/custom-domain`              |                                                                                                                                |
| GET    | `/v1/public/custom-domains/check?domain=` | 200 for a live custom domain, else 404. Used as Caddy's on-demand TLS `ask` endpoint                                           |

With an IP allowlist, requests from other addresses get **403** on every workspace route,
including API keys. Public playback is not restricted.
