// =============================================================================
// The software update slice's wire shapes (epic #1228, story #1229)
// =============================================================================
//
// Three families: the spool files (signed request, status, events, check and
// runner info), the admin routes' bodies and responses, and the strict
// `options` object both share. Dates are ISO 8601 strings. No schema carries a
// secret: the signature is an HMAC over the canonical payload, and the key
// never leaves the deployment's `.env`.
// =============================================================================

import { z } from 'zod';

import {
  RUNNER_EVENT_TYPES,
  RUNNER_RUN_STATES,
  SOFTWARE_UPDATE_CONFIRMATION,
  SOFTWARE_UPDATE_RUN_STATUSES,
  STEP_STATES,
  UPDATE_REF_PATTERN,
  isValidUpdateRef,
  type RunnerEventType,
  type RunnerRunState,
  type SoftwareUpdateRunStatus,
  type StepState,
  type UpdateFormOption,
  type UpdateStepInfo,
} from './constants.js';
import { isReleaseVersion } from './release-version.js';

const iso = z.iso.datetime({ offset: true });
const refSchema = z
  .string()
  .regex(UPDATE_REF_PATTERN)
  .refine(isValidUpdateRef, { message: 'Not a safe git ref' });
/** MAJOR.MINOR.PATCH: the CLI refuses a suffix, so a request never carries one. */
const semver = z.string().refine(isReleaseVersion, { message: 'Use three numbers, such as 1.4.0' });

/**
 * The options the form may set: every `UPDATE_FORM_OPTIONS` id, optional.
 * Strict: any other key (a CLI-only option) is rejected.
 *
 * @stability stable
 */
export const updateOptionsSchema = z.strictObject({
  /** `--force`: rebuild even when the revision has not moved. */
  force: z.boolean().optional(),
  /** `--no-cache`: build images without the layer cache. */
  noCache: z.boolean().optional(),
  /** `--skip-seed`: do not re-run the seed. */
  skipSeed: z.boolean().optional(),
  /** `--skip-proxy`: leave the vhost and certificate alone. */
  skipProxy: z.boolean().optional(),
  /** `--maintenance`: serve a maintenance page during the risky part. */
  maintenance: z.boolean().optional(),
  /** `--create-database`: create the database when it is missing. */
  createDatabase: z.boolean().optional(),
  /** `--skip-renewal`: do not schedule certificate renewal. */
  skipRenewal: z.boolean().optional(),
  /** `--skip-oauth-check`: skip the OAuth sign-in smoke. */
  skipOAuthCheck: z.boolean().optional(),
});

/**
 * The options object of an update request.
 *
 * @stability stable
 */
export type UpdateOptionsInput = z.infer<typeof updateOptionsSchema>;

/**
 * Who asked for a run.
 *
 * @stability stable
 */
export interface RunnerRequester {
  /** The user id. */
  userId: string;
  /** How the caller authenticated. */
  credentialKind: 'session' | 'pat' | 'oauth';
}

/**
 * The update half of a request payload.
 *
 * @stability stable
 */
export interface RunnerUpdateRequest {
  /** The git ref to move to; absent keeps the tracked ref. */
  ref?: string | undefined;
  /** The release version to deploy. */
  appVersion?: string | undefined;
  /** Deploy the current version unchanged. */
  noVersionBump?: boolean | undefined;
  /** The options the form may set. */
  options: UpdateOptionsInput;
}

/**
 * The check half of a request payload.
 *
 * @stability stable
 */
export interface RunnerCheckRequest {
  /** The git ref to look at; absent looks at the tracked ref. */
  ref?: string | undefined;
}

/**
 * The signed part of a spool request.
 *
 * @stability stable
 */
export interface RunnerRequestPayload {
  /** The payload version. */
  v: 1;
  /** What to do. */
  kind: 'update' | 'check';
  /** The run id; the spool folder is named after it. */
  runId: string;
  /** When the API issued the request. */
  issuedAt: string;
  /** Who asked. */
  requestedBy: RunnerRequester;
  /** Required when `kind` is `update`. */
  update?: RunnerUpdateRequest | undefined;
  /**
   * Only for `check`, and only sent when there is something in it: a runner
   * from before it was added rejects the key.
   */
  check?: RunnerCheckRequest | undefined;
}

