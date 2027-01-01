# API Conventions

This page describes the rules every route in the API follows. It does not list
endpoints. The per-endpoint reference (paths, parameters, request and response
schemas, required permissions) is the generated OpenAPI document described
below, which is built from the running code and cannot drift from it.

## Base URL

Nginx serves the web app at `/` and the API at `/api` on one origin
(`http://localhost:3535/api` in development). Every route has the global
prefix `api`. Because the browser only talks to one origin, the API enables no
CORS policy; call it from another origin server-side, with a token.

## OpenAPI Documentation

- **Interactive reference**: `/api/docs` (Scalar, not Swagger UI).
- **OpenAPI 3.1 document**: `GET /api/openapi.json`. If it fails to build at
  startup, both routes answer `503` and the rest of the API keeps working.
- **Offline dump**: `npm run openapi:dump` (repo root) writes `openapi.json`
  without a database or credentials. `npm run openapi:lint` runs Spectral on it
  with `.spectral.yaml`.
- **CI**: the `api` job in `.github/workflows/ci.yml` runs
  `openapi:typecheck`, `openapi:dump` and `openapi:lint`.

### How the document is built

The builder is the host slice's (`@marinoscar/platform-api/host`, #867:
`createOpenApiDocument`, `registerPlatformDocs`); the reference app keeps only
its binding in `apps/api/src/openapi/` (`document.ts`: the product name,
repository and version; `tags.ts`: every tag and sidebar group, an undeclared
tag fails a test), so a test, the dump script and the running server all
produce the same document. It is built from the controllers' decorators, then
post-processed: the generated permission line from `@Auth()`, the PAT scheme
on every authenticated operation, 2xx schemas wrapped in `{ data, meta }`, the
shared error response, the tag groups and OpenAPI 3.1 nullables. To document a new route, add
`@ApiOperation` / `@ApiResponse` and `@Auth()`; the permission line is
generated for you.

#### One-click session auth

The `/api/docs` page runs a small script before Scalar mounts. It calls
`POST /api/auth/refresh` with your refresh cookie and pre-authorizes the
`JWT-auth` scheme with the returned access token. Reload the page to get a
fresh token after it expires.

## Authentication

Authentication is declared per route. `@Auth()` applies the JWT, role and
permission guards; `@Public()` marks a route that needs no credential (sign-in,
health, the device-code and device-token polls, avatar images).

