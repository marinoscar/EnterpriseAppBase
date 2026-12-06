// =============================================================================
// The spool directory, from the API's side (epic #1228, story #1232)
// =============================================================================
//
// `<deployRoot>/update-spool/`, mounted read-write into the `api` container.
// The API WRITES `requests/<runId>.json` (temp file in the same directory,
// not ending in `.json`, then rename) and `requests/<runId>.cancel`, and
// READS everything else: `runner.json`, `check.json`, `runs/<id>/status.json`
// and `runs/<id>/events.jsonl`. The host runner (`deploy runner process`)
// owns the rest of the layout; see its `spool.ts`.
//
// Every read tolerates a missing or half-written file by answering
// `undefined`: the runner rewrites `status.json` atomically, but the API must
// never fail a poll because the spool is mid-update.
// =============================================================================

import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import {
  checkResultSchema,
  runnerEventSchema,
  runnerInfoSchema,
  runnerRunStatusSchema,
  type CheckResult,
  type RunnerEvent,
  type RunnerInfo,
  type RunnerRequestEnvelope,
  type RunnerRunStatus,
} from '@marinoscar/platform-contract/software-update';

/**
 * Where everything lives under one spool directory.
 *
 * @stability experimental
 */
export interface SpoolLayout {
  /** The spool root. */
  readonly root: string;
  /** `requests/`. */
  readonly requests: string;
  /** `runs/`. */
  readonly runs: string;
  /** `runner.json`. */
  readonly runnerInfo: string;
  /** `check.json`. */
  readonly check: string;
}

/**
 * The layout under `spoolDir`.
 *
 * @param spoolDir - the spool root.
 *
 * @stability experimental
 */
export function spoolLayout(spoolDir: string): SpoolLayout {
  return {
    root: spoolDir,
    requests: join(spoolDir, 'requests'),
    runs: join(spoolDir, 'runs'),
    runnerInfo: join(spoolDir, 'runner.json'),
    check: join(spoolDir, 'check.json'),
  };
}

/** `requests/<runId>.json`. @stability experimental */
export function requestFilePath(layout: SpoolLayout, runId: string): string {
  return join(layout.requests, `${runId}.json`);
}

/** `requests/<runId>.cancel`. @stability experimental */
export function cancelFilePath(layout: SpoolLayout, runId: string): string {
  return join(layout.requests, `${runId}.cancel`);
}

/** `runs/<runId>/status.json`. @stability experimental */
export function statusFilePath(layout: SpoolLayout, runId: string): string {
  return join(layout.runs, runId, 'status.json');
}

/** `runs/<runId>/events.jsonl`. @stability experimental */
export function eventsFilePath(layout: SpoolLayout, runId: string): string {
  return join(layout.runs, runId, 'events.jsonl');
}

/** Whether the spool root is a directory. @stability experimental */
export function spoolExists(spoolDir: string | undefined): boolean {
  if (spoolDir === undefined || spoolDir === '') return false;
  try {
    return statSync(spoolDir).isDirectory();
  } catch {
    return false;
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** What {@link readRunnerInfo} found. @stability experimental */
export interface RunnerInfoRead {
  /** The parsed `runner.json`, when valid. */
  info?: RunnerInfo;
  /** Why it could not be used, when present but invalid. */
  problem?: string;
}

/** `runner.json`, or `undefined` when absent or unreadable. Throws nothing. @stability experimental */
export function readRunnerInfo(layout: SpoolLayout): RunnerInfoRead {
  if (!existsSync(layout.runnerInfo)) return {};
  const parsed = runnerInfoSchema.safeParse(readJson(layout.runnerInfo));
  return parsed.success ? { info: parsed.data } : { problem: 'runner.json is unreadable or does not match the contract' };
}

/** `check.json`, or `undefined`. @stability experimental */
export function readCheckResult(layout: SpoolLayout): CheckResult | undefined {
  const parsed = checkResultSchema.safeParse(readJson(layout.check));
  return parsed.success ? parsed.data : undefined;
}

/** `runs/<runId>/status.json`, or `undefined` when the runner has not written one. @stability experimental */
export function readRunStatus(layout: SpoolLayout, runId: string): RunnerRunStatus | undefined {
  const parsed = runnerRunStatusSchema.safeParse(readJson(statusFilePath(layout, runId)));
  return parsed.success ? parsed.data : undefined;
}

/**
 * Writes `requests/<runId>.json` atomically: a temp file in the same
 * directory (its name does not end in `.json`, so the runner's glob never
 * sees it half written), then a rename.
 *
 * @throws the filesystem error, after removing the temp file.
 *
 * @stability experimental
 */
export function writeRequestFile(layout: SpoolLayout, runId: string, envelope: RunnerRequestEnvelope): void {
  const target = requestFilePath(layout, runId);
  const temp = `${target}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(envelope), { mode: 0o644 });
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Writes the empty `requests/<runId>.cancel` marker. @stability experimental */
export function writeCancelFile(layout: SpoolLayout, runId: string): void {
  writeFileSync(cancelFilePath(layout, runId), '', { mode: 0o644 });
}

/** Whether the runner has not yet taken `requests/<runId>.json`. @stability experimental */
export function requestFileExists(layout: SpoolLayout, runId: string): boolean {
  return existsSync(requestFilePath(layout, runId));
}

/**
 * Moves an unclaimed request out of the runner's glob (to
 * `requests/<runId>.json.abandoned`) so it can never start late. Returns
 * whether the request was still there.
 *
 * @stability experimental
 */
export function abandonRequestFile(layout: SpoolLayout, runId: string): boolean {
  const target = requestFilePath(layout, runId);
  try {
    renameSync(target, `${target}.abandoned`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads events with `seq > after`, streaming the file line by line and
 * stopping after `limit` of them. Malformed lines are skipped.
 *
 * @param layout - the spool.
 * @param runId - the run.
 * @param after - the cursor: only events with a greater `seq` are returned.
 * @param limit - the most events to return.
 *
 * @stability experimental
 */
export async function readEvents(layout: SpoolLayout, runId: string, after: number, limit: number): Promise<RunnerEvent[]> {
  const path = eventsFilePath(layout, runId);
  if (!existsSync(path)) return [];
  const events: RunnerEvent[] = [];
  const stream = createReadStream(path, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (line.trim() === '') continue;
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        continue;
      }
      const parsed = runnerEventSchema.safeParse(raw);
      if (!parsed.success || parsed.data.seq <= after) continue;
      events.push(parsed.data);
      if (events.length >= limit) break;
    }
  } catch {
    // The file vanished (retention) while reading: answer what was read.
  } finally {
    lines.close();
    stream.destroy();
  }
  return events;
}
