---
"@marinoscar/platform-contract": minor
"@marinoscar/platform-cli": minor
"@marinoscar/platform-infra": minor
"@marinoscar/platform-api": minor
"@marinoscar/platform-web": minor
---

Add the `software-update` slice (epic #1228): update the deployed application from the admin UI or the API.

- `@marinoscar/platform-contract/software-update` (#1229): the step catalogue, the web-safe update options (role and credential flags stay CLI-only), the signed runner request, the runner's spool files and the admin wire shapes.
- `deploy runner install|uninstall|status|process` (#1230): a systemd `.path`/`.service` pair that runs `deploy update` on the host for each signed request in `<root>/update-spool/requests`, writing `status.json` and `events.jsonl` as it goes. `deploy uninstall` removes the units.
- `platform-infra`: `UPDATE_RUNNER_SECRET` (generated, like `STACK_AGENT_TOKEN`) and the `update-spool` mount on the VPS overlay. Run `deploy update` once to provision both, then `sudo <cli> deploy runner install`.
- `@marinoscar/platform-api/software-update` (#1232): `/api/admin/software-update` (status, form, check, start, runs, events cursor, cancel) behind `software_update:read|write`; the `software_update.prepare` and `software_update.reconcile` jobs; an optional pre-update backup through `SOFTWARE_UPDATE_BACKUP`, bound by `db-backup`.
- `@marinoscar/platform-web/software-update` (#1233): the admin page with the update wizard, live progress that survives the API restart, roll back and history.
