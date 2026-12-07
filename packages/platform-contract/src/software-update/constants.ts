// =============================================================================
// Software update: plain values of the slice's wire shapes (epic #1228, #1229)
// =============================================================================
//
// Zod-free, so the web app and the CLI's host runner import a value list, a
// pattern or `canonicalJson` without bundling zod. The API signs
// `canonicalJson(payload)` and the runner verifies it, each with its own
// `node:crypto`: this file stays crypto-free so a browser can import it.
// =============================================================================

/**
 * The word an administrator types to start an update.
 *
 * @stability stable
 */
export const SOFTWARE_UPDATE_CONFIRMATION = 'UPDATE' as const;

/**
 * One built-in step of `deploy update`.
 *
 * @stability stable
 */
export interface UpdateStepInfo {
  /** The step id (the CLI's `UPDATE_STEP_IDS`). */
  readonly id: string;
  /** The human title. */
  readonly title: string;
}

/**
 * The built-in steps of `deploy update`, in order. The CLI pins the ids against
 * its `UPDATE_STEP_IDS`; an app's registered steps are not listed here.
 *
 * @stability stable
 */
export const UPDATE_STEPS: readonly UpdateStepInfo[] = [
  { id: 'preflight', title: 'Check the essentials' },
  { id: 'fetch', title: 'Look for a new revision' },
  { id: 'environment-drift', title: 'Check for new environment variables' },
  { id: 'stack-ports', title: 'Check the ports the stack publishes' },
  { id: 'database-role', title: 'Check the database role' },
  { id: 'ensure-database', title: 'Make sure the database exists' },
  { id: 'version', title: 'Choose the release version' },
  { id: 'maintenance-on', title: 'Enter maintenance mode' },
  { id: 'build', title: 'Build images' },
  { id: 'migrate', title: 'Apply migrations' },
  { id: 'seed', title: 'Refresh roles and permissions' },
  { id: 'restart', title: 'Restart the stack' },
  { id: 'maintenance-off', title: 'Exit maintenance mode' },
  { id: 'edge-config', title: 'Check the nginx config is current' },
  { id: 'health', title: 'Wait for the API' },
  { id: 'deploy-info', title: 'Record what was deployed' },
  { id: 'publish', title: 'Refresh the vhost and certificate' },
  { id: 'renewal', title: 'Schedule certificate renewal' },
  { id: 'update-runner', title: 'Install the update runner' },
  { id: 'verify', title: 'Verify the deployment' },
  { id: 'publish-version', title: 'Publish the release version' },
];

/**
 * One option the update form may set.
 *
 * @stability stable
 */
export interface UpdateFormOption {
  /** The `UpdateOptions` key. */
  readonly option: string;
  /** The `deploy update` flag it mirrors. */
  readonly flag: string;
  /** The switch label. */
  readonly label: string;
  /** One sentence of help. */
  readonly help: string;
  /** Always false: nothing is on unless the administrator turns it on. */
  readonly default: boolean;
}

/**
 * The options the web may set: a strict subset of the terminal UI's toggles.
 * Labels and help are copied from the CLI's `UPDATE_TOGGLES`.
 *
 * @stability stable
 */
export const UPDATE_FORM_OPTIONS: readonly UpdateFormOption[] = [
  {
    option: 'force',
    flag: '--force',
    label: 'Rebuild even when nothing moved',
    help: 'Update normally exits without doing anything when the revision is unchanged.',
    default: false,
  },
  {
    option: 'noCache',
    flag: '--no-cache',
    label: 'Rebuild without the layer cache',
    help: 'Slower, and the answer when a build is reusing something stale.',
    default: false,
  },
  {
    option: 'skipSeed',
    flag: '--skip-seed',
    label: 'Do not re-run the seed',
    help: 'The seed is how new permissions reach an existing deployment.',
    default: false,
  },
  {
    option: 'skipProxy',
    flag: '--skip-proxy',
    label: 'Do not touch the proxy',
    help: 'Leaves the vhost and the certificate exactly as they are.',
    default: false,
  },
  {
    option: 'maintenance',
    flag: '--maintenance',
    label: 'Serve a maintenance page during the risky part',
    help: 'From just before the build until just after the restart, instead of whatever the stop/migrate/restart window looks like underneath.',
    default: false,
  },
  {
    option: 'createDatabase',
    flag: '--create-database',
    label: 'Create the database if it is missing',
    help: 'Consent in advance: the screen cannot stop mid-run to ask.',
    default: false,
  },
  {
    option: 'skipRenewal',
    flag: '--skip-renewal',
    label: 'Do not schedule certificate renewal',
    help: 'Renewal is scheduled only when nothing else owns it, so leaving this off is safe.',
    default: false,
  },
  {
    option: 'skipOAuthCheck',
    flag: '--skip-oauth-check',
    label: 'Do not run the OAuth sign-in smoke',
    help: 'For placeholder credentials or no outbound HTTPS.',
    default: false,
  },
];

/**
 * The `option` ids of {@link UPDATE_FORM_OPTIONS}.
 *
 * @stability stable
 */
export const UPDATE_FORM_OPTION_IDS = [
  'force',
  'noCache',
  'skipSeed',
  'skipProxy',
  'maintenance',
  'createDatabase',
  'skipRenewal',
  'skipOAuthCheck',
] as const;

/**
 * One {@link UPDATE_FORM_OPTION_IDS} value.
 *
 * @stability stable
 */
