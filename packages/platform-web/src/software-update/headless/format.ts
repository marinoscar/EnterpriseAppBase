// =============================================================================
// The software update slice in words (epic #1228, story #1233)
// =============================================================================
//
// Pure helpers the page and a fork's own surface share: status labels and
// tones, the plain-English explanation of a run's error code and of a refused
// request, the "is the server restarting" test the progress view uses, the
// step list a run shows before the runner reported any, the progress ratio,
// durations and log lines. No markup.
// =============================================================================

import {
  ACTIVE_SOFTWARE_UPDATE_RUN_STATUSES,
  isValidUpdateRef,
  releaseVersionProblem,
  type RunnerEvent,
  type RunnerStep,
  type SoftwareUpdateRun,
  type SoftwareUpdateRunStatus,
  type UpdateStepInfo,
} from '@marinoscar/platform-contract/software-update';

import { isPlatformApiError } from '../../core/index.js';

/**
 * The chip colour of a status (MUI palette names).
 *
 * @stability experimental
 */
export type SoftwareUpdateTone = 'default' | 'info' | 'success' | 'warning' | 'error';

/**
 * A run status in words.
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_STATUS_LABELS: Readonly<Record<SoftwareUpdateRunStatus, string>> = Object.freeze({
  queued: 'Queued',
  backing_up: 'Backing up',
  handed_off: 'Waiting for the runner',
  running: 'Running',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled',
  lost: 'Lost',
});

/**
 * The chip colour of each run status.
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_STATUS_TONES: Readonly<Record<SoftwareUpdateRunStatus, SoftwareUpdateTone>> = Object.freeze({
  queued: 'default',
  backing_up: 'info',
  handed_off: 'info',
  running: 'info',
  succeeded: 'success',
  failed: 'error',
  cancelled: 'default',
  lost: 'warning',
});

/**
 * A status label, the raw value when the API sent one this build does not know.
 *
 * @param status - the run status.
 * @returns the label.
 *
 * @stability experimental
 */
export function softwareUpdateStatusLabel(status: string): string {
  return (SOFTWARE_UPDATE_STATUS_LABELS as Readonly<Record<string, string>>)[status] ?? status;
}

/**
 * A status's chip colour, `default` for an unknown one.
 *
 * @param status - the run status.
 * @returns the tone.
 *
 * @stability experimental
 */
export function softwareUpdateStatusTone(status: string): SoftwareUpdateTone {
  return (SOFTWARE_UPDATE_STATUS_TONES as Readonly<Record<string, SoftwareUpdateTone>>)[status] ?? 'default';
}

/**
 * Whether a run is still queued or under way (the API's own active set).
 *
 * @param status - the run status.
 * @returns true while the run can still change.
 *
 * @stability experimental
 */
export function isSoftwareUpdateRunActive(status: string): boolean {
  return (ACTIVE_SOFTWARE_UPDATE_RUN_STATUSES as readonly string[]).includes(status);
}

/**
 * What each error code recorded on a run means, in plain words.
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_RUN_ERROR_TEXT: Readonly<Record<string, string>> = Object.freeze({
  BACKUP_FAILED:
    'The database backup taken before the update failed, so the update never started. The Database Backup page has the backup’s error.',
  BACKUP_UNAVAILABLE:
    'A backup was asked for, but this deployment cannot take one right now. Set up backups first, or start again with the backup switched off.',
  RUNNER_DID_NOT_PICK_UP:
    'The host runner did not pick the request up within 2 minutes. Check that the runner is installed and that its systemd path unit is active on the host.',
  RUNNER_LOST:
    'The host runner stopped reporting for 10 minutes. The update may still have finished: check the current version, and the journal on the host.',
  SPOOL_WRITE_FAILED:
    'The server could not write the update request to the spool directory. Check that the update spool is mounted and writable by the API container.',
  CANCELLED: 'The update was cancelled.',
  PREPARE_FAILED: 'The server failed while preparing the update. The API logs have the details.',
  UPDATE_FAILED:
    'The update failed on the host. The steps and the log show where it stopped; the journal on the host has the full output.',
});

/**
 * Why a run ended badly, in plain words: the explanation of its error code,
 * else the API's message, else a status-based sentence.
 *
 * @param run - the run.
 * @returns the explanation, or null for a run that did not fail.
 *
 * @stability experimental
 */
