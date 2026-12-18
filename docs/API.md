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
