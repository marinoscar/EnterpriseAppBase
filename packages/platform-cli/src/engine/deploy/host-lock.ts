import { closeSync, chmodSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';

import { UsageError } from '../errors.js';
import { cliName as currentCliName } from '../identity.js';

import type { DeployHooks } from './hooks.js';
import { readState } from './state.js';

// =============================================================================
// The host-wide deploy lock  (#1240)
// =============================================================================
//
// Two apps on one host have separate runners, spools and secrets, but share the
// CPU, the disk and the reverse proxy. `install`, `update` and `uninstall` take
// ONE lock per host, `<proxyRoot>/deploy.lock`, before their first step and
// release it in a `finally`, so two deploys never build in parallel or rewrite
// the shared proxy's vhosts at once.
//
// O_EXCL plus the holder's pid (the pattern of runner/process.ts, not flock(1),
// which needs util-linux). `kill(pid, 0)` answering EPERM means the pid is
// ALIVE and owned by another user; ESRCH means it is gone and the lock is
// stale and taken over.
//
// LIMITATION: the file is mode 0644 so any user can read the holder, but only
// users who may write the DIRECTORY can create or remove it. When root and an
// ordinary operator alternate, the directory must be writable by both (the
// shared proxy root normally is). When the lock cannot be created at all
// (EACCES, read-only), the deploy proceeds WITHOUT it and says so through
// `onProgress`, rather than failing a deploy over a coordination aid.
// =============================================================================

/** The file name, inside the shared proxy root. */
export const HOST_LOCK_FILE = 'deploy.lock';

/** Poll period while waiting. */
export const HOST_LOCK_POLL_MS = 2_000;

/** How often a waiter reports through `onProgress`. */
export const HOST_LOCK_PROGRESS_MS = 30_000;

/** Default wait bound, in minutes. */
export const HOST_LOCK_TIMEOUT_MINUTES = 60;

/** What the lock file holds. */
export interface HostLockHolder {
  /** The holder's pid. */
  pid: number;
  /** The holder's CLI name (the app). */
  app: string;
  /** `install`, `update` or `uninstall`. */
  command: string;
  /** ISO time the lock was taken. */
  startedAt: string;
}

/** What {@link acquireHostLock} accepts; the clock, sleep and liveness are seams. */
export interface HostLockOptions {
  /** The shared proxy root; the lock is `<proxyRoot>/deploy.lock`. */
  proxyRoot: string;
  /** `install`, `update` or `uninstall`. */
  command: string;
  /** Names the app in the file; default the CLI name. */
  app?: string | undefined;
  /** `--no-host-lock`: take nothing. */
  disabled?: boolean | undefined;
  /** `--lock-timeout`, in minutes; default {@link HOST_LOCK_TIMEOUT_MINUTES}. */
  timeoutMinutes?: number | undefined;
  /** Progress lines while waiting. */
  hooks?: DeployHooks | undefined;
  /** Whether a pid is alive; default `kill(pid, 0)` with EPERM = alive. */
  isAlive?: ((pid: number) => boolean) | undefined;
  /** Waits; default a timer. */
  sleep?: ((ms: number) => Promise<void>) | undefined;
  /** The clock in ms; default `Date.now`. */
  now?: (() => number) | undefined;
  /** This process's pid; default `process.pid`. */
  pid?: number | undefined;
  /** Poll period; default {@link HOST_LOCK_POLL_MS}. */
  pollMs?: number | undefined;
  /** Progress period; default {@link HOST_LOCK_PROGRESS_MS}. */
  progressMs?: number | undefined;
}

/** Whether `pid` is alive; EPERM (another user's process) counts as alive. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The lock file's holder, or undefined when absent or unparseable. */
export function readHostLock(path: string): HostLockHolder | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<HostLockHolder>;
    if (typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0) {
      return {
        pid: parsed.pid,
        app: String(parsed.app ?? 'unknown'),
        command: String(parsed.command ?? 'deploy'),
        startedAt: String(parsed.startedAt ?? 'unknown'),
      };
    }
  } catch {
    // Absent or malformed.
  }
  return undefined;
}

