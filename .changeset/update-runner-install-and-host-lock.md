---
"@marinoscar/platform-cli": minor
"@marinoscar/platform-contract": minor
"@marinoscar/platform-web": patch
---

`deploy install` and `deploy update` now install or refresh the host update runner (#1240): a new built-in step `update-runner` ("Install the update runner", after `renewal`, also in the contract's `UPDATE_STEPS`) runs even when the revision is unchanged. As root it installs in-process; otherwise it uses `sudo -n` when passwordless, and else ends skipped with an absolute-path command that survives sudo's `secure_path` (`sudo env "PATH=$PATH" <cli> deploy runner install --root <dir>`, also printed by `deploy runner status`). `--skip-update-runner` skips it. `install`, `update` and `uninstall` take one host-wide lock, `<proxyRoot>/deploy.lock` (`{pid, app, command, startedAt}`), wait for a live holder with a progress line every 30 s, take over a stale one, and give up after `--lock-timeout <minutes>` (default 60); `--no-host-lock` bypasses it. The new options are CLI-only (`UPDATE_CLI_ONLY_OPTIONS`). A step may now end itself as skipped by resolving `{ skipped: reason }`.

The runner unit now runs as the deployment's owner (#1241): `User=`, `Group=` and `Environment=HOME=` of whoever owns `<deployRoot>/repo` (root stays root), the spool is handed to that user (`requests/` stays sticky and world-writable), and `runner.json` records the optional `user` (also in `runnerInfoSchema`), shown by `deploy runner status`. This fixes `git fetch` failing with "dubious ownership" when the runner ran as root; re-running `runner install` migrates an existing root unit.

The admin Software update page copies `sudo env "PATH=$PATH" <cli> deploy runner install` (run once from the deployment folder as the user who deploys) and shows "runs as <user>" beside the runner chip when `runner.json` records it.
