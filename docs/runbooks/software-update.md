# Runbook: Update the deployed application

> **Audience:** operators · **Spec:** [software-update.md](../specs/software-update.md) · **Admin UI:** `/admin/settings/software-update` · **Permission:** `software_update:read` and `software_update:write` (the `admin` role)

Use this to turn on updates from the admin UI and the API, run one, and recover when a run goes wrong. Setup is one-off and needs a shell on the server: you install a systemd runner that applies update requests. After that an administrator updates from the browser or with an admin personal access token. The runner runs the same `deploy update` as the terminal, on the host, as the user who owns the deployment.

## 1. Before you start

- The deployment was installed with `<cli> deploy install` (a VPS deployment). A hand-built stack has no spool and no runner.
- You have a shell on the server. Root or passwordless sudo is only needed if you install the runner by hand ([section 2](#2-install-the-runner)). `<cli>` is the app's CLI (`appctl` in the reference app).
- Run **one** `<cli> deploy update` with the CLI version that ships this feature. It generates `UPDATE_RUNNER_SECRET` in the deployment's `.env` and recreates the stack with the spool mounted into `api` at `/app/update-spool`. Until then the admin page says updates are not configured.
- Back up first if you do not rely on the in-app backup: the update runs migrations. Backup first is on by default in the UI when a backup can be taken ([db-backup](../specs/database-backup.md)).

## 2. Install the runner

`deploy install` and `deploy update` install or refresh the runner themselves, in the built-in `update-runner` step ("Install the update runner", after `renewal`). It runs even when the revision is unchanged, so a moved or upgraded CLI is picked up. How it installs:

| Where the deploy runs | What the step does |
|---|---|
| As root | Installs in-process |
| As another user with passwordless sudo (`sudo -n true` works) | Runs `sudo -n env PATH=... <node> <cli> deploy runner install --root <deployRoot>` with absolute paths |
| As another user, no passwordless sudo | Ends **skipped** and prints the exact command; the deploy still succeeds |

The step is also skipped with `--skip-update-runner`, when the deployment has no `UPDATE_RUNNER_SECRET`, or when `systemctl` is not on `PATH`. A failure to install never fails the deploy.

If the step was skipped, or you want to install by hand:

1. Run the command from the step's output, or from the admin page. Use `env "PATH=$PATH"`: sudo's `secure_path` drops the folder holding the CLI and an nvm Node, so a plain `sudo <cli> ...` fails with `command not found`.

   ```bash
   sudo env "PATH=$PATH" <cli> deploy runner install --root /opt/infra/apps/<app-name>
   ```

   `--root` (or `--name <app>`) is the same deployment selector `deploy update` takes. Expect `Installed <project>-update.path: requests under .../update-spool/requests now start ...`.
2. Verify the units and the runner:

   ```bash
   <cli> deploy runner status --root /opt/infra/apps/<app-name>
   systemctl status <project>-update.path
   ```

   Expect `Unit <project>-update.path (active)`, `User <name>` and the CLI name and version. `<project>` is the deployment's compose project.
3. Open `/admin/settings/software-update`. The runner chip reads **Installed** and, beside it, "runs as <user>". If it reads **Not installed**, the API cannot see `runner.json` in the spool; see [Troubleshooting](#10-troubleshooting).

**Who the runner runs as.** The service runs as the deployment's owner: the owner of `<deployRoot>/repo`, else of `<deployRoot>`. It sets `User=`, `Group=` and `HOME` to that account, and hands the spool to it (`requests/` stays sticky and world-writable for the API container). When the owner is root, it stays root. Running as the owner means git accepts the checkout, uses the operator's credentials and leaves no root-owned files.

A runner installed by an older CLI runs as root. Re-run the install (or any `deploy update`) to migrate it.

## 3. Check for updates

1. In the page, press **Check for updates**. The runner fetches the remote and reports the commits behind, the latest tags and the suggested next version ([how it is chosen](../specs/vps-deploy.md#release-version-rules)).
2. With the API: `POST /api/admin/software-update/check`, then read `lastCheck` from `GET /api/admin/software-update`. Send `{ "ref": "<ref>" }` to look at a ref other than the tracked one.

A check is queued behind a running update (one runner at a time).

## 4. Run an update from the UI

1. Press **Update**. Step 1: leave the ref empty to follow the tracked ref, or enter a branch, tag or commit. Set the app version, or tick **Don't bump the version**. Leaving this step runs a check, so a wrong number is refused before anything starts.
2. Step 2: choose options (the same toggles as the terminal UI; role and credential flags are not offered). Leave **Back up the database first** on unless it is disabled with a reason.
3. Step 3: type `UPDATE` and confirm. The run starts at once.
4. Watch the steps and the log. The application restarts partway through; the page shows "restarting" and reconnects by itself.
5. Expect `succeeded` and the result card (from, to, duration, journal path). You also get a browser notification when the run ends.

Only one update can be active. A second start answers `SOFTWARE_UPDATE_ACTIVE`.

Cancel with **Cancel** in the run view. Before the runner has the request the run is cancelled at once; afterwards the runner aborts within a few seconds and the run shows `cancelled`.

## 5. Run an update from the API

An admin personal access token works. The full recipe, with a polling script, is in [API.md](../API.md#driving-a-software-update-from-an-agent).

```bash
curl -sS -X POST "$BASE/api/admin/software-update/runs" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"confirmation":"UPDATE","backupFirst":false}'
```

Expect `202` and `data.run.id`. Poll `GET /api/admin/software-update/runs/<id>` until `status` is final.

## 6. Rotate the signing secret

The API signs requests with `UPDATE_RUNNER_SECRET`; the runner reads it from `.env` for every request.

1. Make sure no update is active (`GET /api/admin/software-update` has no `activeRun`).
2. Generate a new value and set `UPDATE_RUNNER_SECRET` in the deployment's `.env` (the file `deploy update` reads): `openssl rand -hex 32`.
3. Recreate the API so it reads it: `<cli> deploy update --force` (or `docker compose up -d --force-recreate api` in the compose directory).
4. Check: press **Check for updates**; it completes. A request signed with the old value is refused as `INVALID_SIGNATURE` and the run fails with `RUNNER_DID_NOT_PICK_UP` after two minutes.

The runner needs no restart.

## 7. Recover

**A run is `lost`.** The runner stopped reporting for 10 minutes. The update may still be running.

1. Read the unit's journal and the run's journal path (shown on the run):

   ```bash
   journalctl -u <project>-update.service -n 200 --no-pager
   less <deployRoot>/logs/<run>.log
   ```

2. If the process is alive (`systemctl status <project>-update.service`), wait for it; the run stays `lost` in the UI even after it finishes, so check `<cli> deploy status` for the real outcome.
3. If it is dead, fix the cause from the journal and start a new update. `lost` is final, so a new run can start.

**A run failed.** The run shows the error, the journal path and, when the previous revision is known, **Roll back**. Roll back opens the form with that revision and "Rebuild even when nothing moved" on. Migrations are not reversed: restore a backup ([database-restore](database-restore.md)) if the schema changed incompatibly.

**A stuck lock.** `runner.lock` in the spool holds the pid of the running `process`. A lock whose process is gone is removed by the next run automatically. If a run is `handed_off` and nothing starts, check `systemctl status <project>-update.service` first. Only if no `deploy runner process` is running (`pgrep -af 'runner process'`), remove it by hand: `sudo rm <deployRoot>/update-spool/runner.lock`.

**Roll back by hand.** `<cli> deploy update --ref <sha> --force --root <deployRoot>` with the sha from the failed run's `rollback.ref`.

## 8. Uninstall the runner

```bash
sudo env "PATH=$PATH" <cli> deploy runner uninstall --root /opt/infra/apps/<app-name>
```

It disables and removes both units and `runner.json`, and leaves the spool's run folders. The admin page then reads **Not installed** and refuses to start updates. `<cli> deploy uninstall` removes the units of the deployment it removes.

## 9. Several apps on one host

Each app has its own runner: unit `<compose project>-update`, its own spool, `runner.lock` and secret. Runners never collide with each other. What the apps share is the CPU, the disk and the reverse proxy, so `deploy install`, `deploy update` and `deploy uninstall` take one **host-wide deploy lock**, `<proxyRoot>/deploy.lock` (default `/opt/infra/proxy`), before their first step and release it when they end.

- A second deploy waits. About every 30 seconds it prints "Waiting for <app> <command> (pid N, started ...) to finish"; the admin page's log shows the same line.
- A lock whose pid is dead is stale and is taken over. A pid owned by another user counts as alive.
- The wait ends after `--lock-timeout <minutes>` (default 60). The deploy then fails and names the holder.
- `--no-host-lock` takes no lock. Use it only when you know no other deploy runs.
- The runner's own deploys are covered: it calls `deploy update` in-process, which reuses the lock.
- If the proxy root is not writable, the deploy continues without the lock and says so.

To see the holder: `cat /opt/infra/proxy/deploy.lock` (`pid`, `app`, `command`, `startedAt`).

## 10. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Page says updates are not configured; `409 NOT_CONFIGURED` | The API has no spool mount or `UPDATE_RUNNER_SECRET` shorter than 32 characters | Run one `<cli> deploy update` with the current CLI; check `UPDATE_RUNNER_SECRET` in `.env` and recreate `api` |
| `409 RUNNER_NOT_INSTALLED`, chip "Not installed" | No `runner.json` in the spool | [Install the runner](#2-install-the-runner) |
| `sudo: <cli>: command not found` | sudo's `secure_path` drops the CLI's folder | Use `sudo env "PATH=$PATH" <cli> deploy runner install --root <dir>` |
| `update-runner` step skipped, "needs root" | Not root and no passwordless sudo | Run the command the step printed |
| Check fails with `CHECK_FAILED` and git says "dubious ownership" | A runner installed by an older CLI runs as root, and the checkout belongs to you | Re-run `sudo env "PATH=$PATH" <cli> deploy runner install --root <dir>` (or any `deploy update`); `runner status` then shows `User <you>` |
| "Waiting for <app> <command>" for a long time | Another deploy on the host holds `deploy.lock` | Wait, or see [Several apps on one host](#9-several-apps-on-one-host) |
| `400 SOFTWARE_UPDATE_VERSION_NOT_NEWER`, or a run that fails with `X is already taken. Use Y or another version above Z.` | The version equals the version in the code to deploy or the version the server runs | Use `Y` or a higher number, or leave the version empty |
| `X is older than Z. Use Y or another version above Z.` | The version is below one of those two | As above ([rules](../specs/vps-deploy.md#release-version-rules)) |
| The form says `The version could not be checked in advance.` | The runner's CLI predates the version floor, or the check did not answer in time | Run one `<cli> deploy update` with the current CLI; check `<cli> deploy runner status` |
| `409 SOFTWARE_UPDATE_ACTIVE` | A run is queued or running; `details.activeRunId` names it | Wait, or cancel it |
| `409 SOFTWARE_UPDATE_RUN_FINISHED` | Cancel on a finished run | None |
| `400` on start | Wrong confirmation (must be exactly `UPDATE`), unsafe ref, bad version, or both `appVersion` and `noVersionBump` | Fix the body |
| `503 MAINTENANCE_MODE` on start or check | A maintenance window is open | Close it, or wait; reads and cancel still work |
| `BACKUP_UNAVAILABLE` | Backup first is on and no backup can be taken (storage provider not active) | Fix storage ([storage-configuration](storage-configuration.md)) or start with backup off |
| `BACKUP_FAILED` | The backup ended failed | Read the backup run in `/admin/settings/db-backup`; nothing was updated |
| `SPOOL_WRITE_FAILED` | The API cannot write `requests/` | Check the mount is read-write and `requests/` is mode `1777` |
| `RUNNER_DID_NOT_PICK_UP` | The path unit is not active, the request was refused, or the secret differs | `systemctl status <project>-update.path`; read `<spool>/runs/rejected-*/status.json` for `INVALID_SIGNATURE`, `INVALID_REQUEST`, `NO_SECRET`; check the host clock |
| `EXPIRED` | The host clock is more than 15 minutes off the API's, or the runner was down for 15 minutes | Fix time sync; start again |
| `REPLAY` | A request id was reused | Start again |
| `UPDATE_FAILED` | `deploy update` failed | The message and the journal path say which step |
| `RUNNER_LOST` | No heartbeat for 10 minutes | [Recover](#7-recover) |
| Log lines stop while the page says "restarting" | The API container is being recreated | Wait; the page and a polling client reconnect |

## 11. Summary checklist

- [ ] One `deploy update` with the current CLI has generated `UPDATE_RUNNER_SECRET` and mounted the spool
- [ ] The runner is installed (the `update-runner` step, or `sudo env "PATH=$PATH" <cli> deploy runner install`); `deploy runner status` shows the unit active and the user
- [ ] The admin page shows **Installed**; **Check for updates** completes
- [ ] A backup can be taken, or backup first is deliberately off
- [ ] Update started from the UI or the API; ended `succeeded`
- [ ] After a failure: journal read, rolled back or restored as needed

## See also

- [Spec: software update](../specs/software-update.md)
- [Driving an update from an agent](../API.md#driving-a-software-update-from-an-agent)
- [VPS deploy runbook](deploy-to-vps.md), [VPS deploy spec](../specs/vps-deploy.md)
- [Database restore](database-restore.md), [maintenance mode](maintenance-mode.md)