export function softwareUpdateRunErrorText(run: Pick<SoftwareUpdateRun, 'status' | 'lastError'>): string | null {
  const code = run.lastError?.code;
  if (code && SOFTWARE_UPDATE_RUN_ERROR_TEXT[code]) return SOFTWARE_UPDATE_RUN_ERROR_TEXT[code]!;
  if (run.lastError?.message) return run.lastError.message;
  if (run.status === 'lost') return SOFTWARE_UPDATE_RUN_ERROR_TEXT['RUNNER_LOST']!;
  if (run.status === 'cancelled') return SOFTWARE_UPDATE_RUN_ERROR_TEXT['CANCELLED']!;
  if (run.status === 'failed') return 'The update failed.';
  return null;
}

const REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  SOFTWARE_UPDATE_ACTIVE: 'An update is already queued or running. Wait for it to finish, or cancel it.',
  NOT_CONFIGURED:
    'Software update is not configured on this deployment: the update spool or the runner secret is missing. Run the CLI’s `deploy update` once on the host to provision it.',
  RUNNER_NOT_INSTALLED: 'The host update runner is not installed. Install it on the host first.',
  SOFTWARE_UPDATE_RUN_NOT_FOUND: 'That update run no longer exists.',
  SOFTWARE_UPDATE_RUN_FINISHED: 'That update run has already finished.',
});

/**
 * A software update API failure in words: the refusal code's sentence, the
 * API's own message (a 400 explains itself), else `fallback`.
 *
 * @param error - what the call rejected with.
 * @param fallback - the sentence when nothing better is known.
 * @returns the message.
 *
 * @stability experimental
 */
export function softwareUpdateErrorMessage(error: unknown, fallback: string): string {
  if (isPlatformApiError(error)) {
    if (error.code && REFUSALS[error.code]) return REFUSALS[error.code]!;
    if (error.status === 403) return 'You do not have permission to manage software updates.';
    if (error.message) return error.message;
    return fallback;
  }
  return 'The server is not responding.';
}

/**
 * Whether a failed request looks like the server restarting: no response at
 * all, or a 502, 503 or 504 from the proxy in front of it. An update recreates
 * the API container partway through, so the progress view keeps polling
 * through these instead of reporting a failure.
 *
 * @param error - what the call rejected with.
 * @returns true for a restart-shaped failure.
 *
 * @stability experimental
 */
export function isServerRestartingError(error: unknown): boolean {
  if (!isPlatformApiError(error)) return true;
  return error.status === 502 || error.status === 503 || error.status === 504;
}

/**
 * The steps to draw for a run: its own once the runner reported them, else the
 * built-in steps, all pending.
 *
 * @param run - the run (or null before it loaded).
 * @param fallback - the built-in steps (`form.steps`).
 * @returns the steps.
 *
 * @stability experimental
 */
export function softwareUpdateSteps(run: Pick<SoftwareUpdateRun, 'steps'> | null, fallback: readonly UpdateStepInfo[]): RunnerStep[] {
  if (run && run.steps.length > 0) return run.steps;
  return fallback.map((step) => ({ id: step.id, title: step.title, state: 'pending' }));
}

/**
 * How far through its steps a run is.
 *
 * @stability experimental
 */
export interface SoftwareUpdateStepProgress {
  /** Steps finished (ok, skipped or failed). */
  done: number;
  /** Every step. */
  total: number;
  /** `done` of `total`, 0 to 100. */
  percent: number;
}

/**
 * How far through its steps a run is: finished (ok, skipped or failed) of all.
 *
 * @param steps - the steps.
 * @returns `done`, `total` and `percent` (0 to 100).
 *
 * @stability experimental
 */
