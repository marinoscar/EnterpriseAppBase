# @marinoscar/platform-db

## 0.1.0-next.48

## 0.1.0-next.47

## 0.1.0-next.46

## 0.1.0-next.45

## 0.1.0-next.44

## 0.1.0-next.43

### Minor Changes

- 0ae7733: Add the `software-update` fragment (#1231): migration `0044_add_software_update_runs` creates `software_update_runs`, the record of one attempt to update the deployment's own software (system table, no row-level security), with the raw-SQL partial unique index `software_update_runs_active_uniq_idx` that allows at most one queued, backing_up, handed_off or running run at a time. `User.softwareUpdateRuns` and `Job.softwareUpdateRun` are the back-relations.

## 0.1.0-next.42

## 0.1.0-next.41

## 0.1.0-next.40

## 0.1.0-next.39

## 0.1.0-next.38

## 0.1.0-next.37

## 0.1.0-next.36

## 0.1.0-next.35

### Minor Changes

- fc11c39: Add the OAuth server's database schema (#1180, PP-15.2). `@marinoscar/platform-db` adds the `oauth.prisma` fragment and migration `0043_add_oauth_server` (`oauth_clients`, `oauth_authorization_requests`, `oauth_grants`, `oauth_authorization_codes`, `oauth_tokens` and the raw-SQL partial unique index `oauth_grants_active_uniq_idx`, at most one active grant per user, client and resource). The tables are user-owned and carry no row-level security. `@marinoscar/platform-api` classifies the five models in the manifest ownership and user-owned inventories (a grant is deleted with its user and exported presentation-safe; a client is kept) and adds their user-data purge hints. No route or service reads the tables yet.

## 0.1.0-next.34

## 0.1.0-next.33

## 0.1.0-next.32

## 0.1.0-next.31

## 0.1.0-next.30

## 0.1.0-next.29

## 0.1.0-next.28

## 0.1.0-next.27

### Minor Changes

- 3c48c78: Add copy-only storage provider migration (#1093). An administrator starts a run from one storage driver to another (`POST /api/admin/storage/migrations`, `storage_config:write`; list, get and cancel need `storage_config:read` / `storage_config:write`); every `ready` object recorded on the source is copied by streaming, verified (byte count and sha256 of the bytes read back from the target), and only then repointed, while the source object is left in place as a fallback. Platform migration `0042_add_storage_migrations` adds `storage_migration_runs` and `storage_migration_items` (both under forced row-level security on `org_id`; an item links to its object by the composite `(object_id, org_id)` key) and the raw-SQL partial unique index `storage_migration_runs_active_uniq_idx`, so at most one run is pending or running (a second start is a 409 naming `details.activeRunId`). Two server-only job types do the work: `storage.migrate_plan` (one per run, lists the objects and queues them, resumable) and `storage.migrate_object` (one per object, `skipDedup`, background priority). A cancelled run stops before its next unclaimed object, and a re-run skips objects already on the target. The contract gains the run wire shapes, and `StorageConfigPage` gains a migration panel with live progress and run history.

## 0.1.0-next.26

### Minor Changes

- 5c815ac: Identity: `PersonalAccessToken` is now marked `// @extensible`, so an app fragment can declare the back-relation of a foreign key to `personal_access_tokens` (for example a device row that records the token it paired with) with `extend model PersonalAccessToken { ... }`. Marker only: no column, key or index changes, no migration.

## 0.1.0-next.25

## 0.1.0-next.24

## 0.1.0-next.23

### Minor Changes

- d8777d8: Add STATE and COUNTED inbox notifications (#1077). `NotificationsService.notifyState` keeps ONE live inbox row per user, event and scope, refreshed in place and dismissed when its count drains to zero; `notifyCounted` folds repeated occurrences into one row whose `data.count` grows, optionally inside a rolling window and partitioned by a match object. Both serialize on a transaction-scoped advisory lock, and the database backs them with the partial unique index `notifications_live_dedup_uniq_idx`. Platform migration `0041_notifications_state_counted` adds `data`, `scope_id`, `dismissed_at`, `updated_at` and `dedup_key` to `notifications` (all additive). The inbox gains a Dismiss action (`POST /api/notifications/:id/dismiss`), list and unread count exclude dismissed rows, the wire shape gains `count`, `scopeId`, `dismissedAt` and `updatedAt`, and the retention sweep removes read and dismissed rows by age while STATE and COUNTED rows that are unread are never purged by age. Plain `notify()` is unchanged.

## 0.1.0-next.22

## 0.1.0-next.21

## 0.1.0-next.20

### Minor Changes

- 7b5796f: Add the `alerts` slice (#1047). `@marinoscar/platform-contract/alerts` carries the wire shapes (rules, the configs of the built-in kinds, incidents, the dry-run response, the kind catalog, the summary). `@marinoscar/platform-api/alerts` adds `AlertsModule.forRoot`, the open rule-kind registry (`registerAlertRuleKind`) with the `metric_threshold`, `node_event`, `verdict`, `node_offline` and `telemetry_unavailable` kinds, the pending/firing/resolved state machine, the `alerts.evaluate`, `alerts.evaluate_event` and `alerts.incidents_purge` server-only jobs, notifications on a transition with an optional webhook port (`ALERTS_WEBHOOK_EMITTER`), eight disabled starter rules, the `/api/admin/alerts` routes behind the new `alerts:read` and `alerts:write` permissions, and the `alerts` conformance suite (`@marinoscar/platform-api/alerts/testing`). The telemetry slice now exports `TelemetryDashboardService` and `createQueryFacade`, accepts a `null` (system) user and an `alert` query source, and the nodes slice exports `deriveNodeHealth`. `@marinoscar/platform-db` adds migration `0040_add_alerts` (`alert_rules`, `alert_incidents` and the raw-SQL partial unique index `alert_incidents_open_uniq_idx`).
- ad3f525: Add the `webhooks` slice schema (#1046): `WebhookEndpoint` (`webhook_endpoints`) and `WebhookDelivery` (`webhook_deliveries`), with the `WebhookScope` and `WebhookDeliveryStatus` enums and back-relations on `User` and `Organization`. Both tables are org-owned with a nullable `org_id` (NULL only for a system-scope endpoint) under FORCEd `webhook_endpoints_org_isolation` and `webhook_deliveries_org_isolation` policies (listed in `RLS_POLICIES`). Endpoints cascade with their owning user and organization, deliveries with their endpoint. Migration `0039_add_webhooks`.

### Patch Changes

- f4ce36e: Add the `worker_node_events` table (`WorkerNodeEvent`, jobs/nodes slice, #1045): events a worker node reports about itself, with an open `type`, a `severity`, optional JSON `attrs`, the node's `occurred_at` and the server's `received_at`. Cascades with `worker_nodes`; no row-level security. Migration `0038_add_worker_node_events`; apply it with `npm run db:sync`, then `prisma:migrate`.

## 0.1.0-next.19

## 0.1.0-next.18

## 0.1.0-next.17

## 0.1.0-next.16

## 0.1.0-next.15

## 0.1.0-next.14

## 0.1.0-next.13

## 0.1.0-next.12

## 0.1.0-next.11

## 0.1.0-next.10

## 0.1.0-next.9

## 0.1.0-next.8

## 0.1.0-next.7

## 0.1.0-next.6

## 0.1.0-next.5

## 0.1.0-next.4

### Minor Changes

- a426fd8: Open the AI capability and operation vocabularies, add a custom-operation port, richer transcription results and per-feature usage (PP-14.17). API: `registerAiCapability` and `registerAiOperation` (the 14 built-in capabilities and the usage operations register through them; `AiCapability` and `AiUsageOperation` become `Builtin | (string & {})`; `AI_CAPABILITIES` stays as a deprecated alias of `BUILTIN_AI_CAPABILITIES`); `AiProviderAdapter.operations` and `AiService.forUser(...).run(operationId, input)` run an app's operation through the same gate pipeline as a built-in port (kill switch, schema-validated input and output, model and capability gates, key policy, rate limits, one usage row, one span), never logging or recording its input or output and refusing an output or an error that carries the key; `AiTranscriptionResult.extras` (speaker-labelled segments, language and any JSON, at most 64 KiB, dropped when malformed) reaches the run output, and a transcription's `providerOptions` is bounded to 4 KiB and never logged; `GET /api/admin/ai/capabilities` (`ai_config:read`) lists the vocabularies; the usage reports take a `feature` filter and group by `feature` and `operation`; `AiModule.forRoot({ pricing })` binds the `AI_PRICING` port and the admin and organization reports then carry `priced` and a `cost` per bucket. The provider conformance kit gains `operations.*` scenarios, `FakeAiProvider` gains `operations` and `transcriptionExtras`, and `ai-secret-egress` covers the new route and fields. Contract: `AI_CAPABILITY_ID_PATTERN`, `AI_OPERATION_ID_PATTERN`, `AI_FEATURE_ID_PATTERN` and the capability, operation and cost schemas. Web: `registerAiPlaygroundMode` (subpath `/ai/ui/playground-modes`; the six built-in modes register through it, DOM unchanged; the fixed `AI_PLAYGROUND_MODES` tuple and `AiModePlaceholder` are removed), `useAiCapabilities` and `registerAiCapabilityLabel` (the Models page filter and the override dialog list an app's capabilities), Feature and Operation breakdowns, a Cost tile and column on a priced usage report, and speaker-labelled transcripts. DB: migration `0035_ai_usage_feature` adds the nullable `feature` column to `ai_usage_events` and `ai_runs` and the `(org_id, feature, created_at)` index on usage (both tables are row-level-security tables, so the migration runs in the `app.rls_bypass` transaction form); apply it with `npm run db:sync`, then `prisma:migrate`. Back-compat: every existing route, shape and id is unchanged; rows written before the column have no feature. The OpenAPI document shows a pattern where the models list's `capability` query and a provider's `supportedCapabilities` showed an enum.
- deeb8b5: Add the notifications slice: `@marinoscar/platform-api/notifications` (`NotificationsModule.forRoot`, the event, channel and template registries with open channel ids and `registerNotificationChannel`, `NotificationsService` with org-aware policy, the `notifications` system namespace with an org layer that only tightens, runtime Web Push (VAPID) configuration on `SystemSettingsRowStore`, broadcasts with `targetOrgId` and the org-scoped `org_broadcasts:*` pair, the SSE stream on `NOTIFICATIONS_EVENT_BUS`, the email channel forwarding template attachments, the `notifications` conformance suite at `/notifications/testing`), `@Auth({ anyPermissions })` in the identity slice, a `SystemSettingsRowStore` row key that admits camelCase (`webPush`), `@marinoscar/platform-contract/notifications` (the wire shapes, `BROADCAST_CHUNK_SIZE`), `@marinoscar/platform-web/notifications/{headless,ui}` (`configureNotificationsWeb`, `NotificationProvider`, `usePushSubscriptionSync`, `NotificationBell` with slots, the banner and the four pages, the service-worker helpers `registerNotificationServiceWorkerHandlers`, `handlePushEvent`, `handleNotificationClick`, `handlePushSubscriptionChange`), any-of card permissions in the settings hub (`SettingsCardDef.permission: string | readonly string[]`, `cardPermissionGranted`), and the platform migration `0032_add_broadcast_target_org` (`notification_broadcasts.target_org_id`).
- da8a6f2: Add the `android-app` fragment (`AndroidAppRelease`, `sizeBytes` BigInt), `push_subscriptions.platform` and platform migration `0033_add_android_app` with the raw-SQL partial unique index `android_app_releases_one_current_uniq_idx` (listed in `raw-sql-indexes.json`) (#746).
- 1822636: App metadata on users and organizations, more extensible models, offline checks for app indexes and policies, and a seed hook (PP-14.27). DB: migration `0036_add_app_metadata` adds `metadata JSONB NOT NULL DEFAULT '{}'` to `users` and `organizations` (each with a CHECK that the document is an object of at most 32 KiB of `jsonb` text, a backstop to the writer's 16 KiB) and a unique `(id, org_id)` key on `ai_runs` and `grants`, the target of a composite foreign key from an org-owned app table (the migration runs in the `app.rls_bypass` transaction form because both are row-level-security tables); apply it with `npm run db:sync`, then `prisma:migrate`. `Role`, `Notification`, `NotificationDelivery`, `Credential` (non-secret relations only), `AiRun` and `Grant` become `// @extensible` (a back-relation changes no SQL); `Permission` stays closed, with the reason documented. `runDbConformance({ appRoot })` gains `app-schema-objects` (every `rawSqlIndexes` and `rlsPolicies` entry of `platform.lock` is created by an app migration and dropped by none, an index definition agrees with the SQL, an unlisted partial or expression index or policy fails; the package's own entries are read, not judged) and `app-migrations`; a `rlsPolicies` lock entry gains optional `usingSha256` and `checkSha256` (`normaliseSqlExpression`, `sqlExpressionSha256`, `platform db policies` prints them), so a weakened policy is caught without a database; `platform db sync` and `platform db check` refuse an app migration named like a package migration (`APP_MIGRATION_ID_COLLISION`) or added after the last sync with a timestamp before an installed platform migration (`APP_MIGRATION_OUT_OF_ORDER`; the lock records the app directories seen at the last sync in `appMigrations`). New exports: `checkAppSchemaObjects`, `assertAppSchemaObjects`, `readAppMigrations`, `scanAllIndexes`, `checkAppMigrations`, `LockRlsPolicy`. Seed: `seedPlatform(prisma, input, { log?, extras? })` runs `SeedStep { id, run(tx, ctx) }` steps after the platform's own, each in a transaction when the client has one, under the same log, validated before any write; `assertSeedIdempotent` proves a second run creates 0; a bare `SeedLogger` third argument still works and the five fixed seed tables are unchanged. API: `registerUserMetadataSchema` and `registerOrganizationMetadataSchema` (a closed zod object per namespace; secret-named fields and open shapes are refused at registration, secret-named keys and a document over 16 KiB at write) and the injectable `IdentityMetadataService` (`get`, `set`, `update` under a row lock, `delete`; users and organizations); no platform route returns the document. Back-compat: no existing table, column, route or response changes; the OpenAPI document is unchanged. A lock written before `appMigrations` skips the ordering rule until its next sync; an app with an unlisted partial index or policy now fails `app-schema-objects` until it lists them in `platform.lock`.
- f9737d4: Jobs carry their organization (#734): `Job.orgId` (`jobs.org_id`, nullable, FK `organizations(id)` `ON DELETE SET NULL`; NULL is a deployment-wide system job) and `Organization.jobs` in the `jobs` fragment. Migration `0030_add_jobs_org_id` adds the column (metadata-only) and the foreign key (`NOT VALID`, then `VALIDATE`); `0031_add_jobs_org_id_status_index` builds `jobs_org_id_status_idx` `(org_id, status)` `CONCURRENTLY`, alone in its migration. No row-level security on `jobs`, and `jobs_active_dedup_uniq_idx` is unchanged.
- 10ac7be: Add `OrgCredential` (`org_credentials`) to the `credentials` fragment (#735): an organization's own encrypted credentials, addressed by `(org_id, purpose, name)`, cascading with the organization, the last editor kept as provenance (SetNull). Migration `0029_add_org_credentials` creates the table with the FORCEd `org_credentials_org_isolation` row-level-security policy (listed in `RLS_POLICIES`).
- 42151ac: Put `org_id` on the tenant-scoped tables and turn row-level security on (#725, platform migration `0025_org_scoped_rls`). `storage_objects`, `storage_object_chunks` and `ai_runs` get a NOT NULL `org_id` (foreign key `RESTRICT`), `ai_usage_events` a nullable one (`SET NULL`), `audit_events` a nullable one (`SET NULL`, no policy). The four `org` tables get `ENABLE` and `FORCE ROW LEVEL SECURITY` and a `<table>_org_isolation` policy keyed on the transaction-local `app.org_id` or `app.rls_bypass`; a chunk references its object through the composite key `(object_id, org_id)`. Existing rows are backfilled to the default organization (system audit actions and catalogue usage events keep NULL). The application role must be NOSUPERUSER NOBYPASSRLS or every policy is inert.

  `Organization` is now `// @extensible`. New: `RLS_POLICIES` (from the shipped `rls-policies.json`), `assertRlsPolicies`, `checkRlsPolicySources`, `scanRlsPolicies` and `checkRlsPolicies`; `platform db drift` asserts the policies against `pg_policies` and the forced flag against `pg_class` (the `rlsPolicies` list in `platform.lock` carries an app's own); `runDbConformance()` gains the policy tripwire. The manifest gains an optional `rls` flag (`platform db promote --rls --touches`), and `platform db baseline` stops with `RLS_OPT_IN_REQUIRED` before a migration flagged `rls` that sits above `--through` until the app passes `--allow-rls`; it also asserts the live policies up to `--through`.

- fc11b22: Add `OrgSettings` to the `settings` fragment and migration `0028_add_org_settings` (#733): one row per organization holding its settings overrides, with its own version, FORCEd row-level security and the `org_settings_org_isolation` policy (listed in `RLS_POLICIES`).
- b618459: Add `Organization`, `Membership` and `Invite` to the identity fragment (#721) and the nullable `org_id` columns on `refresh_tokens`, `personal_access_tokens` and `device_codes`, as platform migration `0023_add_organizations`. The migration backfills the default organization (slug `default`), one active membership per existing user and the default `org_id` on every existing credential row, and creates the raw-SQL partial unique index `organizations_default_uniq_idx` (exactly one default organization), now listed in `raw-sql-indexes.json`.

  `seedPlatform` (`@marinoscar/platform-db/seed`) gains an idempotent default-organization step: it creates the organization only when none is flagged default, found by `isDefault` rather than by slug. `PlatformSeedInput.defaultOrganization` is optional; `SeedPrisma` gains an `organization` delegate and `SeedSummary` a `defaultOrganizationCreated` field.

- 52eab37: Add the `Grant` model and platform migration `0027_add_grants` to the `sharing` fragment (#729): the `GrantGranteeKind` enum (`user`, `group`, `link`) and the `grants` table, a polymorphic `(resource_type, resource_id)` share with a role, an optional expiry and a soft revocation, the link columns #730 needs, a NOT NULL `org_id` under a forced `grants_org_isolation` policy, and a composite `(grantee_group_id, org_id)` key so a grant can never name another organization's group. The raw-SQL partial unique indexes `grants_active_user_uniq_idx` and `grants_active_group_uniq_idx` allow one active grant per resource and grantee, and `grants_grantee_consistency_check` keeps the grantee columns consistent with the kind; `RAW_SQL_INDEXES` and `RLS_POLICIES` list them.
- 1404a97: Add the `sharing` fragment and platform migration `0026_add_groups` (#728): the `GroupRole` enum and the `Group` (`// @extensible`), `GroupMember` and `GroupInvite` models (tables `groups`, `group_members`, `group_invites`), each with a NOT NULL `org_id`, `ENABLE` and `FORCE ROW LEVEL SECURITY` and a `<table>_org_isolation` policy. Members and invites reach their group through the composite key `(group_id, org_id)` -> `groups (id, org_id)`, so a row can never name another organization's group. The raw-SQL partial unique index `group_invites_pending_uniq_idx` allows one pending invite per group and address; `RAW_SQL_INDEXES` and `RLS_POLICIES` list the new index and the three policies.
- 7f175f0: Split RBAC into system roles and org roles (#723), as platform migration `0024_split_system_org_roles`. The identity fragment gains the `RoleScope` enum (`system`, `org`), `Role.scope` and `Permission.scope` (default `system`), `Membership.roleId` (required, `onDelete: Restrict`) and `Invite.roleId` (nullable: NULL means the default org role). The migration creates the `org_admin` role, scopes `contributor`, `viewer` and the org permissions to `org`, moves the `admin` role's org-permission grants to `org_admin`, sets every membership's role from the user's global roles (`admin` to `org_admin`, else the highest of `contributor` and `viewer`, else `viewer`) and deletes the `user_roles` rows of org-scoped roles.

  `seedPlatform` writes and refreshes the `scope` of a role or permission entry that declares one; `SeedNamedEntry` gains an optional `scope` and the package exports `SeedScope`.

- 8a0f3b9: Open the jobs and nodes vocabularies to an app (PP-14.19). Jobs: `registerRetentionPolicy` puts an app table on the nightly retention (the `retention` settings namespace is composed from the registry: schemas, defaults, merge and policy-by-policy read-compat; the platform's four keep their order and defaults, and the enqueue-only `RetentionPurgeTask` enqueues one purge per enabled policy whose handler is mounted); `registerJobReason` opens `jobs.reason`, with `reasonLabel` on the admin job row. Migration `0034_open_job_reason` turns `jobs.reason` from the `JobReason` enum into `TEXT`, keeping every stored value (apply it with `npm run db:sync`, then `prisma:migrate`; the table is rewritten under a short lock); `JobReason` becomes `BuiltinJobReason | (string & {})` and the contract's `reason` a pattern (`jobReasonSchema`), so the OpenAPI document shows a pattern where it showed an enum. Nodes: a heartbeat may carry `vitals.extra` (at most 16 numeric keys), `registerNodeVital` words them in the vitals dialog, which also lists the node's reported capabilities; relayed spans may be named `job.app.<name>` with attributes registered through `registerNodeSpanAttribute` (emitted as `job.app.<key>`), and a span that fails validation is now dropped and counted instead of failing its whole batch with a 400. CLI: `registerJobRequirement` and `registerProbedBinary` (with `versionArgs`) are exported from `@marinoscar/platform-cli/node` and used by the startup self-test and `node doctor`; `JobExecutor.vitals()` feeds `vitals.extra`. Back-compat: with only the built-ins nothing served changes; `JOB_REASONS` and `RETENTION_POLICY_KEYS` remain as deprecated aliases of `BUILTIN_JOB_REASONS` and `BUILTIN_RETENTION_POLICY_KEYS`. Upgrade the API before the nodes: an API that predates `vitals.extra` answers a heartbeat that carries it with a 400, and the CLI then stops sending vitals for the process.
- d35900e: Sharing: open group roles and persisted app grantee kinds. Migration `0037_open_sharing_vocabularies` turns `group_members.role`, `group_invites.role` and `grants.grantee_kind` from Prisma enums into text, adds the nullable `grants.grantee_ref` and relaxes `grants_grantee_consistency_check`; an app registers a group role with `registerGroupRole` and a persisted grantee kind with `registerGranteeKind({ persisted: true })`, and the share dialog and member role pickers read the registries.
- 74c4aff: Declare peer dependencies per slice (`packages/platform-slice-peers.json`, checked by `npm run check:slice-peers`) and make every peer that the universal slice does not need optional. `platform-api` now requires only what `core` needs (`@nestjs/common`, `@nestjs/core`, `@nestjs/swagger`, `@opentelemetry/api`, `@prisma/client`, `nestjs-zod`, `reflect-metadata`, `rxjs`, `zod`); `@nestjs/config`, `@nestjs/schedule`, `@nestjs/event-emitter`, `@nestjs/jwt`, `@nestjs/passport`, `passport`, `@nestjs/terminus` and `@prisma/client-runtime-utils` become optional peers an app installs for the slices that use them. `platform-web` requires only `@mui/material`, Emotion, `react` and `react-dom`; `@mui/icons-material`, `react-router-dom` and `zod` become optional. `platform-db` no longer lists `@prisma/client` (its seed takes the app's client structurally) and `prisma` becomes optional; `platform-cli`'s `react` becomes optional. An app that installed every peer needs no change; an app that imports only some slices can now install only their peers. The datatable no longer imports the undeclared transitive `@mui/utils`.

### Patch Changes

- f6e319b: Documentation only: every slice README's Extension-point catalog links the new extension author guide (`docs/EXTENDING.md`); the email README no longer promises that a provider of `SmtpEmailProvider` in the app module replaces the transport (it does not reach the package's consumers; a transport registry is not supported yet); the AI READMEs say that a provider cannot be enabled from an app yet; the platform-db README documents `rlsPolicies` in `platform.lock` with the migration SQL for an app table protected by row-level security.
- fe73d7a: Documentation only: the overview READMEs list every shipped slice and subpath, and the stale "version 0.0.0" status lines are replaced.

## 0.1.0-next.3

## 0.1.0-next.2

### Minor Changes

- c91cf7b: Add the `@marinoscar/platform-db/seed` slice: `seedPlatform(prisma, input)` upserts the platform's roles, permissions, default grants, the `global` system settings row and the initial administrator's allowlist entry (never deleting, never overwriting an admin-edited value), with `platformSeedInputFrom` and `readSeedSnapshot` to build the input from the registries' committed catalogs.
- 9734a55: `platform db baseline`: adopt the package migration history in a database that already has its schema, without re-running a migration. Dry run by default; `--apply` maps the app's directories to the platform migrations (exact hash, comment-stripped hash, or a `--map` file), refuses on a failed `_prisma_migrations` row, a live schema difference no declared deviation explains, or a missing raw-SQL index, then writes `platform.lock` and marks the migrations that have no directory applied with `prisma migrate resolve --applied`. `--through` adopts a database that is behind. Adds `runBaseline`, `proposeMapping`, `planBaseline`, `renderReport` and `createBaselineDeps`.

### Patch Changes

- 2235f8a: `platform.lock` and `manifest.json` accept semantic versions with a prerelease or build suffix (`0.1.0-next.1`), so `platform db sync` at a prerelease package version writes a lock `parseLock` reads back. `compareVersions` orders versions by semver precedence (a prerelease is below its release, numeric identifiers compare numerically), and `nextPlatformVersion` gives a prerelease package the release it leads to. Adds `SEMVER_PATTERN`.

## 0.1.0-next.1

### Minor Changes

- 31c6b2a: Platform history v1: the base's 22 migrations ship in `migrations/` (`0001_initial` to `0022_add_retention_created_at_indexes`, byte-identical to the app copies) with a filled `manifest.json` (an entry may list the other slices it `touches`), and the raw-SQL index list becomes the exported `RAW_SQL_INDEXES` with a tripwire (`assertRawSqlIndexes`) that fails on an unlisted partial or expression index.

### Patch Changes

- 521f3d2: Schema comments name `@marinoscar/platform-api/core` as the home of the secret cipher (comments only; no model change).

## 0.1.0-next.0

### Minor Changes

- ebaabe2: Ship the base Prisma schema as slice fragments with `// @extensible` models and `extend model`, plus the `platform db compose [--check]` composer that generates an app's `prisma/schema/` folder.
- a66fef1: First pre-release of the platform packages: the six-package scaffold (build formats, boundary lint, pack check, TSDoc and generated API reference, single-instance peer dependencies) plus the first slices.

  - `@marinoscar/platform-api/core`: the typed registry primitive (`defineRegistry`, `Registry`, `RegistryError`, `RegistryFreezeService`, `withTemporaryEntries`).
  - `@marinoscar/platform-api/testing`: the conformance harness (`runPlatformConformance`, `conformanceSuites`) with the `cron-enqueue-only` suite.
  - `@marinoscar/platform-cli/core`: the CLI command and env-spec fragment registries.
  - `@marinoscar/platform-cli/telemetry`: the node span relay and the telemetry env-spec fragment.
  - `@marinoscar/platform-infra`: `infraFile()`, the `platform-infra` command (`sync` materialises fragments into an app) and the `telemetry` slice (collector and GreptimeDB compose fragments, collector config and overlay, typed manifest).
  - `@marinoscar/platform-contract`, `@marinoscar/platform-web` and `@marinoscar/platform-db` ship their package scaffold only; their slices follow in later releases.

- a630d75: Migration tooling: the `platform` bin gains `platform db sync` (byte-copy package migrations into the app's `prisma/migrations` under app-local timestamps and record them in `prisma/platform.lock`), `platform db check` (offline lock verification; `--database` also compares `_prisma_migrations` checksums), `platform db promote` (turn an app-generated migration into a package migration) and `platform db drift` (migration history vs schema through a shadow database, plus the raw-SQL index assertion). Adds the `PlatformLock` and manifest models, `planSync`, `applySync`, `checkLock`, `checkLedger`, `promote` and `raw-sql-indexes.json`.