/** `Waiting for <app> <command> (pid N, started <ts>) to finish`. */
export function describeHolder(holder: HostLockHolder): string {
  return `${holder.app} ${holder.command} (pid ${holder.pid}, started ${holder.startedAt})`;
}

/**
 * Takes the host lock, waiting for a live holder; returns the release function.
 * Re-entrant for the same pid (a runner process calling `runUpdate`).
 *
 * @stability experimental
 */
export async function acquireHostLock(options: HostLockOptions): Promise<() => void> {
  const noop = (): void => undefined;
  if (options.disabled === true) return noop;

  const path = join(options.proxyRoot, HOST_LOCK_FILE);
  const pid = options.pid ?? process.pid;
  const alive = options.isAlive ?? pidAlive;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pollMs = options.pollMs ?? HOST_LOCK_POLL_MS;
  const progressMs = options.progressMs ?? HOST_LOCK_PROGRESS_MS;
  const timeoutMs = (options.timeoutMinutes ?? HOST_LOCK_TIMEOUT_MINUTES) * 60_000;
  const holder: HostLockHolder = {
    pid,
    app: options.app ?? currentCliName(),
    command: options.command,
    startedAt: new Date(now()).toISOString(),
  };

  try {
    mkdirSync(options.proxyRoot, { recursive: true });
  } catch (error) {
    return unavailable(options, error);
  }

  const began = now();
  let lastReport = Number.NEGATIVE_INFINITY;
  for (;;) {
    try {
      const fd = openSync(path, 'wx', 0o644);
      try {
        writeSync(fd, `${JSON.stringify(holder)}\n`);
      } finally {
        closeSync(fd);
      }
      try {
        chmodSync(path, 0o644); // The umask may have narrowed it.
      } catch {
        // Not ours to change; readable enough.
      }
      return () => {
        const current = readHostLock(path);
        if (current?.pid === pid && current.startedAt === holder.startedAt) rmSync(path, { force: true });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return unavailable(options, error);
    }

    const current = readHostLock(path);
    if (current === undefined) {
      // Empty (its creator is mid-write) or garbage. Young: wait; old: stale.
      if (ageMs(path, now) < 10_000) {
        await sleep(Math.min(pollMs, 250));
        continue;
      }
      rmSync(path, { force: true });
      continue;
    }
    if (current.pid === pid) return noop; // This process already holds it.
    if (!alive(current.pid)) {
      // Stale. Re-read first so a lock a faster process just retook is kept.
      if (readHostLock(path)?.pid === current.pid) rmSync(path, { force: true });
      continue;
    }

    const waited = now() - began;
    if (waited >= timeoutMs) {
      throw new UsageError(
        `Timed out after ${options.timeoutMinutes ?? HOST_LOCK_TIMEOUT_MINUTES} minute(s) waiting for ${describeHolder(current)} to finish. ` +
          `Another deploy holds ${path}; wait for it, raise --lock-timeout, or pass --no-host-lock if you know the holder is gone.`,
      );
    }
    if (now() - lastReport >= progressMs) {
      options.hooks?.onProgress?.(`Waiting for ${describeHolder(current)} to finish`);
      lastReport = now();
    }
    await sleep(pollMs);
  }
}

function unavailable(options: HostLockOptions, error: unknown): () => void {
  const reason = error instanceof Error ? error.message : String(error);
  options.hooks?.onProgress?.(`Could not take the host deploy lock in ${options.proxyRoot} (${reason}); continuing without it`);
  return () => undefined;
}

function ageMs(path: string, now: () => number): number {
  try {
    return now() - statSync(path).mtimeMs;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * The shared proxy root a deployment's lock lives in: the recorded one, else
 * the layout's `<deployRoot>/../../proxy` (the same fallback `update` uses).
 */
export function proxyRootOfDeployment(deployRoot: string): string {
  try {
    return readState(deployRoot)?.proxyRoot ?? join(deployRoot, '..', '..', 'proxy');
  } catch {
    return join(deployRoot, '..', '..', 'proxy');
  }
}