export function softwareUpdateProgress(steps: readonly RunnerStep[]): SoftwareUpdateStepProgress {
  const total = steps.length;
  const done = steps.filter((step) => step.state === 'ok' || step.state === 'skipped' || step.state === 'failed').length;
  return { done, total, percent: total === 0 ? 0 : Math.round((done / total) * 100) };
}

/**
 * A run's duration: from its start (or creation) to its end, or to `now`
 * while it is running.
 *
 * @param run - the run.
 * @param now - the current time in milliseconds.
 * @returns the milliseconds, or null without a usable start.
 *
 * @stability experimental
 */
export function softwareUpdateRunDurationMs(
  run: Pick<SoftwareUpdateRun, 'createdAt' | 'startedAt' | 'finishedAt'>,
  now: number = Date.now(),
): number | null {
  const start = Date.parse(run.startedAt ?? run.createdAt);
  if (!Number.isFinite(start)) return null;
  const end = run.finishedAt ? Date.parse(run.finishedAt) : now;
  if (!Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

/**
 * A duration in the largest unit that still says something: `850 ms`,
 * `1.5 s`, `4m 05s`, `2h 03m`; an em dash for none.
 *
 * @param ms - the milliseconds.
 * @returns the text.
 *
 * @stability experimental
 */
export function formatSoftwareUpdateDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(Math.round(seconds % 60)).padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/**
 * The first 7 characters of a commit sha; an em dash for none.
 *
 * @param sha - the sha.
 * @returns the short sha.
 *
 * @stability experimental
 */
export function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : '—';
}

/**
 * A version for a "from → to" line: the release version, else the short sha.
 *
 * @param version - the release version.
 * @param sha - the commit.
 * @returns the text, an em dash for neither.
 *
 * @stability experimental
 */
export function softwareUpdateVersionText(version: string | null | undefined, sha: string | null | undefined): string {
  if (version) return sha ? `${version} (${shortSha(sha)})` : version;
  return shortSha(sha);
}

/**
 * One runner event as a log line, or null for an event the log does not show.
 *
 * @param event - the event.
 * @returns the line.
 *
 * @stability experimental
 */
export function softwareUpdateLogLine(event: RunnerEvent): string | null {
  switch (event.type) {
    case 'log':
      return event.message ?? null;
    case 'progress':
      return event.message ? `… ${event.message}` : null;
    case 'step_start':
      return `▶ ${event.title ?? event.stepId ?? 'step'}`;
    case 'step_result': {
      const mark = event.outcome === 'failed' ? '✗' : event.outcome === 'skipped' ? '↷' : '✓';
      const duration = event.durationMs === undefined ? '' : ` (${formatSoftwareUpdateDuration(event.durationMs)})`;
      const detail = event.message ? `: ${event.message}` : '';
      return `${mark} ${event.title ?? event.stepId ?? 'step'} ${event.outcome ?? 'ok'}${duration}${detail}`;
    }
    case 'state':
      return event.state ? `— run ${event.state}` : null;
    default:
      return event.message ?? null;
  }
}

/**
 * Why a ref typed into the wizard is refused, or null when it is fine (an
 * empty ref follows the tracked branch).
 *
 * @param ref - the typed ref.
 * @returns the message, or null.
 *
 * @stability experimental
 */
export function softwareUpdateRefError(ref: string): string | null {
  const trimmed = ref.trim();
  if (trimmed === '') return null;
  return isValidUpdateRef(trimmed) ? null : 'Not a valid branch, tag or commit name.';
}

/**
 * Why a version typed into the wizard is refused, or null when it is fine
 * (empty keeps the CLI's own choice). The rule is the contract's
 * `releaseVersionProblem`, which the API and the CLI apply too.
 *
 * @param version - the typed version.
 * @param floor - what the version must be above; absent checks only its shape.
 * @param suggested - the version the message proposes instead.
 * @returns the message, or null.
 *
 * @stability experimental
 */
export function softwareUpdateVersionError(version: string, floor?: string, suggested?: string): string | null {
  const trimmed = version.trim();
  if (trimmed === '') return null;
  return releaseVersionProblem(trimmed, floor, suggested) ?? null;
}