| Credential | How it is sent | Accepted on | Issued by |
|------------|----------------|-------------|-----------|
| Session access token (JWT, 15 min default) | `Authorization: Bearer <jwt>` | Every authenticated route | OAuth callback, `POST /api/auth/refresh`, `POST /api/auth/switch-org` |
| Refresh token (opaque, 14 days default) | `refresh_token` cookie, `HttpOnly`, `SameSite=Lax`, `Path=/api/auth` | `POST /api/auth/refresh`, `POST /api/auth/switch-org`, `POST /api/auth/logout` | OAuth callback, rotated on every refresh and switch-org |
| Personal access token (`pat_…`) | `Authorization: Bearer pat_…` | Every authenticated route | `POST /api/pat`, or the device flow |
| Node credential (`nod_…`) | `Authorization: Bearer nod_…` | Only `/api/nodes` and `/api/nodes/*`; `403` elsewhere | `POST /api/node-credentials` |
| OAuth access token (`oat_…`) | `Authorization: Bearer oat_…` | Only the route prefixes of the protected resource its grant names; `403` elsewhere | `POST /api/oauth/token`, after the user's consent ([OAuth server](#oauth-server)) |
| Link-share token (`lnk_…`) | `X-Link-Token: lnk_…` (the SPA reads it from the share URL's fragment, `/s#lnk_…`); never a path segment or a query parameter | `GET /api/public/links/current` and app routes behind `LinkGrantGuard`, for one record | `POST /api/grants/links` |

- The access token is read from the `Authorization` header only, never from a
  cookie. `POST /api/auth/refresh` returns a new one and rotates the cookie.
- A `pat_` token carries its owner's full permission set
  ([Personal Access Tokens](personal-access-tokens.md)). A `nod_` credential
  cannot reach `/api/node-credentials`, so a leaked one cannot mint another.
- A link-share token authenticates a deliberately public route for ONE
  record, with no principal: it is not a bearer token and is refused
  everywhere else. Every invalid link is the same `404`; see Rate Limiting for
  the per-address miss limit.
- Browserless clients such as `appctl` use the
  [device authorization grant](DEVICE-AUTH.md). Every sign-in path is gated by
  the email allowlist.

### Active organization and `switch-org`

Every user credential acts in exactly **one organization**, and no request
input chooses it: the API never reads an org id from a header or a query
parameter. The org comes from the credential (#724):

- a session access token carries it as the signed `org` claim (single mode:
  the default organization; multi mode: the membership used most recently
  at sign-in);
- a personal access token and a device session are bound to one org when
  they are created or approved, for life.

`GET /api/auth/me` reports it as `activeOrg` (`{ id, name, slug }`) with the
roles and permissions computed for it, plus `memberships` (every org the user
is an active member of, with the org role). A browser changes org with

```http
POST /api/auth/switch-org
Authorization: Bearer <session access token>
Cookie: refresh_token=…
Content-Type: application/json

{ "orgId": "0b6f1c2e-7a53-4a8e-9d0c-2f6a1e9b7c11" }
```

which answers like `POST /api/auth/refresh` (`{ accessToken, expiresIn }` and a
rotated `refresh_token` cookie), with the new access token bound to `orgId`.
`404` means `orgId` is not an organization the caller is an active member of
(in single mode, anything but the default org); `403` means the caller used a
PAT or a device credential, which cannot switch; `401` means the refresh
cookie is missing or spent. The client discards its old access token and uses
the new one: there is no way to act in two organizations with one token. A
credential whose membership is removed or suspended is refused with `401`.

### Organization routes act on the active organization

`/api/org/members` and `/api/org/invites` (#726) administer **the caller's
active organization**, the one the credential is bound to. No route takes an
org id in the path, the query or the body (a body with an `orgId` key is a
`400`, the DTOs are strict), so an administrator of org A cannot name org B:
a member or an invitation of another organization is a `404`, exactly like
one that does not exist. Administer another organization by switching to it
(`POST /api/auth/switch-org`) as a member of it. They need ORG permissions
(`org_members:*`, `org_invites:*`, held through the `org_admin` membership
role), and work in both tenancy modes; the web UI shows them only in
multi-org mode.

`/api/admin/organizations` is the deployment operator's list of
organizations (SYSTEM permissions `organizations:read` / `organizations:write`).
Creating one is refused in single-org mode with `409` and
`details.reason: "TENANCY_SINGLE_ORG"`; a taken slug is `409`
(`SLUG_TAKEN`). The slug is immutable after creation, and which organization
is the default cannot be changed.

Member writes that would leave the organization without an active
`org_admin` answer `409` with `details.reason: "LAST_ORG_ADMIN"`; changing
your own role, suspending or removing yourself is `403`. Re-inviting an
address that is already a member is `409` (`ALREADY_MEMBER`, or
`INVITE_ACCEPTED` when its invitation was accepted).

### Sign-in redirects

The two Google routes, and the same two routes of every other registered `redirect` provider (`GET /api/auth/<providerId>` and `/callback`), answer with redirects, not the JSON envelope. An unknown, `custom` or not configured provider id is a 404 on the first route.

| Route | Redirects to |
|---|---|
| `GET /api/auth/google` | Google's consent screen. `?select_account=1` forwards `prompt=select_account` so Google shows its account chooser; any other value is ignored |
| `GET /api/auth/google/callback` | On success `<APP_URL>/auth/callback?token=<jwt>&expiresIn=<seconds>`. On any failure `<APP_URL>/auth/callback?error=<code>` |

`<code>` is one of a closed set (`not_allowlisted`, `account_disabled`,
`access_denied`, `authentication_failed`, `server_misconfigured`), never an
exception message. Failures raised before the callback handler runs, such as
cancelled consent or a replayed code, redirect the same way instead of returning
a JSON error. The meaning of each code, the reason free text is excluded and the
steps to add a code are in
[SECURITY-ARCHITECTURE.md](SECURITY-ARCHITECTURE.md#sign-in-failure-contract).

### How required permissions appear in the OpenAPI document

`@Auth({ roles, permissions })` stamps an `x-rbac` extension on the operation,
and the builder appends a line such as
``**Requires:** authentication, plus permission `jobs:read`.`` to its
description. A caller needs **any** listed role and **all** listed
permissions. Every authenticated operation lists both the `JWT-auth` and
`PAT-auth` security schemes. The permission matrix (which role holds which
permission) lives in [ARCHITECTURE.md](ARCHITECTURE.md).

## Response Envelope

A global interceptor wraps every successful JSON body:

```json
{ "data": { "id": "…", "email": "…" }, "meta": { "timestamp": "2026-09-26T12:00:00.000Z" } }
```

A body that already has a top-level `data` key passes through unchanged. SSE
streams and `204 No Content` responses are not enveloped.

## Errors

Every error goes through one global exception filter
(`HttpExceptionFilter` from `@marinoscar/platform-api/core`,
`packages/platform-api/src/core/errors/http-exception.filter.ts`, registered as
the app's `APP_FILTER`), which builds this body:

```json
{ "statusCode": 409, "code": "CONFLICT", "message": "Settings version mismatch. Expected 3, found 4",
  "details": {}, "timestamp": "2026-09-26T12:00:00.000Z", "path": "/api/system-settings" }
```

- `code` is an open string. By default it is derived from the status:
  `BAD_REQUEST` (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND`
  (404), `CONFLICT` (409), `PRECONDITION_FAILED` (412), `PAYLOAD_TOO_LARGE`
  (413), `UNPROCESSABLE_ENTITY` (422), `TOO_MANY_REQUESTS` (429),
  `INTERNAL_ERROR` (500), and `ERROR` for anything else (for example 503). An
  endpoint may answer a **domain code** its application registered with
  `registerErrorCode` (`NOTE_TITLE_TAKEN`, 409): the filter passes a thrown
  payload's `code` through only when it is registered for the exception's own
  status, so an unregistered, misspelt or mismatched `code` is ignored and the
  status-derived one is sent. The OpenAPI `ErrorDto.code` is a string whose
  `examples` list every code registered when the document was generated; a
  client must tolerate a code it does not know and should branch on `code`
  rather than `message`. The base's own `If-Match` routes answer a version
  mismatch with `409 CONFLICT` (see [Optimistic Concurrency](#optimistic-concurrency-if-match)); `412` is mapped for
  routes that choose the HTTP precondition status. Adding a code:
  [EXTENDING.md](EXTENDING.md#add-an-error-code-and-an-error-mapper).
- A foreign error (a Prisma or SDK error that is not an `HttpException`) is a
  `500` unless an `ErrorMapper` passed to `PlatformHostCoreModule.forRoot({
  errorMappers })` maps it (a Prisma `P2002` to a `409` with a registered code,
  say). A mapped response carries the mapper's own `message` and `details`,
  never the original error's text.
- `details` is optional and endpoint-specific. It is the only place a custom
  field survives. Branch on `details.reason` where an endpoint documents one
  (for example `AI_DISABLED`, `AI_KEY_REQUIRED`, `MAINTENANCE_MODE`), never on
  `message`.
- A body or query that fails the global Zod validation pipe answers `400
  BAD_REQUEST` with `details.issues`, one `{ "path": "items.0.name",
  "message": "…" }` per failing field (`path` is the dotted Zod path, `""` for
  the object itself, such as an unknown key on a strict schema). Only the path
  and the message are published, never the submitted value. An exception that
  already carries `details` keeps its own.
- Outside production, an unexpected non-HTTP error puts its stack in `details`.
- A `429` whose `details.retryAfterMs` is set also carries a `Retry-After`
  header, in whole seconds rounded up.
- A route opts out of the envelope when an external standard dictates its body:
  `POST /api/auth/device/token` returns the RFC 8628 body `{ "error": "…",
  "error_description": "…" }` verbatim, and the OAuth protocol endpoints below
  use `@RawResponse()`.

## OAuth server

An app that mounts the OAuth server (`IdentityModule.forRoot({ oauthServer })`,
off until an administrator enables it) offers third-party clients a token that
is scoped, audience-bound and revocable. Its protocol endpoints follow the RFCs,
not this document's conventions:

- **No `{ data }` envelope.** The handlers are marked `@RawResponse()`
  (`@marinoscar/platform-api/core`); the generated OpenAPI operation carries
  `x-raw-response: true` and its success schema is the RFC body itself (the token
  response `{ access_token, token_type, expires_in, refresh_token?, scope }`, the
  metadata documents, the registration response).
- **No platform error body.** Errors are `{ "error": "invalid_grant",
  "error_description": "…" }` with the RFC 6749, 7591 and 8707 codes (the closed
  list is `OAUTH_ERROR_CODES` of `@marinoscar/platform-contract/identity`).
  `invalid_grant` always means "reconnect". A rate limit is `429` with
  `Retry-After` and `{ "error": "temporarily_unavailable" }`.
- **Form bodies.** `/token` and `/revoke` accept only
  `application/x-www-form-urlencoded`, at most 16 KiB; JSON is `400
  invalid_request`. `/register` accepts only `application/json`.
- **Public on purpose.** Every protocol route is `@Public()` and authenticates
  the caller itself; while the server is off they answer `404` (`/authorize`
  redirects to an error page, because a person is looking at it).
- **Ordinary platform routes.** The consent API (`/api/oauth/requests/:id` and
  `.../decision`, session credential only), the grants API (`/api/oauth/grants`)
  and the admin API (`/api/admin/oauth/clients`, `oauth_clients:*`) use the
  envelope and the standard error body.

A route under a protected resource's prefix answers a missing or invalid
credential with `401` and a `WWW-Authenticate` challenge, and a scope the token
lacks with `403 insufficient_scope`:

```http
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer resource_metadata="https://app.example.test/.well-known/oauth-protected-resource/api/mcp"

HTTP/1.1 403 Forbidden
WWW-Authenticate: Bearer error="insufficient_scope", scope="runs:read runs:write", resource_metadata="https://app.example.test/.well-known/oauth-protected-resource/api/mcp"
```

`error="invalid_token"` appears only when a token was presented; the `scope`
lists the granted and the required scopes, because clients do not reliably carry
earlier scopes into a step-up. Routes outside any protected resource keep their
existing `401`. The `oauth` credential cannot create a personal access token,
start a device flow, switch organization or manage sessions and grants.
Discovery documents live at `/.well-known/oauth-authorization-server` and
`/.well-known/oauth-protected-resource[/<path>]`. Design and every endpoint:
[specs/oauth-server.md](specs/oauth-server.md).

## Pagination

Lists are offset-paginated with `page` (default 1) and `pageSize` (default 20,
max 100). Two body shapes exist. Most lists (users, allowlist, jobs, database backup
runs, broadcasts, notifications, the AI model catalog) use the **flat** shape:

```json
{ "data": { "items": [], "total": 42, "page": 1, "pageSize": 20, "totalPages": 3 } }
```

`GET /api/storage/objects` uses the **nested** shape, with counts in an inner
`meta` and the total named `totalItems`:

```json
{ "data": { "items": [], "meta": { "page": 1, "pageSize": 20, "totalItems": 42, "totalPages": 3 } } }
```

`GET /api/auth/device/sessions` is older and differs: it takes `page` and
`limit` (default 10) and returns `{ sessions, total, page, limit }`. Each
operation's schema in `/api/docs` says which shape it returns.

## Optimistic Concurrency (`If-Match`)

Settings-style resources return an integer `version`. Send it back in
`If-Match` to make a write conditional:

```http
PATCH /api/system-settings
If-Match: 4
```

If the stored version differs, the write is refused with `409 CONFLICT` and
nothing is changed. Reload, re-apply, and retry. Omit the header to overwrite
unconditionally. An unparseable value is treated as absent.

Routes that read it: `PATCH /api/system-settings`, `PATCH /api/user-settings`,
`PATCH /api/org-settings`,
and `PUT` on `/api/email-settings`, `/api/admin/storage-config`,
`/api/admin/push-config` and `/api/admin/ai/config`. The admin configuration
routes share the version of the single system-settings row, so a concurrent
save of an unrelated setting can also cause a `409`. `/api/org-settings` has a
version of its own per organization (`0` while the organization has no row,
so `If-Match: 0` creates it), independent of the system row.

## Server-Sent Events

Three routes stream `text/event-stream`:

| Route | Frames | Keep-alive |
|-------|--------|-----------|
| `POST /api/ai/responses/stream` | `event: <type>` with JSON `data:`; starts with `response.created`, ends with exactly one `response.completed` or `error` | `: ping` every 15 s |
| `GET /api/notifications/stream` | `event: notification` with JSON `data:` | `: heartbeat` about every 25 s |
| `POST /api/admin/telemetry/assistant/stream` | `event: step\|answer\|error\|done` with JSON `data:`; always ends with `done` | `: ping` every 15 s |

- **AI stream**: send `Accept: text/event-stream` and the same body as
  `POST /api/ai/responses` (there is no `stream` flag). A refusal **before** the
  first frame is an ordinary JSON error with `details.reason`. A failure
  **after** it is an `error` frame (`{ "type": "error", "code": "AI_…",
  "message": "…" }`), then the stream closes. Close the connection to cancel;
  the provider call is aborted.
- **Notification stream**: no replay. After a reconnect, refetch
  `GET /api/notifications`.
- **Telemetry assistant stream**: requires `telemetry:query` and `ai:use`.
  A refusal before the first frame is an ordinary JSON error with
  `details.reason` (`AI_DISABLED`, or a `TELEMETRY_*` reason — see
  [telemetry.md](specs/telemetry.md#5-explorer)). Closing the connection
  cancels the AI call and any in-flight query.
- **All three**: the native `EventSource` cannot send `Authorization`, and
  tokens in the query string are not accepted, so use a fetch-based SSE
  client. Nginx serves each stream from a dedicated unbuffered location.

## Rate Limiting

There is no global HTTP rate limiter in the API or in Nginx. Add one (for
example `@nestjs/throttler`, or `limit_req` in Nginx) if you need it. These
targeted limits exist:

- **AI**: administrators set per-user, org-key and per-model limits in the `ai`
  settings namespace. A request over a limit gets `429` with
  `details.reason: "AI_RATE_LIMITED"`, `details.limit`, `details.retryAfterMs`
  and a `Retry-After` header. See [AI Platform](specs/ai-platform.md).
- **OAuth server** (when mounted): `/api/oauth/authorize` 30 per minute per
  address, `/token` and `/revoke` 60 per minute per client id, `/register` 10 per
  hour per address; `429` with `Retry-After`. The counts live in each API
  process; behind a proxy the address is the proxy's unless `trustProxy` is set
  ([runbook](runbooks/oauth-server.md)). An app replaces the limiter with the
  `OAUTH_RATE_LIMITER` token.
- **Device token polling**: polling faster than the issued `interval` returns
  the RFC 8628 `slow_down` error.
- **Member lookup by email** (`POST /api/groups/:id/members` and
  `POST /api/grants` with an `email` grantee, one shared budget): ten failed
  lookups per account in ten minutes, then `429` with
  `details.reason: "LOOKUP_THROTTLED"`, `details.retryAfterMs` and a
  `Retry-After` header. It blunts probing which addresses have accounts. The
  counts live in each API process, so with several replicas the limit is
  approximate (up to the limit per replica), as it is for the AI limits.
- **Public link resolution** (`GET /api/public/links/current` and every app
  route behind `LinkGrantGuard`, one shared budget): 30 failed resolutions
  (unknown, malformed, revoked, expired or otherwise invalid link tokens) per
  client address in ten minutes, then `429` with
  `details.reason: "LINK_RESOLUTION_THROTTLED"`, `details.retryAfterMs` and a
  `Retry-After` header, even for a valid token. The address is `request.ip`,
  which honours the proxy settings. Approximate across replicas, like the
  limits above. `SharingModule.forRoot({ links: { maxMissesPerIp } })` sets it.

## Maintenance Mode

While a maintenance window is open, routes answer `503` with
`Retry-After: 30` and the standard error body, where `details` is
`{ "reason": "MAINTENANCE_MODE", "retryAfterSeconds": 30, "allowAdmins": … }`.

Routes marked `@AllowDuringMaintenance()` stay reachable: `/api/auth/*`,
`GET /api/auth/device/activate`, `POST /api/auth/device/authorize`,
`/api/admin/maintenance` (so an admin can close the window), `/api/health/*`,
`/api/admin/about`, the reads and the cancel of `/api/admin/software-update`
(see [Driving a software update](#driving-a-software-update-from-an-agent))
and the development-only `/api/auth/test/*`.

When the window allows admins, a request with an Admin session JWT passes. A
`pat_` or `nod_` token never does. `/api/docs` and `/api/openapi.json` are
outside the Nest router and stay readable. See
[Maintenance Mode](specs/maintenance-mode.md).

## Driving a software update from an agent

An administrator's personal access token (`pat_...`, [Authentication](#authentication)) can check for a newer release, start an update and follow it, with the same routes as the admin page. The API only records the run and hands a signed request to the host runner; the update itself runs on the server and recreates the API container partway through. Design: [software-update](specs/software-update.md); setup (the runner must be installed once): [runbook](runbooks/software-update.md).

**Requirements.** The token's owner has the `admin` role. `software_update:read` covers every `GET`; `software_update:write` covers `POST`. A non-admin gets `403`.

All routes are under `/api/admin/software-update`. Every answer is enveloped (`{ "data": ... }`).

| Method and path | Answers |
|---|---|
| `GET /` | Status: `runner.installed`, `deployed`, `lastCheck`, `activeRun`, `backup.available`, `configured` |
| `GET /form` | Defaults, the eight allowed `options` and the ordered `steps` |
| `POST /check` | Optional body `{ ref }`; `202 { runId }`; read the result as `lastCheck` of `GET /` |
| `POST /runs` | `202 { run, links: { self, events } }` |
| `GET /runs?page=&pageSize=` | Runs, newest first |
| `GET /runs/:id` | One run, reconciled with the host first |
| `GET /runs/:id/events?after=&limit=` | `{ events, nextAfter, done }`; pass `nextAfter` back as `after` (`limit` 1 to 500, default 100) |
| `POST /runs/:id/cancel` | `200` with the run |

**Start body** (`POST /runs`, strict: an unknown key is `400`):

```json
{ "confirmation": "UPDATE", "ref": "v1.4.0", "appVersion": "1.4.0", "noVersionBump": false,
  "options": { "force": false, "noCache": false, "skipSeed": false, "skipProxy": false,
               "maintenance": false, "createDatabase": false, "skipRenewal": false, "skipOAuthCheck": false },
  "backupFirst": true }
```

`confirmation` must be exactly `UPDATE`. `ref` is a branch, tag or commit (empty: the tracked ref). `appVersion` is `MAJOR.MINOR.PATCH` with no suffix and above the [release version floor](specs/vps-deploy.md#release-version-rules). `appVersion` and `noVersionBump` are mutually exclusive. Every option is optional and off by default. `backupFirst` defaults to `true`: on a deployment that cannot take a backup (`GET /` shows `backup.available: false`) send `false`, or the run fails with `BACKUP_UNAVAILABLE`.

**Codes.** Errors use the [standard body](#errors); branch on `code`.

| Status | `code` | Meaning |
|---|---|---|
| `202` | | Accepted (`POST /check`, `POST /runs`) |
| `400` | `BAD_REQUEST` | Wrong confirmation, unsafe ref, bad version, both `appVersion` and `noVersionBump`, unknown key (`details.issues`) |
| `400` | `SOFTWARE_UPDATE_VERSION_NOT_NEWER` | `appVersion` is not above the version floor (`details.floor`, `details.suggestedVersion`). The floor is the deployed version and what the latest check of that ref found, so `POST /check` first for the full answer |
| `404` | `SOFTWARE_UPDATE_RUN_NOT_FOUND` | No such run (`GET /runs/:id`, `/events`, `/cancel`) |
| `409` | `SOFTWARE_UPDATE_ACTIVE` | An update is already queued or running (`details.activeRunId`) |
| `409` | `NOT_CONFIGURED` | The API has no spool mount or runner secret |
| `409` | `RUNNER_NOT_INSTALLED` | The host runner is not installed |
| `409` | `SOFTWARE_UPDATE_RUN_FINISHED` | Cancel on a finished run |
| `503` | `ERROR` | `details.reason` `MAINTENANCE_MODE` on `POST /check` or `POST /runs` while a window is open |

**A run** has `status` `queued`, `backing_up`, `handed_off`, `running` (active) or `succeeded`, `failed`, `cancelled`, `lost` (final). A final run that did not succeed carries `lastError: { code, message }`, `journalPath` and, when the previous revision is known, `rollback: { ref, force: true }`: start a new run with that `ref` and `options.force` to go back. The error codes are listed in the [spec](specs/software-update.md#26-the-run-state-machine).

**Copy-paste loop.** It starts an update, then every 5 seconds reads the run and prints new log lines. It tolerates connection errors, `502`, `503` and `504` for up to 5 minutes (the API container restarts during an update). It exits `0` on `succeeded`, `1` on `failed`, `cancelled` or `lost` (printing the error, the rollback ref and the journal path), `2` when the start is refused and `3` when the server stays unreachable. Requires `curl` and `jq`.

```bash
#!/usr/bin/env bash
# Usage: BASE=https://app.example.test TOKEN=pat_xxx ./update.sh [ref]
# Env:   BACKUP_FIRST=true|false (default true), GIVE_UP_AFTER=300 (seconds)
set -uo pipefail
: "${BASE:?set BASE}" "${TOKEN:?set TOKEN}"
API="$BASE/api/admin/software-update"
GIVE_UP_AFTER="${GIVE_UP_AFTER:-300}"

# req METHOD PATH [JSON]  ->  CODE (000 = no answer) and BODY
req() {
  local args=(-sS --max-time 20 -w $'\n%{http_code}' -X "$1"
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json')
  [ -n "${3:-}" ] && args+=(-d "$3")
  local out
  out=$(curl "${args[@]}" "$API$2" 2>/dev/null) || { CODE=000; BODY=''; return; }
  CODE=${out##*$'\n'}
  BODY=${out%$'\n'*}
}

# Start the run.
body=$(jq -n --arg ref "${1:-}" --argjson backup "${BACKUP_FIRST:-true}" \
  '{confirmation: "UPDATE", backupFirst: $backup} + (if $ref != "" then {ref: $ref} else {} end)')
req POST /runs "$body"
if [ "$CODE" != 202 ]; then
  echo "update refused (HTTP $CODE): $BODY" >&2
  exit 2
fi
run=$(jq -r '.data.run.id' <<<"$BODY")
echo "started run $run"

after=0
down_since=''
while true; do
  sleep 5

  req GET "/runs/$run"
  case $CODE in
    200) down_since='' ;;
    000|502|503|504) # the api container is being recreated: keep trying
      : "${down_since:=$SECONDS}"
      if (( SECONDS - down_since > GIVE_UP_AFTER )); then
        echo "server unreachable for ${GIVE_UP_AFTER}s, giving up (run $run)" >&2
        exit 3
      fi
      echo "(server restarting: HTTP $CODE)" >&2
      continue ;;
    *) echo "unexpected HTTP $CODE: $BODY" >&2; exit 3 ;;
  esac
  run_json=$BODY

  # Print the log lines we have not seen. The status is read first, so a
  # final status is never ahead of the events printed after it.
  while true; do
    req GET "/runs/$run/events?after=$after&limit=500"
    [ "$CODE" = 200 ] || break
    jq -r '.data.events[] |
      "\(.ts) \(.type) \(.stepId // "-") \(.outcome // "") \(.message // .title // .state // "")"' <<<"$BODY"
    after=$(jq -r '.data.nextAfter' <<<"$BODY")
    [ "$(jq '.data.events | length' <<<"$BODY")" -lt 500 ] && break
  done

  case $(jq -r '.data.status' <<<"$run_json") in
    succeeded)
      jq -r '.data | "succeeded: \(.fromVersion // "?") -> \(.toVersion // "?") (changed: \(.changed))"' <<<"$run_json"
      exit 0 ;;
    failed|cancelled|lost)
      jq -r '.data | "\(.status): \(.lastError.code // "-"): \(.lastError.message // "")"' <<<"$run_json" >&2
      jq -r '.data.rollback // empty | "roll back with ref \(.ref) and options.force=true"' <<<"$run_json" >&2
      jq -r '.data.journalPath // empty | "journal: \(.)"' <<<"$run_json" >&2
      exit 1 ;;
  esac
done
```

**During maintenance mode.** The `GET` routes and `POST /runs/:id/cancel` stay reachable for a `pat_` token while a maintenance window is open, so a client can follow an update that opened one. `POST /check` and `POST /runs` do not: they answer the maintenance `503` ([Maintenance Mode](#maintenance-mode)).

## Security Headers

Nginx (`infra/nginx/nginx.conf`) adds these to every response:

```text
X-Frame-Options: SAMEORIGIN
X-Content-Type-Options: nosniff
X-XSS-Protection: 1; mode=block
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(), microphone=(self), geolocation=(), payment=()
Strict-Transport-Security: max-age=31536000; includeSubDomains
Content-Security-Policy: <per path, from infra/nginx/csp.conf>
```

HSTS is ignored over plain HTTP. Development uses `csp.dev.conf`. Nginx also
forwards `X-Request-ID` to the API for log correlation.

## Versioning

The API is not URL-versioned (there is no `/api/v1`). `info.version` in the
OpenAPI document is the application version, so the document describes the
build you are talking to. For a breaking change that external clients depend
on, add a new route rather than changing an existing contract in place.

## Route Groups

Every group below is under `/api`. Exact routes are in `/api/docs`.

| Prefix | What it is | Permission family | Design doc |
|--------|------------|-------------------|------------|
| `auth` | Google OAuth sign-in, refresh, logout, current user | public / authenticated | [SECURITY-ARCHITECTURE](SECURITY-ARCHITECTURE.md) |
| `auth/device` | RFC 8628 device authorization | public / authenticated | [DEVICE-AUTH](DEVICE-AUTH.md) |
| `auth/test` | Test login (not registered in production) | public | [TESTING](TESTING.md) |
| `users` | User management and role assignment | `users:*`, `rbac:manage` | [SECURITY-ARCHITECTURE](SECURITY-ARCHITECTURE.md) |
| `users/:userId/avatar` | Public stream of an uploaded avatar | public | [storage-providers](specs/storage-providers.md) |
| `allowlist` | Email allowlist | `allowlist:*` | [SECURITY-ARCHITECTURE](SECURITY-ARCHITECTURE.md) |
| `org/members`, `org/invites` | The active organization's members and invitations (never another org's) | `org_members:*`, `org_invites:*` (org) | [platform-packages](specs/platform-packages.md#tenancy-and-access-model) |
| `admin/organizations` | The deployment's organizations: list, create with a first-admin invitation, rename | `organizations:*` (system) | [platform-packages](specs/platform-packages.md#tenancy-and-access-model) |
| `groups` | Groups of the active organization, their members and invitations; `groups/invites/mine` and its accept and decline for the invitee. A group the caller may not see is `404`, never `403` | `groups:read`, `groups:write`, `groups:admin` (org) | [sharing README](../packages/platform-api/src/sharing/README.md) |
| `grants` | Share one record of a registered resource type with a user or a group of the active organization (one role per grantee, optional expiry, soft revoke); `grants/shared-with-me`. A record the caller may not share is `404` (for a type that hides existence) | `sharing:read`, `sharing:write`, `sharing:admin` (org) | [sharing README](../packages/platform-api/src/sharing/README.md) |
| `grants/links` | Share one record by link: mint a link (`<APP_URL>/s#lnk_…`, the token returned once), list a record's links with their URLs; changed and revoked through `grants/:id` | `sharing:read`, `sharing:write` (org) | [sharing README](../packages/platform-api/src/sharing/README.md) |
| `public/links` | **Deliberately public.** `current` resolves the link token in the `X-Link-Token` header (never a path or query parameter); every invalid link is the same `404`; per-address miss limit (see Rate Limiting); `Cache-Control: no-store`, `Referrer-Policy: no-referrer` | public (link token) | [sharing README](../packages/platform-api/src/sharing/README.md) |
| `user-settings` | Current user's settings | `user_settings:*` | [settings-ui](specs/settings-ui.md) |
| `user-settings/profile-image` | Upload, preview, remove profile picture | `user_settings:*` | [storage-providers](specs/storage-providers.md) |
| `system-settings` | Global settings (JSONB namespaces) | `system_settings:*` | [settings-ui](specs/settings-ui.md) |
| `org-settings` | The active organization's overrides of the org-overridable system namespaces, with each namespace's effective value; `PATCH` takes `If-Match`, `null` clears a namespace or a field, an unknown or non-overridable namespace is `400`; each namespace's own permissions filter `GET` and refuse `PATCH` (`403`) | `org_settings:read`, `org_settings:write` (org) | [settings README](../packages/platform-api/src/settings/README.md) |
| `email-settings` | Outbound email transport configuration | `system_settings:*` | [browser-notifications](specs/browser-notifications.md) |
| `oauth` | The OAuth server: metadata, authorize, token, register, revoke (protocol, `@RawResponse()`), `oauth/requests/:id` (consent), `oauth/grants` (the caller's connected apps); only while mounted | public (protocol); authenticated, session only (consent); authenticated (grants) | [oauth-server](specs/oauth-server.md) |
| `admin/oauth/clients` | OAuth clients: list, pre-register, edit, disable, rotate secret, delete; only while mounted | `oauth_clients:*` | [oauth-server](specs/oauth-server.md) |
| `pat` | Personal access tokens | authenticated (own) | [personal-access-tokens](personal-access-tokens.md) |
| `storage/objects` | File uploads (simple and resumable) and downloads | authenticated (owner) | [storage-providers](specs/storage-providers.md) |
| `admin/storage-config` | Object-storage provider, bucket, credential | `storage_config:*` | [storage-providers](specs/storage-providers.md) |
| `notifications` | In-app notifications, event registry, push subscriptions, SSE stream | authenticated (own) | [browser-notifications](specs/browser-notifications.md) |
| `admin/push-config` | Web Push (VAPID) keys | `push:*` | [browser-notifications](specs/browser-notifications.md) |
| `admin/broadcasts` | Admin broadcasts to every user | `broadcasts:*` | [notification-broadcasts](specs/notification-broadcasts.md) |
| `admin/jobs` | Background job queue: list, stats, insights, retry | `jobs:*` | [job-queue](specs/job-queue.md) |
| `nodes` | Worker-node control and data plane | `nodes:*` or `nod_` credential | [worker-nodes](specs/worker-nodes.md) |
| `node-credentials` | Mint and revoke `nod_` credentials | `nodes:*` | [worker-nodes](specs/worker-nodes.md) |
| `admin/nodes` | The whole worker fleet, every owner | `nodes:*` | [worker-nodes](specs/worker-nodes.md) |
| `admin/maintenance` | Open or close the maintenance window | `system_settings:*` | [maintenance-mode](specs/maintenance-mode.md) |
| `admin/db-backup` | Database backup, restore and rollback | `db_backup:read/write/restore` | [database-backup](specs/database-backup.md) |
| `admin/about` | Deployed version and deploy history | `system_settings:read` | [vps-deploy](specs/vps-deploy.md) |
| `admin/software-update` | Check for a newer release, update the deployed application through the host runner, follow and cancel a run | `software_update:read/write` | [software-update](specs/software-update.md) |
| `admin/doctor` | Read-only configuration and health checks for every capability; `support-bundle` downloads them with the versions and a telemetry summary as one redacted JSON file | `system_settings:read` | [doctor](specs/doctor.md) |
| `ai` | AI config, BYOK keys, models, responses, streaming, embeddings | `ai:use` (`GET /api/ai/config`: any user) | [ai-platform](specs/ai-platform.md) |
| `ai/images`, `ai/audio`, `ai/realtime` | Queued image/audio work, realtime sessions | `ai:use` | [ai-platform](specs/ai-platform.md) |
| `ai/runs`, `ai/usage` | Background run status, caller's own usage | `ai:use` | [ai-platform](specs/ai-platform.md) |
| `admin/ai` | AI kill switch, key policy, providers, model catalog, usage | `ai_config:*` | [ai-platform](specs/ai-platform.md) |
| `telemetry` | Public telemetry feature flag | authenticated (any user) | [telemetry](specs/telemetry.md) |
| `admin/telemetry` | Telemetry policy, status, SQL explorer, export, AI assistant stream | `telemetry:read/write/query` (assistant also needs `ai:use`) | [telemetry](specs/telemetry.md) |
| `health` | Liveness and readiness probes | public | [ARCHITECTURE](ARCHITECTURE.md) |

Every `/api/ai/*` route except `GET /api/ai/config` returns `403` with
`details.reason: "AI_DISABLED"` while AI is switched off. `/api/admin/ai/*` is
never blocked by that switch.
