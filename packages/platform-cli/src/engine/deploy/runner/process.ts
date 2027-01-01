import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import {
  RUNNER_HEARTBEAT_MS,
  RUNNER_RETAINED_RUNS,
  UPDATE_FORM_OPTION_IDS,
  type RunnerRequestPayload,
} from '@marinoscar/platform-contract/software-update';

import { cliName as currentCliName, cliVersion as currentCliVersion } from '../../identity.js';
import { composeCwd } from '../compose-command.js';
import { readEnvFile } from '../env-file.js';
import { runCommand as realRunCommand, withSignal } from '../executor.js';
import { secretsFrom } from '../install.js';
import { createRedactor, type Redactor, type SecretEntry } from '../journal.js';
import { planDeploySteps } from '../steps/plan.js';
import { readState } from '../state.js';
import { runUpdate as realRunUpdate, type UpdateOptions, type UpdateResult } from '../update.js';

import { runCheck } from './check.js';
import { RunRecorder } from './hooks.js';
import { classifyRequest, type RejectCode, type RequestVerdict } from './request.js';
import { applyRetention, atomicWrite, ensureSpool, listRequestFiles, spoolPaths, type SpoolPaths } from './spool.js';

// =============================================================================
// `deploy runner process`: drain the spool
// =============================================================================
//
// Started by the `.path` unit when `requests/*.json` appears. Takes the spool
// lock (a second process exits 0: the first one is already draining), then
// handles the oldest request until none are left. Every request file is
// deleted once read, valid or not, so an unprocessable file cannot retrigger
// the unit for ever.
// =============================================================================

/** How often the runner looks for `requests/<runId>.cancel`. */
export const CANCEL_POLL_MS = 2_000;

/** What {@link processSpool} accepts; every I/O is a seam. */
export interface ProcessOptions {
  /** The deployment folder. */
  deployRoot: string;
  /** Overrides `<deployRoot>/update-spool`. */
  spoolDir?: string | undefined;
  /** Every subprocess goes through this. */
  runCommand?: typeof realRunCommand | undefined;
  /** The update engine; a test seam. */
  runUpdate?: ((options: UpdateOptions) => Promise<UpdateResult>) | undefined;
  /** The clock. */
  now?: (() => Date) | undefined;
  /** The deployment's `.env`; defaults to reading it. */
  readEnv?: (() => Map<string, string>) | undefined;
  /** The full step list of an update, ids and titles. */
  planSteps?: (() => { id: string; title: string }[]) | undefined;
  /** CLI name and version written into `status.json`. */
  cliName?: string | undefined;
  /** See `cliName`. */
  cliVersion?: string | undefined;
  /** Heartbeat period; default {@link RUNNER_HEARTBEAT_MS}. */
  heartbeatMs?: number | undefined;
  /** Cancel-file poll period; default {@link CANCEL_POLL_MS}. */
  cancelPollMs?: number | undefined;
  /** Run folders kept; default {@link RUNNER_RETAINED_RUNS}. */
  retain?: number | undefined;
  /** Whether a pid is alive, for the stale-lock check. */
  isProcessAlive?: ((pid: number) => boolean) | undefined;
  /** A progress line for the unit's journal. */
  log?: ((line: string) => void) | undefined;
}

/** What one request came to. */
export interface HandledRequest {
  /** The request file name. */
  file: string;
  /** The run folder it produced, when it produced one. */
  runDir?: string | undefined;
  /** `succeeded`, `failed`, `cancelled` or `rejected`. */
  outcome: string;
  /** The rejection code, when rejected. */
  code?: RejectCode | undefined;
}

/** What {@link processSpool} did. */
export interface ProcessSummary {
  /** True when another process held the lock and this one did nothing. */
  locked: boolean;
  /** The requests handled, oldest first. */
  handled: HandledRequest[];
}

/**
 * Drains the spool: every request in `requests/`, oldest first.
 *
 * @stability experimental
 */
export async function processSpool(options: ProcessOptions): Promise<ProcessSummary> {
  const paths = spoolPaths(options.deployRoot, options.spoolDir);
  ensureSpool(paths);
  const log = options.log ?? (() => undefined);
  const release = acquireLock(paths, options.isProcessAlive ?? processAlive);
  if (release === undefined) {
    log('Another runner holds the spool lock; nothing to do.');
    return { locked: true, handled: [] };
  }

  const handled: HandledRequest[] = [];
  const seen = new Set<string>();
  try {
    for (;;) {
      const next = listRequestFiles(paths).find((name) => !seen.has(name));
      if (next === undefined) break;
      seen.add(next);
      const result = await handleRequest(next, paths, options, log);
      if (result !== undefined) handled.push(result);
      applyRetention(paths, options.retain ?? RUNNER_RETAINED_RUNS);
    }
  } finally {
    release();
  }
  return { locked: false, handled };
}

