// `@marinoscar/platform-api/db-backup`: the database backup and restore slice
// (issue #740, PP-8.7; engine #280-#288, epic #254; node offload #350-#353,
// epic #345; row-level security #725; deployment mode #685). The streaming
// `pg_dump` into object storage, the schedule and retention, the restore
// (pre-flight, swap, rollback) and its carry-over registry, the four job
// types, the `/api/admin/db-backup` routes, the job-scoped database role
// broker and three Doctor checks. Documented in ./README.md. Explicit named
// exports only; anything not listed here is internal.

// ---- the module and its options (rung 1) -----------------------------------------------
export { DbBackupModule } from './db-backup.module';
export {
  DB_BACKUP_OPTIONS,
  DEFAULT_DB_BACKUP_APP_NAME,
  defaultAppVersion,
  resolveDbBackupModuleOptions,
  resolveRestoreEnabled,
} from './options';
/** @stability experimental */
export type { DbBackupModuleOptions, ResolvedDbBackupModuleOptions } from './options';
export { DbBackupRestoreGate, restoreGateFor } from './restore-gate';

// ---- the backup target port (PP-14.12) ----------------------------------------------------
export {
  DB_BACKUP_MIRROR_TARGETS,
  DB_BACKUP_TARGET,
  StorageProviderBackupTarget,
  assertBackupTarget,
  isStorageBackedTarget,
  recordedLocationOf,
} from './backup-target';
/** @stability experimental */
export type {
  BackupObjectLocation,
  BackupSignedUrlOptions,
  BackupSink,
  BackupTarget,
  BackupTargetObject,
  BackupWriteMeta,
} from './backup-target';

// ---- the restore gate registry (PP-14.12) --------------------------------------------------
export {
  RESTORE_GATE_TIMEOUT_MS,
  evaluateRestoreGate,
  evaluateRestoreGates,
  registerRestoreGate,
  restoreGateRegistry,
} from './restore-gate.registry';
/** @stability experimental */
export type {
  RestoreClusterFacts,
  RestoreGateContext,
  RestoreGateDefinition,
  RestoreGateKind,
  RestoreGateOutcome,
  RestoreGateResult,
  RestoreGateRun,
  RestoreGateSettings,
  RestoreGateVerdict,
  RestorePreflightFacts,
} from './restore-gate.registry';
// Importing this registers the eight built-in gates (they register through the same function an app uses).
export { BUILTIN_RESTORE_GATES } from './restore-gates.builtin';

// ---- the events a settled run and restore raise (PP-14.12) ----------------------------------
export {
  DB_BACKUP_RESTORE_COMPLETED_EVENT,
  DB_BACKUP_RUN_COMPLETED_EVENT,
  DbBackupEvents,
} from './db-backup-events';
/** @stability experimental */
export type { DbBackupRestoreCompletedEvent, DbBackupRunCompletedEvent } from './db-backup-events';

// ---- the cron schedule (PP-14.12) ------------------------------------------------------------
export {
  CronIntervalTooShortError,
  InvalidCronExpressionError,
  assertBackupCron,
  minimumCronIntervalMinutes,
  parseBackupCron,
} from './schedule.util';
/** @stability experimental */
export type { BackupCronSchedule } from './schedule.util';

// ---- host ports (rung 3) ---------------------------------------------------------------
export {
  DB_BACKUP_DEPLOYMENT_MODE,
  DB_BACKUP_MAINTENANCE,
  DB_BACKUP_METRICS,
  DB_BACKUP_NOTIFIER,
  DB_BACKUP_SYSTEM_DATA,
  NOOP_DB_BACKUP_METRICS,
} from './ports';
/** @stability experimental */
export type {
  DbBackupDeploymentMode,
  DbBackupMaintenance,
  DbBackupMaintenanceOverride,
  DbBackupMetrics,
  DbBackupNotifier,
  DbBackupNotifyOptions,
  DbBackupSystemData,
  DbBackupSystemTx,
} from './ports';

// ---- the restore carry-over registry (rung 2) -------------------------------------------
export { registerRestoreCarryOver, registerRestoreCarryOvers, restoreCarryOverRegistry } from './carry-over.registry';
/** @stability experimental */
export type { RestoreCarryOver } from './carry-over.registry';

// ---- data -------------------------------------------------------------------------------
export { DatabaseBackupStatus, DatabaseBackupTrigger } from './data/db-backup-db';
/** @stability experimental */
export type {
  DatabaseBackupRun,
  DatabaseBackupRunCreateData,
  DatabaseBackupRunDelegate,
  DatabaseBackupRunUpdateData,
  DatabaseBackupRunWhere,
  DbBackupAuditRow,
  DbBackupPrisma,
  DbBackupTx,
  DbBackupUserRow,
} from './data/db-backup-db';

// ---- registrations the app makes ----------------------------------------------------------
export { DB_BACKUP_PERMISSIONS } from './db-backup.permissions';
/** @stability experimental */
export type { DbBackupPermissionDeclaration } from './db-backup.permissions';
export { DATABASE_BACKUP_SYSTEM_SETTINGS, mergeDatabaseBackupSettings, resolveBackupRetention } from './db-backup.system-settings';
/** @stability experimental */
export type { ResolvedBackupRetention } from './db-backup.system-settings';
export { DATABASE_BACKUPS_KEY_PREFIX, DB_BACKUP_KEY_PREFIX, registerDbBackupKeyPrefix } from './db-backup-key-prefix';
export {
  DB_BACKUP_APP_METRICS,
  DB_BACKUP_EMAIL_TEMPLATES,
  DB_BACKUP_NOTIFICATION_EVENTS,
  DB_BACKUP_JOB_TYPES,
} from './db-backup.registrations';
/** @stability experimental */
export type { DbBackupAppMetricDef } from './db-backup.registrations';

// ---- the services an app may drive ----------------------------------------------------
export { DbBackupSoftwareUpdateBackup } from './software-update-backup.binding';
export type {
  SoftwareUpdateBackupAvailability as DbBackupSoftwareUpdateAvailability,
  SoftwareUpdateBackupStarted as DbBackupSoftwareUpdateStarted,
} from './software-update-backup.binding';
export { DatabaseBackupRunnerService, BACKUP_JOB_TYPE } from './db-backup-runner.service';
/** @stability experimental */
export type { CancelBackupResult, QueuedBackup, StartBackupInput } from './db-backup-runner.service';
export { DatabaseBackupRetentionService } from './db-backup-retention.service';
/** @stability experimental */
export type { BackupPruneResult } from './db-backup-retention.service';
export { DB_RESTORE_RUN_TYPE } from './database-restore.service';
export { DB_BACKUP_SWEEP_TYPE } from './handlers/db-backup-sweep.handler';
export { DB_RESTORE_OLD_DB_DROP_TYPE } from './handlers/db-restore-old-db-drop.handler';

// ---- errors ----------------------------------------------------------------------------
export {
  DatabaseBackupAlreadyRunningError,
  DatabaseBackupCancelledError,
  DatabaseBackupClientVersionError,
  DatabaseBackupStorageProviderError,
  DatabaseBackupVerificationError,
  DatabaseRestoreArchiveError,
  DatabaseRestoreDisabledError,
  DatabaseRestoreNotAllowedError,
  DatabaseRestoreRunNotFoundError,
  DatabaseRestoreSwapError,
  DatabaseRestoreVerificationError,
} from './db-backup.errors';

// ---- the row-level-security pair of every dump and restore (#725) -------------------------
export { RLS_BYPASS_PGOPTIONS, rlsBypassEnv } from './pg-dump.util';
