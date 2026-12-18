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

| Method | Path                                         | Notes                                                                                    |
| ------ | -------------------------------------------- | ---------------------------------------------------------------------------------------- |
| GET    | `/v1/public/videos/:publicId`                | Player manifest. `?vt=` personalized-link token, `?at=` / `x-access-token` unlock token. |
| GET    | `/v1/public/videos/:publicId/embed-policy`   | `{ frameAncestors }`, used by the web proxy to build the CSP.                            |
| POST   | `/v1/public/videos/:publicId/unlock`         | `{ password }` → `{ accessToken }` (12 h). Limited to 10/min.                            |
| POST   | `/v1/public/sessions`                        | `{ publicId, accessToken?, viewerToken?, params, locale?, referrer?, embedded? }` → 201. |
| POST   | `/v1/events`                                 | ≤100 typed events, JSON or `text/plain` (sendBeacon). → 202 `{ queued }`. Idempotent.    |
| POST   | `/v1/public/sessions/:id/responses`          | `{ sessionToken, interactionId, answer, timecode }` → grading result.                    |
| POST   | `/v1/public/sessions/:id/identify`           | `{ sessionToken, email, name? }`, merged into the workspace's viewer by email.           |
| POST   | `/v1/public/sessions/:id/recordings`         | Raw audio, video or PNG body (≤60 MB, magic bytes checked) → `{ fileKey }`.              |
| GET    | `/v1/public/sessions/:id/certificate?token=` | PDF certificate when enabled, the session is complete and the pass rule is met.          |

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
