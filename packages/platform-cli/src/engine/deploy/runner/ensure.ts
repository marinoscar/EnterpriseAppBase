import { accessSync, constants, realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';

import type { RunnerInfo } from '@marinoscar/platform-contract/software-update';

import { cliName as currentCliName } from '../../identity.js';
import { runCommand as realRunCommand } from '../executor.js';

import { installRunner, type RunnerInstallOptions } from './install.js';

// =============================================================================
// The `update-runner` deploy step: install or refresh the runner  (#1240)
// =============================================================================
//
// `deploy install` and `deploy update` end by (re)installing the host runner so
// a fresh server is ready for in-app updates, and so a moved or upgraded CLI is
// recorded in `runner.json`. The step NEVER fails a deploy for lack of
// privilege: without root and without passwordless sudo it ends skipped and
// names the exact command to run.
// =============================================================================

/**
 * The command that installs the runner and survives sudo's `secure_path`:
 * `env "PATH=$PATH"` carries the caller's PATH (and so an nvm Node) through.
 * `cliPath` is the CLI's absolute path (or `node <script>`) when known, else
 * its bare name.
 *
 * @stability experimental
 */
export function runnerInstallCommand(input: { cliPath?: string | undefined; deployRoot?: string | undefined }): string {
  const cli = input.cliPath ?? currentCliName();
  const root = input.deployRoot === undefined ? '' : ` --root ${shellQuote(input.deployRoot)}`;
  return `sudo env "PATH=$PATH" ${cli} deploy runner install${root}`;
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_@+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** What {@link ensureRunner} accepts; every I/O is a seam. */
export interface EnsureRunnerOptions {
  /** The deployment folder. */
  deployRoot: string;
  /** `--skip-update-runner`. */
  skip?: boolean | undefined;
  /** Whether the deployment has an update spool secret (`UPDATE_RUNNER_SECRET`). */
  hasSpoolSecret: boolean;
  /** Whether the caller is root; default `process.getuid() === 0`. */
  isRoot?: boolean | undefined;
  /** Runs commands (sudo, systemctl). */
  runCommand?: typeof realRunCommand | undefined;
  /** Whether `systemctl` is on PATH; default searches `PATH`. */
  hasSystemctl?: (() => boolean) | undefined;
  /** Node binary; default `process.execPath`. */
  nodePath?: string | undefined;
  /** CLI entry; default `realpath(process.argv[1])`. */
  scriptPath?: string | undefined;
  /** `PATH` handed to sudo; default this process's. */
  pathEnv?: string | undefined;
  /** In-process install (a seam); default {@link installRunner}. */
  install?: ((options: RunnerInstallOptions) => Promise<RunnerInfo>) | undefined;
  /** Seams passed through to `installRunner` (unit dir, clock, ...). */
  installOptions?: Partial<RunnerInstallOptions> | undefined;
}

/** What the step came to. */
export type EnsureRunnerResult =
  | { kind: 'installed'; how: 'in-process' | 'sudo'; unitName?: string | undefined }
  | { kind: 'skipped'; reason: string };

/** Whether an executable `name` is on `pathEnv`. */
export function onPath(name: string, pathEnv: string | undefined = process.env.PATH): boolean {
  for (const dir of (pathEnv ?? '').split(delimiter)) {
    if (dir === '') continue;
    try {
      accessSync(join(dir, name), constants.X_OK);
      return true;
    } catch {
      // Not in this directory.
    }
  }
  return false;
}

/**
 * Installs or refreshes the runner, or says why not. Idempotent.
 *
 * @stability experimental
 */
export async function ensureRunner(options: EnsureRunnerOptions): Promise<EnsureRunnerResult> {
  if (options.skip === true) return { kind: 'skipped', reason: 'skipped with --skip-update-runner' };
  if (!options.hasSpoolSecret) {
    return { kind: 'skipped', reason: 'this deployment has no update spool (no UPDATE_RUNNER_SECRET)' };
  }
  const pathEnv = options.pathEnv ?? process.env.PATH ?? '';
  if (!(options.hasSystemctl ?? (() => onPath('systemctl', pathEnv)))()) {
    return { kind: 'skipped', reason: 'systemd is not available (no systemctl on PATH)' };
  }

  const run = options.runCommand ?? realRunCommand;
  const isRoot = options.isRoot ?? (typeof process.getuid === 'function' && process.getuid() === 0);
  if (isRoot) {
    let info: RunnerInfo;
    try {
      info = await (options.install ?? installRunner)({
        deployRoot: options.deployRoot,
        isRoot: true,
        ...(options.runCommand === undefined ? {} : { runCommand: options.runCommand }),
        ...options.installOptions,
      });
    } catch (error) {
      // The runner is an add-on: a failure here never fails the deploy.
      const message = error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error);
      return { kind: 'skipped', reason: `could not install the runner (${message}); run: ${runnerInstallCommand({ deployRoot: options.deployRoot })}` };
    }
    return { kind: 'installed', how: 'in-process', unitName: info.unitName };
  }

  const nodePath = options.nodePath ?? process.execPath;
  const scriptPath = options.scriptPath ?? safeRealpath(process.argv[1] ?? '');
  const manual = runnerInstallCommand({
    cliPath: scriptPath === '' ? undefined : `${nodePath} ${scriptPath}`,
    deployRoot: options.deployRoot,
  });

  let sudoOk = false;
  try {
    const probe = await run(['sudo', '-n', 'true'], { cwd: '/', timeoutMs: 15_000, allowExitCodes: [1] });
    sudoOk = probe.exitCode === 0;
  } catch {
    sudoOk = false;
  }
  if (!sudoOk || scriptPath === '') {
    return {
      kind: 'skipped',
      reason: `needs root; run it once as an administrator: ${manual}`,
    };
  }

  try {
    await run(
      ['sudo', '-n', 'env', `PATH=${pathEnv}`, nodePath, scriptPath, 'deploy', 'runner', 'install', '--root', options.deployRoot],
      { cwd: '/', timeoutMs: 120_000 },
    );
  } catch (error) {
    // Never fail the deploy for the runner: report what to do instead.
    const message = error instanceof Error ? error.message.split('\n')[0] : String(error);
    return { kind: 'skipped', reason: `sudo could not install it (${message}); run: ${manual}` };
  }
  return { kind: 'installed', how: 'sudo' };
}

function safeRealpath(path: string): string {
  try {
    return path === '' ? '' : realpathSync(path);
  } catch {
    return path;
  }
}
