// `@marinoscar/platform-web/software-update/headless`: the software update
// client, hooks and pure helpers (epic #1228, story #1233): the deployed
// version and the host runner, "Check for updates", starting and cancelling an
// update, following a run through the API's own restart, and the run history.
// No UI. Documented in ../README.md.

export { SOFTWARE_UPDATE_BASE_PATH, createSoftwareUpdateApi } from './client.js';
export type {
  SoftwareUpdateApi,
  SoftwareUpdateCheckStarted,
  SoftwareUpdateEventsQuery,
  SoftwareUpdateRunPage,
  SoftwareUpdateRunsQuery,
  StartSoftwareUpdateResponse,
} from './client.js';
export {
  SOFTWARE_UPDATE_RUN_ERROR_TEXT,
  SOFTWARE_UPDATE_STATUS_LABELS,
  SOFTWARE_UPDATE_STATUS_TONES,
  formatSoftwareUpdateDuration,
  isServerRestartingError,
  isSoftwareUpdateRunActive,
  shortSha,
  softwareUpdateErrorMessage,
  softwareUpdateLogLine,
  softwareUpdateProgress,
  softwareUpdateRefError,
  softwareUpdateRunDurationMs,
  softwareUpdateRunErrorText,
  softwareUpdateStatusLabel,
  softwareUpdateStatusTone,
  softwareUpdateSteps,
  softwareUpdateVersionError,
  softwareUpdateVersionText,
} from './format.js';
export type { SoftwareUpdateStepProgress, SoftwareUpdateTone } from './format.js';
export {
  SOFTWARE_UPDATE_CHECK_TIMEOUT_MS,
  SOFTWARE_UPDATE_LOG_LIMIT,
  SOFTWARE_UPDATE_MAX_BACKOFF_MS,
  SOFTWARE_UPDATE_POLL_INTERVAL_MS,
  SOFTWARE_UPDATE_VERSION_CHECK_POLL_MS,
  SOFTWARE_UPDATE_VERSION_CHECK_TIMEOUT_MS,
  useSoftwareUpdateActions,
  useSoftwareUpdateApi,
  useSoftwareUpdateCheck,
  useSoftwareUpdateForm,
  useSoftwareUpdateRunProgress,
  useSoftwareUpdateRuns,
  useSoftwareUpdateStatus,
} from './hooks.js';
export type {
  SoftwareUpdateActions,
  SoftwareUpdateCheckInput,
  SoftwareUpdateCheckState,
  SoftwareUpdateFormState,
  SoftwareUpdateRunProgress,
  SoftwareUpdateRunsState,
  SoftwareUpdateStatusState,
  UseSoftwareUpdateCheckOptions,
  UseSoftwareUpdateOptions,
  UseSoftwareUpdateRunProgressOptions,
} from './hooks.js';