/**
 * The signed part of a spool request. Strict: an unknown key is rejected.
 *
 * @stability stable
 */
export const runnerRequestPayloadSchema: z.ZodType<RunnerRequestPayload> = z
  .strictObject({
    v: z.literal(1),
    kind: z.enum(['update', 'check']),
    runId: z.uuid(),
    issuedAt: iso,
    requestedBy: z.strictObject({
      userId: z.string().min(1),
      credentialKind: z.enum(['session', 'pat', 'oauth']),
    }),
    update: z
      .strictObject({
        ref: refSchema.optional(),
        appVersion: semver.optional(),
        noVersionBump: z.boolean().optional(),
        options: updateOptionsSchema,
      })
      .optional(),
    check: z.strictObject({ ref: refSchema.optional() }).optional(),
  })
  .refine((payload) => payload.kind !== 'update' || payload.update !== undefined, {
    message: 'update is required when kind is update',
    path: ['update'],
  });

/**
 * The file `requests/<runId>.json`.
 *
 * @stability stable
 */
export interface RunnerRequestEnvelope {
  /** The signed payload. */
  payload: RunnerRequestPayload;
  /** HMAC-SHA256 over `canonicalJson(payload)`, as 64 hex characters. */
  sig: string;
}

/**
 * The file `requests/<runId>.json`: the payload and its signature.
 *
 * @stability stable
 */
export const runnerRequestEnvelopeSchema: z.ZodType<RunnerRequestEnvelope> = z.strictObject({
  payload: runnerRequestPayloadSchema,
  sig: z.string().regex(/^[0-9a-f]{64}$/),
});

/**
 * One step of a run, with its state.
 *
 * @stability stable
 */
export interface RunnerStep {
  /** The step id. */
  id: string;
  /** The human title. */
  title: string;
  /** Where the step is. */
  state: StepState;
  /** When it started. */
  startedAt?: string | undefined;
  /** When it finished. */
  finishedAt?: string | undefined;
  /** How long it ran. */
  durationMs?: number | undefined;
  /** Why it was skipped, or what failed. */
  detail?: string | undefined;
}

/**
 * One step as the runner and the API report it.
 *
 * @stability stable
 */
export const runnerStepSchema: z.ZodType<RunnerStep> = z.object({
  id: z.string(),
  title: z.string(),
  state: z.enum(STEP_STATES),
  startedAt: iso.optional(),
  finishedAt: iso.optional(),
  durationMs: z.number().int().nonnegative().optional(),
  detail: z.string().optional(),
});

/**
 * What a succeeded update did.
 *
 * @stability stable
 */
export interface RunnerUpdateResult {
  /** False when the revision had not moved. */
  changed: boolean;
  /** The commit before the update. */
  previousSha?: string | undefined;
  /** The commit deployed. */
  commitSha: string;
  /** How long the run took. */
  durationMs: number;
}

/**
 * How to go back to the previous revision.
 *
 * @stability stable
 */
export interface RollbackPlan {
  /** The ref (a commit sha) to deploy. */
  ref: string;
  /** Rebuild even though nothing moved. */
  force: boolean;
}

/**
 * What a deployment runs.
 *
 * @stability stable
 */
export interface DeployedRevision {
  /** The ref. */
  ref?: string | undefined;
  /** The commit. */
  sha?: string | undefined;
  /** The release version. */
  version?: string | undefined;
}

/**
 * What the remote has.
 *
 * @stability stable
 */
export interface RemoteRevision {
  /** The tracked ref. */
  ref: string;
  /** Its commit. */
  sha: string;
  /** Commits the deployment is behind. */
  commitsBehind: number;
  /** The newest tags. */
  latestTags: string[];
  /** The version in that commit's manifests; absent from an older runner. */
  version?: string | undefined;
}

/**
 * The host runner's installation state.
 *
 * @stability stable
 */
export interface RunnerState {
  /** Whether it is installed. */
  installed: boolean;
  /** Its `runner.json`. */
  info?: RunnerInfo | undefined;
  /** Why it is not usable. */
  problem?: string | undefined;
}

/**
 * What the deployment records about itself.
 *
 * @stability stable
 */