async function handleRequest(
  file: string,
  paths: SpoolPaths,
  options: ProcessOptions,
  log: (line: string) => void,
): Promise<HandledRequest | undefined> {
  const requestPath = join(paths.requests, file);
  const now = options.now ?? (() => new Date());
  let raw: string;
  try {
    raw = readFileSync(requestPath, 'utf8');
  } catch {
    return undefined; // Removed since the listing.
  }

  const { secret, redact } = environmentOf(options);
  const verdict = classifyRequest(raw, {
    secret,
    now: now(),
    runExists: (runId) => existsSync(join(paths.runs, runId)),
  });

  if (!verdict.ok) {
    const runDir = writeRejected(paths, verdict, options, redact, now);
    rmSync(requestPath, { force: true });
    log(`Rejected ${file}: ${verdict.code}`);
    return { file, runDir, outcome: 'rejected', code: verdict.code };
  }

  const { payload } = verdict.envelope;
  const runDir = join(paths.runs, payload.runId);
  try {
    mkdirSync(runDir); // Not recursive: an existing folder is a replay.
  } catch {
    const replay: RequestVerdict = { ok: false, code: 'REPLAY', message: 'This run id was already used' };
    const rejectedDir = writeRejected(paths, replay, options, redact, now);
    rmSync(requestPath, { force: true });
    return { file, runDir: rejectedDir, outcome: 'rejected', code: 'REPLAY' };
  }
  renameSync(requestPath, join(runDir, 'request.json'));
  log(`Running ${payload.kind} ${payload.runId}`);

  const outcome =
    payload.kind === 'check'
      ? await performCheck(payload, runDir, paths, options, redact)
      : await performUpdate(payload, runDir, paths, options, redact);
  return { file, runDir, outcome };
}

/** The secret and the redactor, from the deployment's `.env` as it is now. */
function environmentOf(options: ProcessOptions): { secret: string | undefined; redact: Redactor } {
  let env = new Map<string, string>();
  try {
    env = (options.readEnv ?? (() => readEnvFile(join(composeCwd(options.deployRoot), '.env'))))();
  } catch {
    // No readable .env: every request is refused as NO_SECRET.
  }
  const secret = env.get('UPDATE_RUNNER_SECRET');
  const entries: SecretEntry[] = secretsFrom(env);
  if (secret !== undefined && secret.length > 0) entries.push({ key: 'UPDATE_RUNNER_SECRET', value: secret });
  return { secret: secret === '' ? undefined : secret, redact: createRedactor(entries) };
}