export type UpdateFormOptionId = (typeof UPDATE_FORM_OPTION_IDS)[number];

/**
 * `deploy update` options that never cross the spool: the database role and
 * credential decisions stay with an operator at a terminal.
 *
 * @stability stable
 */
export const UPDATE_CLI_ONLY_OPTIONS = [
  'provisionAppRole',
  'transferOwnership',
  'allowReducedRole',
  'rotateAppPassword',
  'skipRoleProvisioning',
  'allowSuperuser',
  'showCredentials',
  'adminUser',
  'appDbUser',
  'staging',
  'skipUpdateRunner',
  'noHostLock',
  'lockTimeout',
] as const;

/**
 * The statuses of a run as the API reports it.
 *
 * @stability stable
 */
export const SOFTWARE_UPDATE_RUN_STATUSES = [
  'queued',
  'backing_up',
  'handed_off',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'lost',
] as const;

/**
 * One {@link SOFTWARE_UPDATE_RUN_STATUSES} value.
 *
 * @stability stable
 */
export type SoftwareUpdateRunStatus = (typeof SOFTWARE_UPDATE_RUN_STATUSES)[number];

/**
 * The statuses that block starting another update (the partial unique index).
 *
 * @stability stable
 */
export const ACTIVE_SOFTWARE_UPDATE_RUN_STATUSES = ['queued', 'backing_up', 'handed_off', 'running'] as const;

/**
 * The states the runner writes into `status.json`.
 *
 * @stability stable
 */
export const RUNNER_RUN_STATES = ['running', 'succeeded', 'failed', 'cancelled', 'rejected'] as const;

/**
 * One {@link RUNNER_RUN_STATES} value.
 *
 * @stability stable
 */
export type RunnerRunState = (typeof RUNNER_RUN_STATES)[number];

/**
 * The states of one step.
 *
 * @stability stable
 */
export const STEP_STATES = ['pending', 'running', 'ok', 'skipped', 'failed'] as const;

/**
 * One {@link STEP_STATES} value.
 *
 * @stability stable
 */
export type StepState = (typeof STEP_STATES)[number];

/**
 * The line types of `events.jsonl`.
 *
 * @stability stable
 */
export const RUNNER_EVENT_TYPES = ['state', 'step_start', 'step_result', 'log', 'progress'] as const;

/**
 * One {@link RUNNER_EVENT_TYPES} value.
 *
 * @stability stable
 */
export type RunnerEventType = (typeof RUNNER_EVENT_TYPES)[number];

/**
 * The shape of a git ref the update accepts: no leading `-`, no `..`, only
 * letters, digits and `._/-`. Necessary, not sufficient: use
 * {@link isValidUpdateRef}.
 *
 * @stability stable
 */
export const UPDATE_REF_PATTERN = /^(?!-)(?!.*\.\.)[A-Za-z0-9._\/-]{1,200}$/;

/**
 * Whether `ref` is safe to hand to git as an argument: matches
 * {@link UPDATE_REF_PATTERN} and has no `..`, leading `-`, `@{` or trailing
 * `.lock`.
 *
 * @param ref - the candidate ref.
 *
 * @stability stable
 */
export function isValidUpdateRef(ref: string): boolean {
  if (ref.length === 0) return false;
  if (!UPDATE_REF_PATTERN.test(ref)) return false;
  if (ref.startsWith('-') || ref.includes('..') || ref.includes('@{')) return false;
  return !ref.endsWith('.lock');
}

/**
 * Deterministic JSON: object keys sorted recursively, no whitespace. The API
 * and the runner both sign this text, so key order can never change a
 * signature. `undefined` members are dropped, as `JSON.stringify` does.
 *
 * @param value - a JSON-serialisable value.
 *
 * @stability stable
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const member = (value as Record<string, unknown>)[key];
      if (member !== undefined) out[key] = sortKeys(member);
    }
    return out;
  }
  return value;
}

/**
 * The runner refuses a request whose `issuedAt` is older than this.
 *
 * @stability stable
 */
export const RUNNER_REQUEST_MAX_AGE_MS = 15 * 60_000;

/**
 * The API fails a run whose request the runner has not picked up in this time.
 *
 * @stability stable
 */
export const RUNNER_PICKUP_TIMEOUT_MS = 2 * 60_000;

/**
 * How often the runner rewrites `status.json` while a run is going.
 *
 * @stability stable
 */
export const RUNNER_HEARTBEAT_MS = 5_000;

/**
 * A running run whose heartbeat is older than this is `lost`.
 *
 * @stability stable
 */
export const RUNNER_LOST_AFTER_MS = 10 * 60_000;

/**
 * How many run folders the runner keeps.
 *
 * @stability stable
 */
export const RUNNER_RETAINED_RUNS = 20;

/**
 * The longest log line the runner writes to `events.jsonl`; longer is clipped.
 *
 * @stability stable
 */
export const RUNNER_LOG_LINE_MAX = 2000;

/**
 * The most events one `GET .../events` page returns.
 *
 * @stability stable
 */
export const EVENTS_PAGE_MAX = 500;

/**
 * The entries of a zod enum built from a value list, so declarations name the
 * list instead of spelling every entry.
 *
 * @typeParam T - the value list.
 *
 * @stability experimental
 */
export type SoftwareUpdateEnum<T extends readonly string[]> = { [K in T[number]]: K };