export interface DeployedInfo {
  /** The release version. */
  version?: string | undefined;
  /** The commit. */
  commitSha?: string | undefined;
  /** The ref. */
  ref?: string | undefined;
  /** When it was deployed. */
  deployedAt?: string | undefined;
}

/**
 * Whether a backup can be taken first.
 *
 * @stability stable
 */
export interface BackupAvailability {
  /** True when one can. */
  available: boolean;
  /** Why not. */
  reason?: string | undefined;
}

/**
 * Values the form is prefilled with.
 *
 * @stability stable
 */
export interface UpdateFormDefaults {
  /** The ref. */
  ref?: string | undefined;
  /** The release version. */
  appVersion?: string | undefined;
  /** Whether to back up first. */
  backupFirst: boolean;
}

/**
 * A stable code and a redacted message.
 *
 * @stability stable
 */
export interface SoftwareUpdateError {
  /** The machine-readable code. */
  code: string;
  /** The redacted message. */
  message: string;
}

const errorSchema: z.ZodType<SoftwareUpdateError> = z.object({ code: z.string(), message: z.string() });

/**
 * The runner's `runs/<runId>/status.json`.
 *
 * @stability stable
 */
export interface RunnerRunStatus {
  /** The document version. */
  v: 1;
  /** The run id. */
  runId: string;
  /** What the run does. */
  kind: 'update' | 'check';
  /** Where the run is. */
  state: RunnerRunState;
  /** When the runner started it. */
  startedAt: string;
  /** The last time the runner rewrote this file. */
  heartbeatAt: string;
  /** When it finished. */
  finishedAt?: string | undefined;
  /** The CLI's name. */
  cliName: string;
  /** The CLI's version. */
  cliVersion: string;
  /** Every step of the pipeline, in order. */
  steps: RunnerStep[];
  /** The step running now. */
  currentStepId?: string | undefined;
  /** The latest progress line. */
  progress?: string | undefined;
  /** The `seq` of the last event written. */
  eventSeq: number;
  /** Where the CLI's own journal is. */
  journalPath?: string | undefined;
  /** What a succeeded update did. */
  result?: RunnerUpdateResult | undefined;
  /** Why the run failed or was rejected. */
  error?: SoftwareUpdateError | undefined;
  /** How to go back to the previous revision. */
  rollback?: RollbackPlan | undefined;
}

/**
 * The runner's `runs/<runId>/status.json`.
 *
 * @stability stable
 */
export const runnerRunStatusSchema: z.ZodType<RunnerRunStatus> = z.object({
  v: z.literal(1),
  runId: z.uuid(),
  kind: z.enum(['update', 'check']),
  state: z.enum(RUNNER_RUN_STATES),
  startedAt: iso,
  heartbeatAt: iso,
  finishedAt: iso.optional(),
  cliName: z.string(),
  cliVersion: z.string(),
  steps: z.array(runnerStepSchema),
  currentStepId: z.string().optional(),
  progress: z.string().optional(),
  eventSeq: z.number().int().nonnegative(),
  journalPath: z.string().optional(),
  result: z
    .object({
      changed: z.boolean(),
      previousSha: z.string().optional(),
      commitSha: z.string(),
      durationMs: z.number().int().nonnegative(),
    })
    .optional(),
  error: errorSchema.optional(),
  rollback: z.object({ ref: z.string(), force: z.literal(true) }).optional(),
});

/**
 * One line of `events.jsonl`.
 *
 * @stability stable
 */
export interface RunnerEvent {
  /** The event's position in the run, from 1. */
  seq: number;
  /** When it happened. */
  ts: string;
  /** What kind of event. */
  type: RunnerEventType;
  /** The step it belongs to. */
  stepId?: string | undefined;
  /** The step's title. */
  title?: string | undefined;
  /** The log or progress text, redacted and clipped. */
  message?: string | undefined;
  /** How a step finished. */
  outcome?: 'ok' | 'skipped' | 'failed' | undefined;
  /** How long the step ran. */
  durationMs?: number | undefined;
  /** The run state for a `state` event. */
  state?: string | undefined;
}

/**
 * One line of `events.jsonl`.
 *
 * @stability stable
 */
