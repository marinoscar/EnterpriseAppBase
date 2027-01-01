# Software update

> **Status:** shipped · **Code:** `@marinoscar/platform-api/software-update` (`packages/platform-api/src/software-update/`), bound by `apps/api/src/platform/software-update/`; the host runner `packages/platform-cli/src/engine/deploy/runner/` (`<cli> deploy runner`); pages `@marinoscar/platform-web/software-update` (`packages/platform-web/src/software-update/`); wire shapes and constants `@marinoscar/platform-contract/software-update` (`packages/platform-contract/src/software-update/`); schema `packages/platform-db/schema/software-update.prisma` (migration `0044_add_software_update_runs`) · **API:** `/api/admin/software-update/*` (see `/api/docs`) · **Admin UI:** `/admin/settings/software-update` · **Runbook:** [software-update.md](../runbooks/software-update.md) · **Recipe:** [§4](#4-extending-it-in-a-fork)

An administrator updates the deployed application from the admin UI, or with an admin personal access token. The API never runs the update. It records a run, optionally takes a database backup, and drops a signed request into a spool directory. A systemd `.path` unit on the host starts the app's own CLI (`<cli> deploy runner process`), which verifies the request and calls the same `runUpdate` that `<cli> deploy update` runs, writing progress files the API reads back.

## 1. Purpose

**What it is.** The admin-facing front end of `deploy update` on a VPS deployment: a form that mirrors the terminal UI's toggles, a live step list and log, a history of runs, a check for a newer release, and notifications when a run ends. A fork gets the spool protocol, the runner, the routes, the pages and the tests; the app's own registered deploy steps run too, because the runner is the app's CLI.

**What it is not.**

- Not a way to run commands. The request names a git ref, a version and eight boolean options; nothing else crosses the spool ([§2.4](#24-the-option-allowlist)).
- Not an auto-updater. Every update is started by an administrator, and nothing schedules one.
- Not for a deployment that was not installed by `<cli> deploy`. Without the runner the page and the API say so and start nothing.
- Not a rollback engine. A failed run records the previous revision and the UI offers it as a prefilled form; the operator still decides ([§2.8](#28-rollback-plan)).

**Why a host runner.** `runUpdate` needs `git` with the host's credentials, `docker compose build`, the shared reverse proxy and certbot. And it recreates the `api` container partway through, which would kill an update run inside the API. So the API only asks; a process owned by the host does the work and survives the restart.

## 2. How it works

### 2.1 Overview

```
 admin UI / PAT client
        |  POST /api/admin/software-update/runs
        v
 API (container) ---- insert software_update_runs (queued) + job software_update.prepare
        |
        |  [backupFirst] SOFTWARE_UPDATE_BACKUP.start -> poll status   (backing_up)
        |
        |  write requests/<runId>.json (signed envelope; temp + rename)   (handed_off)
        v
 <deployRoot>/update-spool/            (bind mount: host dir <-> /app/update-spool)
   requests/  --PathExistsGlob--> systemd <project>-update.path
                                       |  starts
                                       v
                          <project>-update.service (oneshot, as the deployment's owner)
                          <cli> deploy runner process --root <deployRoot>
                                       |  lock, verify, rename into runs/<runId>/
                                       v
                          runUpdate(hooks)  --->  runs/<runId>/status.json  (atomic, every hook + every 5 s)
                                                  runs/<runId>/events.jsonl (append-only)
        ^                                         check.json (latest check)
        |  reads
 API reconciler: GET /runs/:id, cron-enqueued job, once at boot
        |  copies status into the row; marks lost / did-not-pick-up; notifies the requester
        v
 admin UI / PAT client polls GET /runs/:id and GET /runs/:id/events?after=
```

The spool is the truth while a run is active; the `software_update_runs` row is its cache. The row survives the API's own restart, which an update causes.

### 2.2 The spool

`<deployRoot>/update-spool/` is created by the CLI wherever it creates `deploy-info` (install, every compose call of update) and by `runner install`. `vps.compose.yml` mounts it read-write into `api` at `/app/update-spool`; the API reads `UPDATE_SPOOL_DIR` for the path. It is the only writable host mount of the API container.

```
update-spool/                 0755
  runner.json                 written by `runner install`: the installed runner (RunnerInfo, with the `user` it runs as)
  runner.lock                 held by `runner process` (O_EXCL, holder's pid inside)
  check.json                  the latest check result (atomic write)
  requests/                   1777 (sticky, world-writable, like /tmp)
    <runId>.json              signed envelope, written by the API (temp file + rename)
    <runId>.cancel            empty marker, written by the API
    <runId>.json.abandoned    a request the API withdrew before the runner took it
  runs/                       0755
    <runId>/request.json      the envelope, moved here by the runner when it takes it
    <runId>/status.json       the run's current state (atomic write)
    <runId>/events.jsonl      one JSON event per line, `seq` from 1
    rejected-<time>-<id8>/    a request refused before it could name a run (status.json only)
```

| File | Writer | Reader | Shape (`@marinoscar/platform-contract/software-update`) |
|---|---|---|---|
| `runner.json` | `runner install` | API (status, readiness), `runner status` | `runnerInfoSchema`: `v`, `cliName`, `cliVersion`, `cliPath`, `nodePath`, `deployRoot`, `unitName`, `installedAt` |
| `requests/<runId>.json` | API | runner | `runnerRequestEnvelopeSchema`: `{ payload, sig }` |
| `requests/<runId>.cancel` | API | runner (polls every 2 s) | empty |
| `check.json` | runner | API (`GET /`, form default) | `checkResultSchema` |
| `runs/<runId>/status.json` | runner | API, `runner status` | `runnerRunStatusSchema` |
| `runs/<runId>/events.jsonl` | runner | API (`GET /runs/:id/events`) | `runnerEventSchema` per line |

- **Atomic writes.** Every file another process reads is written as a temp file in the same directory (its name does not end in `.json`) and renamed, so a reader never sees half a document and the `*.json` glob never matches a temp file.
- **Retention.** After each request the runner keeps the newest 20 `runs/*` folders (`RUNNER_RETAINED_RUNS`) and deletes the rest. The API's rows are not purged.
- **The request.** `payload` is `{ v: 1, kind: 'update' | 'check', runId, issuedAt, requestedBy: { userId, credentialKind }, update?, check? }`. `update` (required for `kind: 'update'`) is `{ ref?, appVersion?, noVersionBump?, options }`. `check` is `{ ref? }` and is sent only when the ref differs from the tracked one, because a runner that does not know the key rejects the request. The schema is strict: an unknown key anywhere is refused. A request file over 64 KiB is refused.
- **The status.** `state` is `running`, `succeeded`, `failed`, `cancelled` or `rejected`. It carries `startedAt`, `heartbeatAt`, `finishedAt`, `cliName`, `cliVersion`, the `steps` (each `pending`, `running`, `ok`, `skipped` or `failed`, with start, finish, duration and detail), `currentStepId`, `progress`, `eventSeq`, `journalPath` and, at the end, `result` (`changed`, `previousSha`, `commitSha`, `durationMs`), `error` (`code`, `message`) and `rollback`.
- **The events.** `type` is `state`, `step_start`, `step_result`, `log` or `progress`, with `stepId`, `title`, `message`, `outcome`, `durationMs` and `state` as the type needs.
- **No secrets in the spool.** The runner redacts every value of the deployment's `.env` that the CLI marks secret (and `UPDATE_RUNNER_SECRET`) from every string before it writes a step title, detail, log line, progress line, journal path or error message, and clips each to 2000 characters (`RUNNER_LOG_LINE_MAX`). The signing secret itself is never written to the spool.

### 2.3 Signing and verification

The API signs `canonicalJson(payload)` (keys sorted recursively, no whitespace; `canonicalJson` is in the zod-free contract so both sides share it) with HMAC-SHA256 under `UPDATE_RUNNER_SECRET` and sends the hex digest as `sig`. The runner re-reads the secret from the deployment's `.env` for every request, so a rotation needs no runner restart ([runbook](../runbooks/software-update.md#6-rotate-the-signing-secret)).

The runner judges each request in this order and stops at the first failure:

| Check | Refused with | Notes |
|---|---|---|
| `UPDATE_RUNNER_SECRET` present in `.env` | `NO_SECRET` | Every request is refused while it is missing |
| Size and strict schema | `INVALID_REQUEST` | Not JSON, over 64 KiB, unknown key, bad ref or version |
| Signature (`timingSafeEqual`) | `INVALID_SIGNATURE` | Tampered payload, wrong secret |
| Age: `issuedAt` within 15 minutes of now, past or future (`RUNNER_REQUEST_MAX_AGE_MS`) | `EXPIRED` | |
| Not a replay: `runs/<runId>` does not exist | `REPLAY` | `mkdir` of the run folder is not recursive, so two requests for one id cannot both start |

A refused request is always deleted from `requests/` (so it cannot retrigger the unit for ever) and recorded as a `status.json` with `state: 'rejected'` and `error.code`. Only a request whose signature verified and whose id is unused may name its folder (`EXPIRED`); anything else goes to `runs/rejected-<time>-<id8>/`, so an unsigned file can never burn a real run's id. The API sees a rejected request as `failed` with the runner's code when the folder is the run's own, and otherwise as `RUNNER_DID_NOT_PICK_UP` once the pickup timeout passes ([§2.6](#26-the-run-state-machine)).

The ref is also checked by `isValidUpdateRef` in the contract (no `..`, no leading `-`, no `@{`, no trailing `.lock`, 1 to 200 characters of `A-Za-z0-9._/-`), and the version must be `MAJOR.MINOR.PATCH` with no suffix. The API validates the same body before it records a run.

### 2.4 The option allowlist

The web and the API may set these eight booleans, all off by default. They are exactly the `UPDATE_FORM_OPTIONS` of the contract and map to `deploy update` flags.

| Option | Flag |
|---|---|
| `force` | `--force` |
| `noCache` | `--no-cache` |
| `skipSeed` | `--skip-seed` |
| `skipProxy` | `--skip-proxy` |
| `maintenance` | `--maintenance` |
| `createDatabase` | `--create-database` |
| `skipRenewal` | `--skip-renewal` |
| `skipOAuthCheck` | `--skip-oauth-check` |

The runner always runs with `nonInteractive: true`. These never cross the spool (`UPDATE_CLI_ONLY_OPTIONS`): `provisionAppRole`, `transferOwnership`, `allowReducedRole`, `rotateAppPassword`, `skipRoleProvisioning`, `allowSuperuser`, `showCredentials`, `adminUser`, `appDbUser`, `staging`. They decide database roles and credentials, so they stay with an operator at a terminal. A test asserts the form never offers one of them and that the form's labels equal the terminal UI's.

`ref` defaults to the deployment's tracked ref. `appVersion` and `noVersionBump` are mutually exclusive; with neither, the CLI's own version step decides.

**The release version** follows the deploy's [release version rules](vps-deploy.md#release-version-rules). The web form runs a check for the chosen ref when you leave the Version step, and judges the typed number against that check's `versionFloor`. `POST /runs` answers 400 `SOFTWARE_UPDATE_VERSION_NOT_NEWER` with `details { floor, suggestedVersion }`, before any row, job or audit event, for a number that is not above the floor it knows: the deployed version and the `versionFloor` of the latest check, counted only when that check succeeded for the ref being deployed. A runner that predates the version floor sends none: the web form says `The version could not be checked in advance.` and the run itself still judges the number.

### 2.5 The runner (`<cli> deploy runner`)

| Command | Needs root | Does |
|---|---|---|
| `install` | yes (the `update-runner` deploy step does it for you, see below) | Writes `/etc/systemd/system/<project>-update.path` and `.service`, `daemon-reload`, `enable --now <project>-update.path`, hands the spool to the runner's user, writes `runner.json`. Idempotent: run it again after the CLI moves or is upgraded; it also migrates a unit an older CLI installed as root |
| `uninstall` | yes | `disable --now`, `stop`, removes both units and `runner.json`; leaves the spool's runs |
| `status [--json]` | no | Prints `runner.json` (including `User`), and, when not installed, the install command that survives sudo, whether the `.path` unit is active and the latest runs (default 10) |
| `process` | no (the unit runs it as the deployment's owner) | Drains `requests/`, oldest first |

All four take `--root`, `--apps-root` and `--name`, with the same deployment resolution as `update`. `<project>` is the deployment's recorded compose project. `deploy uninstall` removes the units of the deployment it removes, before it deletes the spool. Flags and output: [apps/cli/README.md](../../apps/cli/README.md#the-update-runner).

**The units.** The `.path` unit has `PathExistsGlob=<spool>/requests/*.json` and `Unit=<project>-update.service`. The service is `Type=oneshot` and runs as the deployment's owner with the `PATH` that `install` saw, has no start timeout (an update builds images), and its `ExecStart` is the absolute Node binary, the real path of the CLI entry, and `deploy runner process --root <deployRoot>`. Its journal is `journalctl -u <project>-update.service`.

**Who the runner runs as.** The owner of `<deployRoot>/repo`, else of `<deployRoot>`: the unit sets `User=`, `Group=` and `Environment=HOME=` to that account and `install` hands the spool to it (`requests/` stays `1777` for the API container). `runner.json` records `user`. An owner of root stays root. Running as root would make git refuse the operator's checkout ("dubious ownership", `CHECK_FAILED`), lack their git credentials and leave root-owned files in it.

**Installed by the deploy.** `deploy install` and `deploy update` end with the built-in step `update-runner` ("Install the update runner", after `renewal`; also in the contract's `UPDATE_STEPS`). It runs even when the revision is unchanged, so a moved CLI is re-recorded. As root it installs in-process; otherwise with `sudo -n env PATH=... <node> <cli> deploy runner install --root <deployRoot>` when passwordless sudo works; otherwise it ends skipped and prints the exact command. It is also skipped with `--skip-update-runner`, without `UPDATE_RUNNER_SECRET` and without `systemctl`. A failure degrades to a skip and never fails the deploy. `--skip-update-runner`, `--no-host-lock` and `--lock-timeout` are CLI-only (`UPDATE_CLI_ONLY_OPTIONS`): the web form does not offer them. The command shown to the operator is `sudo env "PATH=$PATH" <cli> deploy runner install --root <deployRoot>`: a plain `sudo <cli>` fails because sudo's `secure_path` drops the CLI's folder.

**The host-wide deploy lock.** Several apps on one host each have a runner (unit `<project>-update`, own spool, `runner.lock` and secret), but share CPU, disk and the reverse proxy. `deploy install`, `update` and `uninstall` take `<proxyRoot>/deploy.lock` (`{pid, app, command, startedAt}`, created with `O_EXCL`) before their first step and release it in a `finally`. A waiter reports through `onProgress` about every 30 seconds (so the run's log shows it), takes over a lock whose pid is dead (a pid owned by another user counts as alive), and fails after `--lock-timeout <minutes>` (default 60) naming the holder. `--no-host-lock` takes nothing. The lock is re-entrant for the same pid, so the runner's in-process `runUpdate` does not deadlock on its own lock. When the proxy root is not writable the deploy continues without the lock and says so. The runner's per-app `runner.lock` is separate and unchanged.

**`process` loop.**

1. Take `runner.lock` (create with `O_EXCL`, write the pid). If another live process holds it, exit 0: that process is already draining. A stale lock (its pid is gone, or the pid no longer looks like a runner) is removed and retaken.
2. Take the oldest request, judge it ([§2.3](#23-signing-and-verification)). A valid one is renamed into `runs/<runId>/request.json`.
3. `kind: 'check'`: `git fetch --tags --force --prune origin` in the checkout, the remote head of `check.ref` (else the tracked ref), `git rev-list --count <deployed>..<remote>`, the 20 newest tags, the version in that commit's manifests (`remote.version`), what a new version must be above (`versionFloor`) and the automatic version (`suggestedVersion`). Every git call is an argument vector through the CLI's `runCommand`, never a shell. The result is written to `check.json` and the run's `status.json` (`succeeded`, or `failed`). A failed `check.json` carries `CHECK_FAILED`, or `UNKNOWN_REF` when the remote has no such ref.
4. `kind: 'update'`: build `UpdateOptions` from the payload and the allowlist, wrap `runCommand` in an `AbortSignal` (the same mechanism as the terminal UI's Esc Esc), and call `runUpdate` in-process with hooks that write the spool. A 5-second timer rewrites `status.json` (the heartbeat) and a 2-second poll looks for `requests/<runId>.cancel`.
5. After each request apply retention, then list `requests/` again until nothing new is left; release the lock.

**The spool writer** maps `DeployHooks` to files: `onStepStart` and `onStepResult` append a `step_start` or `step_result` event and update the step; `onLog` appends a `log` event; `onProgress` appends a `progress` event and sets `progress`; `onJournal` sets `journalPath` (the run journal under `<deployRoot>/logs/`, [vps-deploy.md](vps-deploy.md#run-journal)). The step list starts as the full pipeline, so steps that never start stay `pending`; a step the plan did not list (an app's registered step) is inserted when it starts.

### 2.6 The run state machine

```
queued --> backing_up --> handed_off --> running --> succeeded
   |           |              |             |------> failed
   |           |              |             |------> cancelled
   |           |              |             '------> lost
   |           |              '--> failed (RUNNER_DID_NOT_PICK_UP, SPOOL_WRITE_FAILED, runner rejection)
   |           '--> failed (BACKUP_FAILED, BACKUP_UNAVAILABLE)
   '--> failed (BACKUP_UNAVAILABLE, NOT_CONFIGURED, PREPARE_FAILED)
queued | backing_up --> cancelled        handed_off --> cancelled (request not yet taken)
```

`queued`, `backing_up`, `handed_off` and `running` are active; the other four are final. Every transition is a conditional update from the expected status, so two writers (the prepare job, a cancel, the reconciler) cannot both win, and only the winner of a final transition notifies.

| Status | Entered when |
|---|---|
| `queued` | `POST /runs` inserted the row and enqueued `software_update.prepare` in one transaction |
| `backing_up` | The prepare job started the backup (`backupFirst`) |
| `handed_off` | The row moved here first, then the request file was written |
| `running` | The reconciler read a `status.json` with `state: 'running'` |
| `succeeded` | `status.json` says `succeeded`; the row records `changed`, `toSha` and, from the deploy info, `toVersion` |
| `failed` | Any code below; the row's `lastError` is `{ code, message }` |
| `cancelled` | Before hand-off at once; after it when the runner reports `cancelled` |
| `lost` | `running` with a heartbeat older than 10 minutes (`RUNNER_LOST_AFTER_MS`) |

**Error codes** recorded in a run's `lastError.code`:

| Code | When |
|---|---|
| `BACKUP_UNAVAILABLE` | `backupFirst` is on and no backup is bound, the binding says unavailable, or the run has no requester |
| `BACKUP_FAILED` | The backup could not be started, or its run ended `failed` |
| `NOT_CONFIGURED` | At hand-off the spool directory or the secret was missing |
| `SPOOL_WRITE_FAILED` | The request file could not be written |
| `PREPARE_FAILED` | The prepare job threw, or its job row ended `failed` while the run was still `queued` or `backing_up` |
| `RUNNER_DID_NOT_PICK_UP` | `handed_off` for more than 2 minutes (`RUNNER_PICKUP_TIMEOUT_MS`) with no `status.json`; the request is moved to `<runId>.json.abandoned` so it can never start late |
| `RUNNER_LOST` | The `lost` status |
| `CANCELLED` | The `cancelled` status |
| `UPDATE_FAILED` | The runner's `runUpdate` threw; the message is redacted |
| `INVALID_SIGNATURE`, `INVALID_REQUEST`, `EXPIRED`, `REPLAY`, `NO_SECRET` | The runner refused the request ([§2.3](#23-signing-and-verification)); in practice only `EXPIRED` reaches the row as itself |

The two route-level codes `NOT_CONFIGURED` and `RUNNER_NOT_INSTALLED` (409) are the same strings and are answered before a run exists.

**`lost` is an API verdict, not a runner state.** The update may still be running on the host, and a run marked `lost` stays `lost` even if the runner later finishes; the journal says what happened. Because `lost` is final, a new update can start, and the runner's lock still serializes it behind the old one.

**The prepare job** (`software_update.prepare`, server-only, `maxRuntimeMs` 3 hours, `maxAttempts` 1) is a no-op unless the run is still `queued`. With `backupFirst` it calls `SOFTWARE_UPDATE_BACKUP.availability()`, then `start()`, moves the run to `backing_up` and polls `status()` every 5 seconds. A cancel during the backup ends the loop; a backup already started is not cancelled.

**The reconciler** copies steps, current step, progress, `eventSeq`, the journal path, heartbeat and result from `status.json` into the row. It runs on every `GET` of a run or the run list, on `GET /` for the active run, from `software_update.reconcile` (a cron that enqueues the job each minute only while a run is active, via `enqueueHousekeepingJob`), and once at API start-up, because the API restarts partway through an update.

### 2.7 Cancel

`POST /runs/:id/cancel` on a final run is `409 SOFTWARE_UPDATE_RUN_FINISHED`.

- `queued` or `backing_up`: the run becomes `cancelled` (`CANCELLED`) at once; the prepare job sees the status and never writes a request.
- `handed_off` and the runner has not started it: the request is renamed to `.json.abandoned`, and the run becomes `cancelled` at once.
- Otherwise: the API writes `requests/<runId>.cancel`. The runner notices within 2 seconds, aborts the signal (which stops the child commands) and records `cancelled`. The run stays `running` until the reconciler reads that.

### 2.8 Rollback plan

When an update fails or is cancelled and the runner knows the last revision that deployed (`deployedHead`, else `commitSha`, from the deploy state), `status.json` carries `rollback: { ref: <sha>, force: true }` and the run row copies it. Nothing applies it. The UI's Roll back opens the update form with that ref and `force` on; an API client starts a normal run with `{ "ref": "<sha>", "options": { "force": true } }`. A rollback does not reverse migrations: the database is whatever the failed run left, which is why the backup comes first.

### 2.9 Backup first

The slice has no database-backup code. It declares an optional port, `SOFTWARE_UPDATE_BACKUP`:

```ts
{
  availability(): Promise<{ available: boolean; reason?: string }>;
  start(input: { userId: string }): Promise<{ backupRunId: string }>;
  status(id: string): Promise<'running' | 'succeeded' | 'failed'>;
}
```

The db-backup slice exports a ready binding, `DbBackupSoftwareUpdateBackup`, which starts a manual backup through the same writer as `POST /api/admin/db-backup/runs` and is available only while the configured storage provider is the active one. The reference app binds the token in `apps/api/src/platform/software-update/software-update-host.module.ts`. With no binding, `GET /` reports `backup.available: false` with a reason and the form's `backupFirst` default is `false`. `backupFirst` in the request body defaults to `true`, so an API client on a deployment that cannot back up sends `"backupFirst": false` or the run fails with `BACKUP_UNAVAILABLE`.

### 2.10 Reachability and maintenance mode

An update restarts the `api` container, and with the `maintenance` option it also opens a maintenance window. So every read route (`GET /`, `/form`, `/runs`, `/runs/:id`, `/runs/:id/events`) and the cancel route carry `@AllowDuringMaintenance()`; a `pat_` token reaches them during a window. `POST /check` and `POST /runs` do not: they answer the maintenance `503`. While the container restarts, a client gets connection errors or `502`, `503` and `504` from the proxy and keeps polling; the web's progress view shows a "restarting" banner and backs off to 5 seconds. See [API.md](../API.md#driving-a-software-update-from-an-agent).

### 2.11 Notifications and audit

- **Notifications** (browser channel, on by default, to the user who started the run, linking to `/admin/settings/software-update`): `software_update.succeeded` and `software_update.failed`. The second also covers `cancelled` and `lost`. They are sent after the final transition commits, by the transition's winner only. The app registers them with `registerNotifications(SOFTWARE_UPDATE_NOTIFICATIONS)`.
- **Audit** (`audit_events.action`, target type `software_update_run`, with `credentialKind` in `meta`): `software_update:start` (also `ref`, `appVersion`, `noVersionBump`, `backupFirst`), `software_update:cancel` and `software_update:check`.
- **Jobs** are rows in the admin job list: `software_update.prepare` and `software_update.reconcile`.

### 2.12 Data model

`software_update_runs` (a system table, no row-level security): `id`, `status` and `phase` (text, so a new phase needs no migration), `requested_by_id` (`ON DELETE SET NULL` to `users`), `credential_kind` (`session`, `pat` or `oauth`), the request (`ref`, `app_version`, `no_version_bump`, `options`, `backup_first`), `backup_run_id`, `job_id` (unique, `ON DELETE SET NULL` to `jobs`), `from_version`, `from_sha`, `to_version`, `to_sha`, `changed`, the copied progress (`steps`, `current_step_id`, `progress`, `last_event_seq`), `last_error`, `rollback`, `journal_path`, and the timestamps `created_at`, `handed_off_at`, `started_at`, `finished_at`, `heartbeat_at`, `updated_at`. `from_version` and `from_sha` come from the deploy-info document the About page reads.

At most one run is active. The raw-SQL partial unique index `software_update_runs_active_uniq_idx` (a constant expression over the four active statuses) is the guard: `POST /runs` inserts and treats the unique violation as `409 SOFTWARE_UPDATE_ACTIVE`; a read afterwards only names the winner in `details.activeRunId`. There is no pre-check.

## 3. Configuration and permissions

**Environment** (deployment wiring, written by the CLI; the feature is not an app setting because the secret authenticates the API to the host):

| Variable | Where | Meaning |
|---|---|---|
| `UPDATE_RUNNER_SECRET` | `.env`, read by `api` and by the runner | HMAC key, generated by `deploy install` and `deploy update` (64 hex characters). Under 32 characters, or empty, the feature is not configured |
| `UPDATE_SPOOL_DIR` | `api` (`vps.compose.yml` default `/app/update-spool`) | Where the spool is mounted |

The slice is `configured` when the spool directory exists and the secret is long enough; `GET /` reports it. `SoftwareUpdateModule.forRoot` takes `spoolDir`, `runnerSecret`, `cliName` (default `appctl`, named in the install hint), `reconcileTask` and `imports` ([package README](../../packages/platform-api/src/software-update/README.md)). There is no system setting.

**Permissions** (system scope, granted to `admin`; every route also requires the `admin` role). The full matrix is [ARCHITECTURE.md §7.2](../ARCHITECTURE.md#72-permission-matrix).

| Permission | Gates |
|---|---|
| `software_update:read` | Status, form, run list, a run, a run's events |
| `software_update:write` | Check for updates, start an update, cancel a run |

**Routes** under `/api/admin/software-update` (per-route detail in `/api/docs`; agent recipe in [API.md](../API.md#driving-a-software-update-from-an-agent)):

| Method and path | Permission | Answers |
|---|---|---|
| `GET /` | read | Runner (`installed`, `info`, `problem`), deployed revision, last check, active run, `backup`, `configured` |
| `GET /form` | read | Defaults, the eight options, the ordered steps, the confirmation word |
| `POST /check` | write | Optional body `{ ref }`. 202 `{ runId }`; the result appears as `lastCheck` of `GET /`. 409 `NOT_CONFIGURED`, `RUNNER_NOT_INSTALLED` |
| `POST /runs` | write | 202 `{ run, links: { self, events } }`. 400 wrong confirmation, bad ref or version, both `appVersion` and `noVersionBump`, or `SOFTWARE_UPDATE_VERSION_NOT_NEWER`. 409 `SOFTWARE_UPDATE_ACTIVE`, `NOT_CONFIGURED`, `RUNNER_NOT_INSTALLED` |
| `GET /runs` | read | Runs, newest first (`page`, `pageSize` up to 100) |
| `GET /runs/:id` | read | One run, reconciled first. 404 `SOFTWARE_UPDATE_RUN_NOT_FOUND` |
| `GET /runs/:id/events?after=&limit=` | read | `{ events, nextAfter, done }` (`limit` up to 500, default 100) |
| `POST /runs/:id/cancel` | write | The run. 404 as above; 409 `SOFTWARE_UPDATE_RUN_FINISHED` |

**Limits.**

| Limit | Value |
|---|---|
| Active runs | 1 |
| Request validity | 15 minutes either side of `issuedAt` |
| Pickup timeout | 2 minutes |
| Heartbeat | every 5 seconds; `lost` after 10 minutes without one |
| Cancel poll | every 2 seconds |
| Run folders kept in the spool | 20 |
| Request file | 64 KiB |
| Log, progress, detail or error text | 2000 characters |
| Events per page | 500 |

**Settings card.** `Software update` in the admin Operations group, declared as data by `softwareUpdateAdminSections` and spread into `apps/web/src/config/adminSections.tsx`; permission `software_update:read`, no feature gate. Writes are gated inside the page ([settings-ui.md](settings-ui.md)).

**The page** shows the deployed version, commit and ref, Check for updates (commits behind, latest tags, suggested version), a runner chip with the copyable install command, the update wizard (version, options, type `UPDATE`), the progress view (steps, progress bar, live log every 2 seconds, restart banner, Cancel), the result card (from, to, duration, journal path, Roll back) and the history table.

## 4. Extending it in a fork

- **Mount it.** `SoftwareUpdateModule.forRoot({ imports: [JobsModule, <host module binding SOFTWARE_UPDATE_BACKUP>] })`; register `SOFTWARE_UPDATE_NOTIFICATIONS`, the permissions (`SOFTWARE_UPDATE_PERMISSIONS`, then `npm run catalog:permissions --workspace=api`), append the admin card and route ([add-settings-page skill](../../.claude/skills/add-settings-page/SKILL.md)). Reference: `apps/api/src/platform/software-update/`.
- **Add a deploy step.** Register it with the CLI's deploy step registry. The runner runs the app's own CLI, so the step runs in a requested update and appears in the step list when it starts. To list it as `pending` from the beginning, it must be in the plan the runner builds (`planDeploySteps('update')`).
- **Offer another option.** Not supported by configuration: the allowlist is the contract's `UPDATE_FORM_OPTIONS`, shared by the form, the strict request schema and the runner, and a parity test pins it to the terminal UI. A new safe, boolean `deploy update` flag is a change to the contract (`constants.ts`), the CLI's `UPDATE_TOGGLES` and the runner together. A role or credential flag never is.
- **Bind the backup differently.** Provide your own `SOFTWARE_UPDATE_BACKUP` implementation (for example a managed database's snapshot API). Keep `availability()` honest: a `true` it cannot keep fails the run with `BACKUP_FAILED`.
- **Run it from the CLI instead.** Nothing changes: `<cli> deploy update` is the same engine. The page notices a run started that way only through the deploy info, not as a run row.

## 5. Guardrails

- `packages/platform-cli/src/engine/deploy/runner/contract-parity.test.ts`: the contract's step ids and titles equal the CLI's `UPDATE_STEP_IDS` and `buildUpdateSteps()`; the form offers only terminal-UI options (plus `skipRenewal`, `skipOAuthCheck`, `maintenance`) with the same labels; no CLI-only option is offered.
- `request.test.ts`, `process.test.ts`: every verdict (`NO_SECRET`, `INVALID_REQUEST`, `INVALID_SIGNATURE`, `EXPIRED`, `REPLAY`), an unsigned file cannot claim a run id, the lock and its stale-pid handling, retention, cancel and the rollback plan.
- `hooks.test.ts`: status and event files for every hook, redaction and clipping.
- `install.test.ts`: the unit files, idempotent install, the runs-as user and spool ownership, uninstall; `ensure.test.ts`: every branch of the `update-runner` step (root, sudo, no sudo, skips); `host-lock.test.ts`: wait, stale takeover, timeout, re-entrancy, opt-out; `uninstall.test.ts`: `deploy uninstall` removes the runner's units.
- `packages/platform-api/test/software-update/signing.spec.ts`: the API's signature matches a pinned vector the runner produces, and the envelope passes the runner's strict schema.
- `packages/platform-api/test/software-update/{service,prepare.handler,reconciler,events,controller}.spec.ts`: the 409 and 400 answers, the hand-off order and the cancel race, every reconciler mapping including `lost` and the pickup timeout, the events cursor.
- `apps/api/test/software-update/software-update-active-index.db.spec.ts`: the partial unique index on a real database; exactly one of two concurrent active inserts wins.
- `apps/api/test/jobs/job-type-snapshot.spec.ts`: both job types are pinned. The `cron-enqueue-only` and `on-event-no-io` conformance suites cover the reconcile cron.
- `apps/api/test/prisma/permission-catalog.spec.ts`: the two permissions are in the committed catalog.
- `packages/platform-contract/test/software-update.test.ts`: the schemas, `canonicalJson` and `isValidUpdateRef`.
- `packages/platform-web/test/software-update/` and `apps/web/src/__tests__/pages/Admin/SoftwareUpdatePage.wire.test.tsx`: the wizard, the progress view through a restart, the card's permission; `settingsCards.test.ts` pins the card to `software_update:read`.

## 6. Design decisions

- **A host runner, not a call from the API.** The update recreates the API container and needs the host's git credentials, Docker and proxy. Rejected: running `runUpdate` in the API (dies with the container, needs the Docker socket and credentials inside it); giving the stack-agent sidecar the job (it is deliberately limited to the telemetry containers).
- **A spool of files, not a socket or an HTTP call.** Files survive both processes restarting, need no listener on the host, and let the runner and the API be started and stopped independently. The cost is polling, which the reconciler and the UI already do.
- **Installed by the deploy, never failing it.** A fresh server is ready for in-app updates without a separate step. Rejected: installing only as root (the usual operator is a non-root docker-group user); failing the deploy without privilege.
- **A host lock, not a proxy-only lock.** Parallel builds are the bigger risk on a small VPS. Rejected: locking only the proxy steps; `flock(1)` (needs util-linux; `O_EXCL` plus pid works across users).
- **Run as the owner, not root.** Git refuses a checkout another user owns and the operator's credentials are not root's.
- **A signature, not file permissions, is the gate.** The API container's user is not the CLI's, so `requests/` is world-writable and sticky. A forged or edited request does nothing: the HMAC key lives only in `.env`, which the spool never holds. The signature is over canonical JSON so key order cannot matter, and the request carries `issuedAt` and a single-use `runId` so a copied request cannot be replayed.
- **A strict allowlist.** The request is a ref, a version and eight booleans. Rejected: passing argv or a flag list through (a compromised API could then pick `--allow-superuser` or a credential flag).
- **One active run by index, not by check.** A pre-check races; the unique index cannot.
- **The row is a cache.** The runner's files are the truth and survive the API restart; the row exists for history, notifications and a stable API.
- **`lost` is reported, not guessed away.** A stale heartbeat does not prove the update stopped. The run is marked `lost`, the journal path is kept, and the operator decides.
- **Backup first by default, but optional by port.** An update with a migration is the riskiest routine act. The port keeps the slice free of backup code and lets a fork that cannot back up say so.

## 7. Verification

```bash
npm run test:run --workspace=@marinoscar/platform-api -- test/software-update                      # slice unit tests
npm run test:db --workspace=api -- software-update                                                  # the active-run index on real Postgres
npm run test:run --workspace=@marinoscar/platform-cli -- runner                                      # the runner, signing, hooks, install
npm run test:run --workspace=web -- settingsCards SoftwareUpdatePage                                # card and page wiring
npm run openapi:dump                                                                                 # the eight routes appear under Software Update
```

By hand on a VPS deployment: after `deploy install` or `deploy update` (or `sudo env "PATH=$PATH" <cli> deploy runner install`), `<cli> deploy runner status` shows the unit `active` and the `User` it runs as. In `/admin/settings/software-update` press Check for updates and observe the commits-behind line. Start an update with a ref the deployment already runs and `Rebuild even when nothing moved` off: the steps list, the log streams, and the run ends `succeeded` with `changed: false`. `GET /api/admin/software-update/runs/<id>` with an admin PAT returns the same run. The full operator procedure is the [runbook](../runbooks/software-update.md).

## History

- Epic 1228: updating the deployed application from the admin UI and the API.
- Issue 1229: the shared contract and constants.
- Issue 1230: the host runner (`deploy runner`), the spool and the systemd units.
- Issue 1231: the `software_update_runs` table and migration `0044_add_software_update_runs`.
- Issue 1232: the API slice, jobs, reconciler, notifications and the db-backup binding.
- Issue 1233: the admin page, wizard and progress view.
- Issue 1234: this documentation.
