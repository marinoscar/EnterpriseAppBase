import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { RUNNER_RETAINED_RUNS } from '@marinoscar/platform-contract/software-update';

// =============================================================================
// The update spool: `<deployRoot>/update-spool/`
// =============================================================================
//
// The API writes signed requests into `requests/`; the host runner moves each
// into `runs/<runId>/` and writes `status.json` and `events.jsonl` beside it.
// Every file another process reads is written atomically (temp file in the
// same directory, then rename), so a reader never sees half a document.
// =============================================================================

/** The directory name under the deployment root; also the compose bind source. */
export const UPDATE_SPOOL_DIRNAME = 'update-spool';

/**
 * Every path of one spool.
 *
 * @stability experimental
 */
export interface SpoolPaths {
  /** The spool directory. */
  readonly root: string;
  /** Requests (and `.cancel` files) written by the API. */
  readonly requests: string;
  /** One folder per run. */
  readonly runs: string;
  /** `runner.json`. */
  readonly runnerInfo: string;
  /** `runner.lock`. */
  readonly lock: string;
  /** `check.json`. */
  readonly check: string;
}

/**
 * Where a deployment's spool lives.
 *
 * @param deployRoot - The deployment folder.
 * @param spoolDir - Overrides the default (a test seam).
 * @stability experimental
 */
export function spoolPaths(deployRoot: string, spoolDir?: string): SpoolPaths {
  const root = spoolDir ?? join(deployRoot, UPDATE_SPOOL_DIRNAME);
  return {
    root,
    requests: join(root, 'requests'),
    runs: join(root, 'runs'),
    runnerInfo: join(root, 'runner.json'),
    lock: join(root, 'runner.lock'),
    check: join(root, 'check.json'),
  };
}

/**
 * Creates the spool. `requests/` is sticky and world-writable (like `/tmp`)
 * because the API container's user is not the CLI's: it must create files
 * there, and the signature, not the file mode, is what gates them.
 *
 * @stability experimental
 */
export function ensureSpool(paths: SpoolPaths): void {
  mkdirSync(paths.root, { recursive: true });
  mkdirSync(paths.requests, { recursive: true });
  mkdirSync(paths.runs, { recursive: true });
  try {
    chmodSync(paths.root, 0o755);
    chmodSync(paths.runs, 0o755);
    chmodSync(paths.requests, 0o1777);
  } catch {
    // Not the owner (a test, or a hand-built layout): leave the modes alone.
  }
}

/**
 * Writes a file atomically: a temp file in the same directory, then a rename.
 * The temp name never ends in `.json`, so a `*.json` glob never matches it.
 *
 * @stability experimental
 */
export function atomicWrite(path: string, data: string, mode = 0o644): void {
  const temp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, data, { mode });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Reads and parses a JSON file, or undefined when it is absent or unreadable. */
export function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** The `requests/*.json` files, oldest first. */
export function listRequestFiles(paths: SpoolPaths): string[] {
  let names: string[];
  try {
    names = readdirSync(paths.requests).filter((name) => name.endsWith('.json'));
  } catch {
    return [];
  }
  const stamped = names.map((name) => {
    let mtime = 0;
    try {
      mtime = statSync(join(paths.requests, name)).mtimeMs;
    } catch {
      // Gone since the listing: sorts first and is skipped on read.
    }
    return { name, mtime };
  });
  return stamped.sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name)).map((entry) => entry.name);
}

/**
 * Keeps the newest `retain` folders of `runs/` and deletes the rest.
 *
 * @returns The names deleted.
 * @stability experimental
 */
export function applyRetention(paths: SpoolPaths, retain = RUNNER_RETAINED_RUNS): string[] {
  let names: string[];
  try {
    names = readdirSync(paths.runs);
  } catch {
    return [];
  }
  const dated = names
    .map((name) => {
      try {
        return { name, mtime: statSync(join(paths.runs, name)).mtimeMs };
      } catch {
        return undefined;
      }
    })
    .filter((entry): entry is { name: string; mtime: number } => entry !== undefined)
    .sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name));
  const removed: string[] = [];
  for (const entry of dated.slice(retain)) {
    rmSync(join(paths.runs, entry.name), { recursive: true, force: true });
    removed.push(entry.name);
  }
  return removed;
}

/** The run folders, newest first. */
export function listRunDirs(paths: SpoolPaths): string[] {
  try {
    return readdirSync(paths.runs)
      .map((name) => ({ name, mtime: statSync(join(paths.runs, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}
