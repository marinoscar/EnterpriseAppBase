---
"@marinoscar/platform-contract": minor
"@marinoscar/platform-api": minor
"@marinoscar/platform-web": minor
"@marinoscar/platform-cli": minor
---

A release version is checked as soon as it is given (#1260). The terminal UI asks for the ref, looks at the remote, then asks for the version; the web form runs a check when you leave its Version step; `--app-version` is judged in `preflight` on update and right after `checkout` on install. A wrong version changes nothing.

- A new version must be above both the version in the code to deploy and the version the server runs.
- The automatic version is a minor bump when a commit since the last deploy is a Conventional Commits `feat`, else a patch bump. It never raises the major number.
- Only `MAJOR.MINOR.PATCH` is accepted. The API refuses suffixes it accepted before.
- `POST /api/admin/software-update/check` takes an optional `{ ref }`; `POST /runs` answers 400 `SOFTWARE_UPDATE_VERSION_NOT_NEWER` with `details { floor, suggestedVersion }`.
- `check.json` gains `versionFloor`, `remote.version` and the error code `UNKNOWN_REF`. A runner from an older CLI rejects a check with a ref and sends no floor; update the CLI on the server.
