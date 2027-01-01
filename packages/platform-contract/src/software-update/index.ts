// `@marinoscar/platform-contract/software-update`: the software update slice's
// wire shapes (epic #1228, story #1229): the signed request the API drops into
// the host spool, the status and events the host runner writes back, and the
// admin routes under `/api/admin/software-update`. Documented in ./README.md.
// Explicit named exports only. constants.ts and release-version.ts are zod-free.

export {
  ACTIVE_SOFTWARE_UPDATE_RUN_STATUSES,
  canonicalJson,
  EVENTS_PAGE_MAX,
  isValidUpdateRef,
  RUNNER_EVENT_TYPES,
  RUNNER_HEARTBEAT_MS,
  RUNNER_LOG_LINE_MAX,
  RUNNER_LOST_AFTER_MS,
  RUNNER_PICKUP_TIMEOUT_MS,
  RUNNER_REQUEST_MAX_AGE_MS,
  RUNNER_RETAINED_RUNS,
  RUNNER_RUN_STATES,
  SOFTWARE_UPDATE_CONFIRMATION,
  SOFTWARE_UPDATE_RUN_STATUSES,
  STEP_STATES,
  UPDATE_CLI_ONLY_OPTIONS,
  UPDATE_FORM_OPTION_IDS,
  UPDATE_FORM_OPTIONS,
  UPDATE_REF_PATTERN,
  UPDATE_STEPS,
} from './constants.js';
export type {
  RunnerEventType,
  RunnerRunState,
  SoftwareUpdateEnum,
  SoftwareUpdateRunStatus,
  StepState,
  UpdateFormOption,
  UpdateFormOptionId,
  UpdateStepInfo,
} from './constants.js';

export {
  compareReleaseVersions,
  isReleaseVersion,
  nextReleaseVersion,
  releaseBumpFor,
  releaseVersionFloor,
  releaseVersionProblem,
} from './release-version.js';
export type { ReleaseBump } from './release-version.js';

export {
  checkResultSchema,
  runnerEventSchema,
  runnerInfoSchema,
  runnerRequestEnvelopeSchema,
  runnerRequestPayloadSchema,
  runnerRunStatusSchema,
  runnerStepSchema,
  softwareUpdateCheckRequestSchema,
  softwareUpdateEventsResponseSchema,
  softwareUpdateFormSchema,
  softwareUpdateRunListQuerySchema,
  softwareUpdateRunSchema,
  softwareUpdateStatusSchema,
  startSoftwareUpdateRequestSchema,
  updateOptionsSchema,
} from './schemas.js';
export type {
  BackupAvailability,
  CheckResult,
  DeployedInfo,
  DeployedRevision,
  RemoteRevision,
  RollbackPlan,
  RunnerState,
  RunnerUpdateResult,
  UpdateFormDefaults,
  RunnerCheckRequest,
  RunnerEvent,
  RunnerInfo,
  RunnerRequestEnvelope,
  RunnerRequestPayload,
  RunnerRequester,
  RunnerRunStatus,
  RunnerStep,
  RunnerUpdateRequest,
  SoftwareUpdateCheckRequest,
  SoftwareUpdateError,
  SoftwareUpdateEventsResponse,
  SoftwareUpdateForm,
  SoftwareUpdateRun,
  SoftwareUpdateRunListQuery,
  SoftwareUpdateRunListQueryInput,
  StartSoftwareUpdateInput,
  SoftwareUpdateStatus,
  StartSoftwareUpdateRequest,
  UpdateOptionsInput,
} from './schemas.js';