function writeRejected(
  paths: SpoolPaths,
  verdict: Extract<RequestVerdict, { ok: false }>,
  options: ProcessOptions,
  redact: Redactor,
  now: () => Date,
): string {
  // Only a verified, unused run id may name its folder; anything else would
  // let an unsigned file burn a real run's id.
  const useRunId = verdict.runId !== undefined && !existsSync(join(paths.runs, verdict.runId));
  const runId = useRunId ? (verdict.runId as string) : randomUUID();
  const dir = join(paths.runs, useRunId ? runId : `rejected-${now().toISOString().replace(/[:.]/g, '-')}-${runId.slice(0, 8)}`);
  const recorder = new RunRecorder({
    runDir: dir,
    runId,
    kind: verdict.kind ?? 'update',
    cliName: options.cliName ?? currentCliName(),
    cliVersion: options.cliVersion ?? currentCliVersion(),
    steps: [],
    redact,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  recorder.finish('rejected', { error: { code: verdict.code, message: verdict.message } });
  return dir;
}

async function performCheck(
  payload: RunnerRequestPayload,
  runDir: string,
  paths: SpoolPaths,
  options: ProcessOptions,
  redact: Redactor,
): Promise<string> {
  const recorder = recorderFor(payload, runDir, options, redact, [{ id: 'check', title: 'Check for updates' }]);
  recorder.begin();
  const hooks = recorder.hooks();
  hooks.onStepStart?.({ id: 'check', title: 'Check for updates', index: 0, total: 1 });
  const started = Date.now();
  const result = await runCheck({
    deployRoot: options.deployRoot,
    runId: payload.runId,
    ...(payload.check?.ref === undefined ? {} : { ref: payload.check.ref }),
    runCommand: options.runCommand ?? realRunCommand,
    redact,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  atomicWrite(paths.check, `${JSON.stringify(result)}\n`);
  hooks.onStepResult?.({
    id: 'check',
    title: 'Check for updates',
    outcome: result.ok ? 'ok' : 'failed',
    durationMs: Date.now() - started,
    ...(result.error === undefined ? {} : { detail: result.error.message }),
  });
  recorder.finish(result.ok ? 'succeeded' : 'failed', result.error === undefined ? {} : { error: result.error });
  return result.ok ? 'succeeded' : 'failed';
}

async function performUpdate(
  payload: RunnerRequestPayload,
  runDir: string,
  paths: SpoolPaths,
  options: ProcessOptions,
  redact: Redactor,
): Promise<string> {
  const request = payload.update;
  const planned = (options.planSteps ?? (() => planDeploySteps('update')))().map(({ id, title }) => ({ id, title }));
  const recorder = recorderFor(payload, runDir, options, redact, planned);
  recorder.begin();

  // The last revision known to have deployed, for the roll-back hint.
  let previous: string | undefined;
  try {
    const state = readState(options.deployRoot);
    previous = state?.deployedHead || state?.commitSha || undefined;
  } catch {
    previous = undefined;
  }
  const rollback = previous === undefined ? {} : { rollback: { ref: previous, force: true as const } };

  const controller = new AbortController();
  const cancelPath = join(paths.requests, `${payload.runId}.cancel`);
  const checkCancel = (): void => {
    if (existsSync(cancelPath)) controller.abort();
  };
  checkCancel();
  const heartbeat = setInterval(() => recorder.heartbeat(), options.heartbeatMs ?? RUNNER_HEARTBEAT_MS);
  const poll = setInterval(checkCancel, options.cancelPollMs ?? CANCEL_POLL_MS);

  const updateOptions: UpdateOptions = {
    deployRoot: options.deployRoot,
    nonInteractive: true,
    ...(request?.ref === undefined ? {} : { ref: request.ref }),
    ...(request?.appVersion === undefined ? {} : { appVersion: request.appVersion }),
    ...(request?.noVersionBump === true ? { noVersionBump: true } : {}),
    // Only the form's options cross the spool; the strict schema already
    // refused any other key.
    ...Object.fromEntries(
      UPDATE_FORM_OPTION_IDS.filter((id) => request?.options[id] === true).map((id) => [id, true]),
    ),
    runCommand: withSignal(options.runCommand ?? realRunCommand, controller.signal),
    hooks: recorder.hooks(),
  };

  try {
    if (controller.signal.aborted) throw new Error('Cancelled before it started');
    const result = await (options.runUpdate ?? realRunUpdate)(updateOptions);
    recorder.finish('succeeded', {
      result: {
        changed: result.changed,
        ...(result.previousSha === undefined ? {} : { previousSha: result.previousSha }),
        commitSha: result.commitSha,
        durationMs: result.durationMs,
      },
    });
    return 'succeeded';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (controller.signal.aborted) {
      recorder.finish('cancelled', { error: { code: 'CANCELLED', message: 'Cancelled by an administrator' }, ...rollback });
      return 'cancelled';
    }
    recorder.finish('failed', { error: { code: 'UPDATE_FAILED', message }, ...rollback });
    return 'failed';
  } finally {
    clearInterval(heartbeat);
    clearInterval(poll);
    rmSync(cancelPath, { force: true });
  }
}

function recorderFor(
  payload: RunnerRequestPayload,
  runDir: string,
  options: ProcessOptions,
  redact: Redactor,
  steps: readonly { id: string; title: string }[],
): RunRecorder {
  return new RunRecorder({
    runDir,
    runId: payload.runId,
    kind: payload.kind,
    cliName: options.cliName ?? currentCliName(),
    cliVersion: options.cliVersion ?? currentCliVersion(),
    steps,
    redact,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}

/** Takes `runner.lock` (O_EXCL, pid inside); undefined when a live process holds it. */
function acquireLock(paths: SpoolPaths, alive: (pid: number) => boolean): (() => void) | undefined {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(paths.lock, 'wx', 0o644);
      closeSync(fd);
      writeFileSync(paths.lock, `${process.pid}\n`);
      return () => {
        try {
          if (readFileSync(paths.lock, 'utf8').trim() === String(process.pid)) rmSync(paths.lock, { force: true });
        } catch {
          // Already gone.
        }
      };
    } catch {
      let pid = Number.NaN;
      try {
        pid = Number.parseInt(readFileSync(paths.lock, 'utf8'), 10);
      } catch {
        // Unreadable: treat as stale below.
      }
      if (Number.isInteger(pid) && pid > 0 && alive(pid)) return undefined;
      // Just created and not yet written to: its creator is about to fill it.
      if (!Number.isInteger(pid) && lockAgeMs(paths.lock) < 10_000) return undefined;
      rmSync(paths.lock, { force: true }); // Stale: its holder is gone.
    }
  }
  return undefined;
}

function lockAgeMs(path: string): number {
  try {
    return Date.now() - statSync(path).mtimeMs;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * Whether `pid` is a live runner. After a reboot the lock file survives and its
 * pid may belong to an unrelated process, so where `/proc` can say what the
 * process is, it must look like this runner.
 */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('runner');
  } catch {
    return true;
  }
}