export const runnerEventSchema: z.ZodType<RunnerEvent> = z.object({
  seq: z.number().int().nonnegative(),
  ts: iso,
  type: z.enum(RUNNER_EVENT_TYPES),
  stepId: z.string().optional(),
  title: z.string().optional(),
  message: z.string().optional(),
  outcome: z.enum(['ok', 'skipped', 'failed']).optional(),
  durationMs: z.number().int().nonnegative().optional(),
  state: z.string().optional(),
});

/**
 * The runner's `check.json`: what is deployed and what the remote has.
 *
 * @stability stable
 */
export interface CheckResult {
  /** The document version. */
  v: 1;
  /** The check request's run id. */
  runId: string;
  /** When the check ran. */
  checkedAt: string;
  /** False when the check could not complete. */
  ok: boolean;
  /** Why it could not. */
  error?: SoftwareUpdateError | undefined;
  /** What the deployment runs now. */
  deployed: DeployedRevision;
  /** What the remote has. */
  remote?: RemoteRevision | undefined;
  /** The version an automatic bump would choose. */
  suggestedVersion?: string | undefined;
  /**
   * What a new version must be above: the higher of the deployed and the remote
   * version. Absent from an older runner, whose `suggestedVersion` can be stale.
   */
  versionFloor?: string | undefined;
}

/**
 * The runner's `check.json`.
 *
 * @stability stable
 */
export const checkResultSchema: z.ZodType<CheckResult> = z.object({
  v: z.literal(1),
  runId: z.uuid(),
  checkedAt: iso,
  ok: z.boolean(),
  error: errorSchema.optional(),
  deployed: z.object({
    ref: z.string().optional(),
    sha: z.string().optional(),
    version: z.string().optional(),
  }),
  remote: z
    .object({
      ref: z.string(),
      sha: z.string(),
      commitsBehind: z.number().int().nonnegative(),
      latestTags: z.array(z.string()),
      version: z.string().optional(),
    })
    .optional(),
  suggestedVersion: z.string().optional(),
  versionFloor: z.string().optional(),
});

/**
 * The runner's `runner.json`, written by `deploy runner install`.
 *
 * @stability stable
 */
export interface RunnerInfo {
  /** The document version. */
  v: 1;
  /** The CLI's name. */
  cliName: string;
  /** The CLI's version. */
  cliVersion: string;
  /** The CLI entry the unit runs. */
  cliPath: string;
  /** The Node binary the unit runs. */
  nodePath: string;
  /** The deployment root. */
  deployRoot: string;
  /** The systemd unit name, without suffix. */
  unitName: string;
  /** When the runner was installed. */
  installedAt: string;
  /** The account the unit runs as; absent in a `runner.json` written before it was recorded (root). */
  user?: string | undefined;
}

/**
 * The runner's `runner.json`.
 *
 * @stability stable
 */
export const runnerInfoSchema: z.ZodType<RunnerInfo> = z.object({
  v: z.literal(1),
  cliName: z.string(),
  cliVersion: z.string(),
  cliPath: z.string(),
  nodePath: z.string(),
  deployRoot: z.string(),
  unitName: z.string(),
  installedAt: iso,
  user: z.string().optional(),
});

/**
 * `POST /api/admin/software-update/check` body.
 *
 * @stability stable
 */
export interface SoftwareUpdateCheckRequest {
  /** The git ref to look at; absent looks at the tracked ref. */
  ref?: string | undefined;
}

/**
 * `POST /api/admin/software-update/check` body; an empty body is allowed.
 *
 * @stability stable
 */
export const softwareUpdateCheckRequestSchema: z.ZodType<SoftwareUpdateCheckRequest> = z.strictObject({
  ref: refSchema.optional(),
});

/**
 * The parsed start body.
 *
 * @stability stable
 */
export interface StartSoftwareUpdateRequest {
  /** The typed confirmation word. */
  confirmation: typeof SOFTWARE_UPDATE_CONFIRMATION;
  /** The git ref to move to. */
  ref?: string | undefined;
  /** The release version to deploy. */
  appVersion?: string | undefined;
  /** Deploy the current version unchanged. */
  noVersionBump?: boolean | undefined;
  /** The form options. */
  options?: UpdateOptionsInput | undefined;
  /** Take a database backup first. */
  backupFirst: boolean;
}

