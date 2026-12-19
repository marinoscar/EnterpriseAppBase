---
"@marinoscar/platform-cli": patch
---

`deploy install` can recover from a host-port clash through its own answers (#1244). The preflight `stack-ports-free` check judges the `.env` the run will write (answers over the file) and defers a clash on a port the run changes, or on every port when no `.env` exists yet; the `stack-ports` step still checks the final file. `--resume` re-runs `environment` when a non-blank answer differs from the file, and the failure remedy now names a free port (`set X=14016 ... or pass --answer X=14016`).
