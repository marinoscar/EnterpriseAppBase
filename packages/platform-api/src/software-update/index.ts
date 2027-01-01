// `@marinoscar/platform-api/software-update`: the software update slice (epic
// #1228, story #1232): signed update requests dropped into a host spool, a
// reconciler that follows the host runner's progress, run history and the
// admin routes under /api/admin/software-update. Documented in ./README.md.
// Explicit named exports only.

export { SoftwareUpdateModule } from './software-update.module';
export { resolveSoftwareUpdateModuleOptions } from './options';
export type { ResolvedSoftwareUpdateModuleOptions, SoftwareUpdateImport, SoftwareUpdateModuleOptions } from './options';
export {
  MIN_RUNNER_SECRET_LENGTH,
  SOFTWARE_UPDATE_AUDIT,
  SOFTWARE_UPDATE_AUDIT_TARGET_TYPE,
  SOFTWARE_UPDATE_ERROR_CODES,
  SOFTWARE_UPDATE_JOB_TYPES,
  SOFTWARE_UPDATE_NOTIFICATION_EVENTS,
  SOFTWARE_UPDATE_OPTIONS,
  SOFTWARE_UPDATE_PREPARE_TYPE,
  SOFTWARE_UPDATE_RECONCILE_TYPE,
  SOFTWARE_UPDATE_SUBJECT_TYPE,
  UPDATE_RUNNER_SECRET_ENV,
  UPDATE_SPOOL_DIR_ENV,
} from './software-update.constants';
export type { SoftwareUpdateErrorCode } from './software-update.constants';
export { SOFTWARE_UPDATE_PERMISSIONS } from './software-update.permissions';
export type { SoftwareUpdatePermissionDeclaration } from './software-update.permissions';
export { SOFTWARE_UPDATE_BACKUP } from './ports';
export type { SoftwareUpdateBackup, SoftwareUpdateBackupAvailability, SoftwareUpdateBackupStarted } from './ports';
export {
  SoftwareUpdateActiveError,
  SoftwareUpdateVersionNotNewerError,
  SoftwareUpdateNotConfiguredError,
  SoftwareUpdateRunFinishedError,
  SoftwareUpdateRunNotFoundError,
  SoftwareUpdateRunnerNotInstalledError,
  registerSoftwareUpdateErrorCodes,
} from './software-update.errors';
export { signEnvelope, signPayload, verifyPayloadSignature } from './signing';
export {
  abandonRequestFile,
  cancelFilePath,
  eventsFilePath,
  readCheckResult,
  readEvents,
  readRunStatus,
  readRunnerInfo,
  type RunnerInfoRead,
  requestFilePath,
  spoolLayout,
  statusFilePath,
  writeCancelFile,
  writeRequestFile,
} from './spool';
export type { SpoolLayout } from './spool';
export { SoftwareUpdateService } from './software-update.service';
export type { SoftwareUpdateActor, SoftwareUpdateRunPage } from './software-update.service';
export { SoftwareUpdateReconciler } from './software-update-reconciler.service';
export { SoftwareUpdateRunStore, isFinalStatus } from './software-update-runs.store';
export type { SoftwareUpdateNotificationData } from './software-update-runs.store';
export { SoftwareUpdateSpool } from './software-update-spool.service';
export { toSoftwareUpdateRun } from './software-update-run.mapper';
export {
  SOFTWARE_UPDATE_NOTIFICATIONS,
  softwareUpdateFailedBrowserTemplate,
  softwareUpdateSucceededBrowserTemplate,
} from './notifications/software-update.notifications';
export { SoftwareUpdateController } from './software-update.controller';
export { SoftwareUpdatePrepareHandler } from './handlers/software-update-prepare.handler';
export { SoftwareUpdateReconcileHandler } from './handlers/software-update-reconcile.handler';
export { SoftwareUpdateReconcileTask } from './tasks/software-update-reconcile.task';
export type {
  SoftwareUpdateCheckStarted,
  SoftwareUpdateEventsQuery,
  SoftwareUpdateStarted,
} from './dto/software-update.dto';
export {
  SoftwareUpdateCheckStartedDto,
  SoftwareUpdateEventsQueryDto,
  SoftwareUpdateEventsResponseDto,
  SoftwareUpdateFormDto,
  SoftwareUpdateRunDto,
  SoftwareUpdateRunListQueryDto,
  SoftwareUpdateStartedDto,
  SoftwareUpdateStatusDto,
  StartSoftwareUpdateDto,
  SoftwareUpdateCheckRequestDto,
} from './dto/software-update.dto';
export type {
  SoftwareUpdatePrisma,
  SoftwareUpdateRunDelegate,
  SoftwareUpdateRunRow,
  SoftwareUpdateTx,
} from './data/software-update-db';
