// =============================================================================
// Software update constants (epic #1228, story #1232)
// =============================================================================

import { IDENTITY_ROLE_IDS } from '../identity/index';
import { SOFTWARE_UPDATE_PERMISSIONS } from './software-update.permissions';

/**
 * Injection token of the resolved options.
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_OPTIONS: unique symbol = Symbol.for('@marinoscar/platform/software-update/OPTIONS');

/**
 * The permission ids the slice's routes enforce.
 *
 * @internal
 * @stability experimental
 */
export const PERMISSIONS = Object.freeze({
  SOFTWARE_UPDATE_READ: SOFTWARE_UPDATE_PERMISSIONS.SOFTWARE_UPDATE_READ.id,
  SOFTWARE_UPDATE_WRITE: SOFTWARE_UPDATE_PERMISSIONS.SOFTWARE_UPDATE_WRITE.id,
} as const);

/**
 * The identity slice's role ids.
 *
 * @internal
 * @stability experimental
 */
export const ROLES = IDENTITY_ROLE_IDS;

/**
 * The job types the slice registers. PERMANENT once jobs of a type exist
 * (`apps/api/test/jobs/job-type-snapshot.spec.ts` pins them).
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_JOB_TYPES = Object.freeze({
  /** Optional backup, then the signed request into the spool. Server-only. */
  PREPARE: 'software_update.prepare',
  /** Reconciles active runs with the spool. Housekeeping; server-only. */
  RECONCILE: 'software_update.reconcile',
} as const);

/** The `software_update.prepare` job type. @stability experimental */
export const SOFTWARE_UPDATE_PREPARE_TYPE = SOFTWARE_UPDATE_JOB_TYPES.PREPARE;

/** The `software_update.reconcile` job type. @stability experimental */
export const SOFTWARE_UPDATE_RECONCILE_TYPE = SOFTWARE_UPDATE_JOB_TYPES.RECONCILE;

/** `jobs.subject_type` of a prepare job (`subject_id` is the run id). @stability experimental */
export const SOFTWARE_UPDATE_SUBJECT_TYPE = 'software_update_run';

/**
 * The `audit_events.action` values the slice writes. `<area>:<verb>`.
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_AUDIT = Object.freeze({
  /** A run was started. */
  START: 'software_update:start',
  /** A run was cancelled. */
  CANCEL: 'software_update:cancel',
  /** A check for a newer release was requested. */
  CHECK: 'software_update:check',
} as const);

/** The `audit_events.target_type` of all three actions. @stability experimental */
export const SOFTWARE_UPDATE_AUDIT_TARGET_TYPE = 'software_update_run';

/**
 * The closed set of error codes the slice answers with (`{ code, message }`).
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_ERROR_CODES = Object.freeze({
  /** 409: an update is already queued or running. */
  ACTIVE: 'SOFTWARE_UPDATE_ACTIVE',
  /** 400: the requested release version is not above the deployed or remote one. */
  VERSION_NOT_NEWER: 'SOFTWARE_UPDATE_VERSION_NOT_NEWER',
  /** 409: the spool directory or the shared secret is missing in the API's environment. */
  NOT_CONFIGURED: 'NOT_CONFIGURED',
  /** 409: the host runner is not installed (no `runner.json`). */
  RUNNER_NOT_INSTALLED: 'RUNNER_NOT_INSTALLED',
  /** 404: no such run. */
  RUN_NOT_FOUND: 'SOFTWARE_UPDATE_RUN_NOT_FOUND',
  /** 409: the run has already finished. */
  RUN_FINISHED: 'SOFTWARE_UPDATE_RUN_FINISHED',
  /** Recorded on a run: the pre-update backup failed. */
  BACKUP_FAILED: 'BACKUP_FAILED',
  /** Recorded on a run: a backup was asked for and none can be taken. */
  BACKUP_UNAVAILABLE: 'BACKUP_UNAVAILABLE',
  /** Recorded on a run: the runner never picked the request up. */
  RUNNER_DID_NOT_PICK_UP: 'RUNNER_DID_NOT_PICK_UP',
  /** Recorded on a run: the runner stopped heartbeating. */
  RUNNER_LOST: 'RUNNER_LOST',
  /** Recorded on a run: the request could not be written to the spool. */
  SPOOL_WRITE_FAILED: 'SPOOL_WRITE_FAILED',
  /** Recorded on a run: the update was cancelled before hand-off. */
  CANCELLED: 'CANCELLED',
  /** Recorded on a run: the prepare job crashed. */
  PREPARE_FAILED: 'PREPARE_FAILED',
} as const);

/** One of {@link SOFTWARE_UPDATE_ERROR_CODES}. @stability experimental */
export type SoftwareUpdateErrorCode = (typeof SOFTWARE_UPDATE_ERROR_CODES)[keyof typeof SOFTWARE_UPDATE_ERROR_CODES];

/**
 * The notification event keys the slice raises. Persisted: never rename one.
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_NOTIFICATION_EVENTS = Object.freeze({
  /** An update finished and the application is on the new version. */
  SUCCEEDED: 'software_update.succeeded',
  /** An update failed, was cancelled or was lost. */
  FAILED: 'software_update.failed',
} as const);

/** Interval between polls of the backup port, milliseconds. @internal */
export const BACKUP_POLL_MS = 5_000;

/** Environment variable naming the spool directory. Deployment wiring written by the CLI. @stability experimental */
export const UPDATE_SPOOL_DIR_ENV = 'UPDATE_SPOOL_DIR';

/** Environment variable holding the shared HMAC secret. Deployment wiring written by the CLI. @stability experimental */
export const UPDATE_RUNNER_SECRET_ENV = 'UPDATE_RUNNER_SECRET';

/** The least the shared secret may be (the CLI generates 64 hex characters). @stability experimental */
export const MIN_RUNNER_SECRET_LENGTH = 32;