/**
 * The start body as a client sends it: `backupFirst` may be omitted.
 *
 * @stability stable
 */
export interface StartSoftwareUpdateInput extends Omit<StartSoftwareUpdateRequest, 'backupFirst'> {
  /** Take a database backup first; defaults to true. */
  backupFirst?: boolean | undefined;
}

/**
 * `POST /api/admin/software-update/runs` body. `appVersion` and
 * `noVersionBump` are mutually exclusive.
 *
 * @stability stable
 */
export const startSoftwareUpdateRequestSchema: z.ZodType<StartSoftwareUpdateRequest, StartSoftwareUpdateInput> = z
  .strictObject({
    confirmation: z.literal(SOFTWARE_UPDATE_CONFIRMATION),
    ref: refSchema.optional(),
    appVersion: semver.optional(),
    noVersionBump: z.boolean().optional(),
    options: updateOptionsSchema.optional(),
    backupFirst: z.boolean().default(true),
  })
  .refine((body) => !(body.appVersion !== undefined && body.noVersionBump === true), {
    message: 'appVersion and noVersionBump are mutually exclusive',
    path: ['appVersion'],
  });

/**
 * A run as the API returns it.
 *
 * @stability stable
 */
export interface SoftwareUpdateRun {
  /** The run id. */
  id: string;
  /** The run's status. */
  status: SoftwareUpdateRunStatus;
  /** A finer-grained phase label. */
  phase?: string | undefined;
  /** Who started it; null once the user is deleted. */
  requestedById: string | null;
  /** How they authenticated. */
  credentialKind: 'session' | 'pat' | 'oauth';
  /** The requested ref. */
  ref?: string | undefined;
  /** The requested release version. */
  appVersion?: string | undefined;
  /** Whether the version was left unchanged. */
  noVersionBump: boolean;
  /** The options chosen. */
  options: UpdateOptionsInput;
  /** Whether a backup was requested first. */
  backupFirst: boolean;
  /** The backup run taken first. */
  backupRunId?: string | undefined;
  /** The version before the update. */
  fromVersion?: string | undefined;
  /** The commit before the update. */
  fromSha?: string | undefined;
  /** The version after the update. */
  toVersion?: string | undefined;
  /** The commit after the update. */
  toSha?: string | undefined;
  /** Whether the update changed anything. */
  changed?: boolean | undefined;
  /** The steps, with their states. */
  steps: RunnerStep[];
  /** The step running now. */
  currentStepId?: string | undefined;
  /** The latest progress line. */
  progress?: string | undefined;
  /** Why the run failed. */
  lastError?: SoftwareUpdateError | undefined;
  /** How to go back. */
  rollback?: RollbackPlan | undefined;
  /** Where the CLI's journal is on the host. */
  journalPath?: string | undefined;
  /** When the run was created. */
  createdAt: string;
  /** When the request was written to the spool. */
  handedOffAt?: string | undefined;
  /** When the runner started it. */
  startedAt?: string | undefined;
  /** When it ended. */
  finishedAt?: string | undefined;
  /** The runner's last heartbeat. */
  heartbeatAt?: string | undefined;
}

/**
 * A run as the API returns it.
 *
 * @stability stable
 */
export const softwareUpdateRunSchema: z.ZodType<SoftwareUpdateRun> = z.object({
  id: z.uuid(),
  status: z.enum(SOFTWARE_UPDATE_RUN_STATUSES),
  phase: z.string().optional(),
  requestedById: z.string().nullable(),
  credentialKind: z.enum(['session', 'pat', 'oauth']),
  ref: z.string().optional(),
  appVersion: z.string().optional(),
  noVersionBump: z.boolean(),
  options: updateOptionsSchema,
  backupFirst: z.boolean(),
  backupRunId: z.string().optional(),
  fromVersion: z.string().optional(),
  fromSha: z.string().optional(),
  toVersion: z.string().optional(),
  toSha: z.string().optional(),
  changed: z.boolean().optional(),
  steps: z.array(runnerStepSchema),
  currentStepId: z.string().optional(),
  progress: z.string().optional(),
  lastError: errorSchema.optional(),
  rollback: z.object({ ref: z.string(), force: z.boolean() }).optional(),
  journalPath: z.string().optional(),
  createdAt: iso,
  handedOffAt: iso.optional(),
  startedAt: iso.optional(),
  finishedAt: iso.optional(),
  heartbeatAt: iso.optional(),
});

