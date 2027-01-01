---
"@marinoscar/platform-db": minor
---

Add the `software-update` fragment (#1231): migration `0044_add_software_update_runs` creates `software_update_runs`, the record of one attempt to update the deployment's own software (system table, no row-level security), with the raw-SQL partial unique index `software_update_runs_active_uniq_idx` that allows at most one queued, backing_up, handed_off or running run at a time. `User.softwareUpdateRuns` and `Job.softwareUpdateRun` are the back-relations.
