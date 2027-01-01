# @marinoscar/platform-api/software-update

The software-update slice (story #1232, epic #1228): an administrator checks for a newer release and starts an update from the admin UI. The API never touches the host. It takes a database backup, then hands a signed request to the CLI update runner through a spool directory, and follows the runner's status and event files. It depends on `core`, `identity`, `jobs`, `notifications` and `host` (`packages/platform-slices.json`).

## Purpose and scope

| Part | Source | What it is |
|---|---|---|
| Module | `software-update.module.ts`, `options.ts` | `SoftwareUpdateModule.forRoot(options)`: the service, the controller, the two handlers, the reconcile cron. |
| Routes | `software-update.controller.ts` | Status, form, runs, check, start, run, events, cancel under `/api/admin/software-update`. |
| Spool | `spool.ts`, `signing.ts` | Atomic request and cancel files, signed with HMAC-SHA256 over the contract's `canonicalJson`; readers for `runner.json`, `check.json`, `runs/<id>/status.json` and `events.jsonl`. |
| Runs | `software-update-runs.store.ts` | Conditional status transitions; only the winning writer notifies. |
| Jobs | `handlers/`, `tasks/` | `software_update.prepare` (backup, then hand-off) and `software_update.reconcile` (runner state to run status). |
| Backup port | `ports.ts` | `SOFTWARE_UPDATE_BACKUP`, bound by the app (the db-backup package ships `DbBackupSoftwareUpdateBackup`). |
| Notifications | `notifications/` | `software_update.succeeded` and `software_update.failed`, browser channel only. |

Not here: the web pages, and the runner itself (the CLI).

## Install and peer dependencies

Ships inside `@marinoscar/platform-api`:

```ts
import { SoftwareUpdateModule, SOFTWARE_UPDATE_NOTIFICATIONS } from '@marinoscar/platform-api/software-update';
```

The app provides the jobs module in `imports`, binds `SOFTWARE_UPDATE_BACKUP`, registers `SOFTWARE_UPDATE_NOTIFICATIONS` and has the `software-update` schema fragment of `@marinoscar/platform-db` installed.

## Quick start

Reference binding: `apps/api/src/platform/software-update/software-update.config.ts`.

```ts
export const softwareUpdateModule = PlatformSoftwareUpdateModule.forRoot({
  imports: [JobsModule, SoftwareUpdateHostModule],
});
```

## Configuration

| Option | Default | Meaning |
|---|---|---|
| `spoolDir` | env `UPDATE_SPOOL_DIR` | The directory shared with the runner |
| `runnerSecret` | env `UPDATE_RUNNER_SECRET` | The signing secret; at least 32 characters |
| `cliName` | `appctl` | The command named in the install hint |
| `reconcileTask` | `true` | This process runs the reconcile cron |
| `imports` | `[]` | Modules the slice needs |

The slice is `configured` when the spool directory exists and the secret is long enough. Starting a run while it is not is a 409 `NOT_CONFIGURED`.

## Extension-point catalog

The extension ladder and a recipe per extension: [docs/EXTENDING.md](../../../../docs/EXTENDING.md).

| Name | Kind | Signature | When to use | Stability | Example |
|---|---|---|---|---|---|
| `SoftwareUpdateModule.forRoot` | option | `forRoot(options?: SoftwareUpdateModuleOptions): DynamicModule` | Mount the slice once, with the jobs module and the backup binding | experimental | [example](../../../../apps/api/src/platform/software-update/software-update.config.ts) |
| `SoftwareUpdateModuleOptions` | option | `{ spoolDir?, runnerSecret?, cliName?, reconcileTask?, imports? }` | The options of `forRoot`: the spool directory, the signing secret, the CLI name, the reconcile cron | experimental | [example](../../../../apps/api/src/platform/software-update/software-update.config.ts) |
| `SOFTWARE_UPDATE_BACKUP` | token | `unique symbol` -> `SoftwareUpdateBackup` | Bind the pre-update backup (availability, start, status) | experimental | [example](../../../../apps/api/src/platform/software-update/software-update-host.module.ts) |

Supporting exports (experimental): `SOFTWARE_UPDATE_NOTIFICATIONS` (register with `registerNotifications`), `SoftwareUpdateService`, `SoftwareUpdateReconciler`, the handlers and task, `SOFTWARE_UPDATE_ERROR_CODES`, `SOFTWARE_UPDATE_PERMISSIONS`, the DTO classes, the spool helpers and `signPayload`.

## Data

`software_update_runs` (owned by the `software-update` schema fragment). One active run at a time is enforced by a partial unique index; the insert catches `P2002` or `23505` and answers 409 `SOFTWARE_UPDATE_ACTIVE`. There is no pre-check.

### Release versions and refs

`POST /runs` refuses an `appVersion` that cannot be used before any row, job or audit event is written. The floor is the higher of the deployed version and the latest check's `versionFloor`, counted only when that check succeeded for the ref being deployed. A runner that reports no `versionFloor` leaves the deployed version as the floor. The form's default version is always above it. `POST /check` takes an optional `{ ref }`; it enters the signed payload only when it differs from the deployed ref, because an older runner rejects the key.

## Permissions and settings

`software_update:read` and `software_update:write`, system scope, granted to `admin`. Every route also requires the admin role. No system setting.

## UI

None in this package.

## Infra

Mount the spool directory into the API container and the runner, and set `UPDATE_SPOOL_DIR` and `UPDATE_RUNNER_SECRET` on both.

## Observability

Each state change is audited (`software_update:start`, `software_update:cancel`, `software_update:check`) and each job is a row in the admin job list.

## Security notes

The request is signed; the runner refuses an unsigned or altered file. The secret is never logged or returned. A run never gets a request file once it is cancelled, because the status moves to `handed_off` before the file is written.

## Conformance suite

The slice's crons and jobs are covered by `cron-enqueue-only`, `on-event-no-io` and the job-type snapshot.

## Upgrade notes

Experimental. Job types `software_update.prepare` and `software_update.reconcile` are permanent once used.

## Troubleshooting

| Symptom | Cause |
|---|---|
| 400 `SOFTWARE_UPDATE_VERSION_NOT_NEWER` | `appVersion` is not above the deployed version or the one the latest check of that ref found; use `details.suggestedVersion` |
| 409 `NOT_CONFIGURED` | Spool dir missing or secret under 32 characters |
| 409 `RUNNER_NOT_INSTALLED` | No `runner.json` in the spool |
| Run fails `RUNNER_DID_NOT_PICK_UP` | The runner did not take the request in time |
| Run is `lost` | The runner's heartbeat went stale |

## Links

- [docs/ARCHITECTURE.md](../../../../docs/ARCHITECTURE.md)
- [docs/PACKAGES.md](../../../../docs/PACKAGES.md)
