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