/**
 * `GET .../runs/:id/events` response.
 *
 * @stability stable
 */
export interface SoftwareUpdateEventsResponse {
  /** The events after the cursor. */
  events: RunnerEvent[];
  /** The `after` value for the next call. */
  nextAfter: number;
  /** True once the run has ended and every event was returned. */
  done: boolean;
}

/**
 * `GET .../runs/:id/events` response.
 *
 * @stability stable
 */
export const softwareUpdateEventsResponseSchema: z.ZodType<SoftwareUpdateEventsResponse> = z.object({
  events: z.array(runnerEventSchema),
  nextAfter: z.number().int().nonnegative(),
  done: z.boolean(),
});

/**
 * `GET /api/admin/software-update` response.
 *
 * @stability stable
 */
export interface SoftwareUpdateStatus {
  /** Whether the host runner is installed. */
  runner: RunnerState;
  /** What the deployment runs now. */
  deployed: DeployedInfo;
  /** The latest check. */
  lastCheck?: CheckResult | undefined;
  /** The run in progress. */
  activeRun?: SoftwareUpdateRun | undefined;
  /** Whether a backup can be taken first. */
  backup: BackupAvailability;
  /** Whether the spool directory and the signing secret are present. */
  configured: boolean;
}

/**
 * `GET /api/admin/software-update` response.
 *
 * @stability stable
 */
export const softwareUpdateStatusSchema: z.ZodType<SoftwareUpdateStatus> = z.object({
  runner: z.object({
    installed: z.boolean(),
    info: runnerInfoSchema.optional(),
    problem: z.string().optional(),
  }),
  deployed: z.object({
    version: z.string().optional(),
    commitSha: z.string().optional(),
    ref: z.string().optional(),
    deployedAt: z.string().optional(),
  }),
  lastCheck: checkResultSchema.optional(),
  activeRun: softwareUpdateRunSchema.optional(),
  backup: z.object({ available: z.boolean(), reason: z.string().optional() }),
  configured: z.boolean(),
});

/**
 * `GET /api/admin/software-update/form` response.
 *
 * @stability stable
 */
export interface SoftwareUpdateForm {
  /** Values to prefill. */
  defaults: UpdateFormDefaults;
  /** The switches the form offers. */
  options: UpdateFormOption[];
  /** The built-in steps, for the progress view. */
  steps: UpdateStepInfo[];
  /** The word to type. */
  confirmation: typeof SOFTWARE_UPDATE_CONFIRMATION;
}

/**
 * `GET /api/admin/software-update/form` response.
 *
 * @stability stable
 */
export const softwareUpdateFormSchema: z.ZodType<SoftwareUpdateForm> = z.object({
  defaults: z.object({
    ref: z.string().optional(),
    appVersion: z.string().optional(),
    backupFirst: z.boolean(),
  }),
  options: z.array(
    z.object({
      option: z.string(),
      flag: z.string(),
      label: z.string(),
      help: z.string(),
      default: z.boolean(),
    }),
  ),
  steps: z.array(z.object({ id: z.string(), title: z.string() })),
  confirmation: z.literal(SOFTWARE_UPDATE_CONFIRMATION),
});

/**
 * The parsed list query.
 *
 * @stability stable
 */
export interface SoftwareUpdateRunListQuery {
  /** Page, from 1. */
  page: number;
  /** Rows per page, at most 100. */
  pageSize: number;
}

/**
 * The list query as a client sends it (query-string values).
 *
 * @stability stable
 */
export interface SoftwareUpdateRunListQueryInput {
  /** Page, from 1. */
  page?: unknown;
  /** Rows per page, at most 100. */
  pageSize?: unknown;
}

/**
 * `GET /api/admin/software-update/runs` query.
 *
 * @stability stable
 */
export const softwareUpdateRunListQuerySchema: z.ZodType<SoftwareUpdateRunListQuery, SoftwareUpdateRunListQueryInput> = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
