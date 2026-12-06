import { existsSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { runnerInfoSchema, type RunnerInfo } from '@marinoscar/platform-contract/software-update';

import { UsageError } from '../../errors.js';
import { cliIdentity, cliName as currentCliName, cliVersion as currentCliVersion } from '../../identity.js';
import { runCommand as realRunCommand } from '../executor.js';
import { composeProjectFor } from '../install.js';
import { readState } from '../state.js';

import { atomicWrite, ensureSpool, readJsonFile, spoolPaths } from './spool.js';

// =============================================================================
// `deploy runner install | uninstall`: the systemd units
// =============================================================================
//
// A `.path` unit watches `<spool>/requests/*.json`; when one appears it starts
// the oneshot `.service`, which runs `<cli> deploy runner process`. The
// service is a system unit (it needs docker, git credentials and the proxy),
// so install needs root.
// =============================================================================

/** Where systemd reads system units. */
export const SYSTEMD_UNIT_DIR = '/etc/systemd/system';

/** What install and uninstall accept; the filesystem and systemctl are seams. */
export interface RunnerInstallOptions {
  /** The deployment folder. */
  deployRoot: string;
  /** Overrides `<deployRoot>/update-spool`. */
  spoolDir?: string | undefined;
  /** Where unit files go; default {@link SYSTEMD_UNIT_DIR}. */
  unitDir?: string | undefined;
  /** Runs `systemctl`. */
  runCommand?: typeof realRunCommand | undefined;
  /** Whether the caller is root; default `process.getuid() === 0`. */
  isRoot?: boolean | undefined;
  /** The Node binary; default `process.execPath`. */
  nodePath?: string | undefined;
  /** The CLI entry; default `realpath(process.argv[1])`. */
  scriptPath?: string | undefined;
  /** The `PATH` the unit runs with; default this process's. */
  pathEnv?: string | undefined;
  /** CLI name and version; default the process's identity. */
  cliName?: string | undefined;
  /** See `cliName`. */
  cliVersion?: string | undefined;
  /** The clock. */
  now?: (() => Date) | undefined;
}

/** `<composeProject>-update`: the unit name without suffix. */
export function runnerUnitName(deployRoot: string): string {
  let state: ReturnType<typeof readState>;
  try {
    state = readState(deployRoot);
  } catch {
    state = undefined;
  }
  return `${composeProjectFor(state)}-update`;
}

/** Quotes one argument for a systemd `ExecStart=` line. */
export function quoteExecArg(value: string): string {
  return /^[A-Za-z0-9_@+=:,./-]+$/.test(value) ? value : `"${value.replace(/(["\\])/g, '\\$1').replace(/%/g, '%%')}"`;
}

/** Renders the two unit files. Pure. */
export function renderRunnerUnits(input: {
  unitName: string;
  description: string;
  nodePath: string;
  scriptPath: string;
  deployRoot: string;
  requestsGlob: string;
  pathEnv: string;
}): { path: string; service: string } {
  const exec = [input.nodePath, input.scriptPath, 'deploy', 'runner', 'process', '--root', input.deployRoot]
    .map(quoteExecArg)
    .join(' ');
  return {
    path: [
      '[Unit]',
      `Description=${input.description} (request watcher)`,
      '',
      '[Path]',
      `PathExistsGlob=${input.requestsGlob}`,
      `Unit=${input.unitName}.service`,
      '',
      '[Install]',
      'WantedBy=multi-user.target',
      '',
    ].join('\n'),
    service: [
      '[Unit]',
      `Description=${input.description}`,
      'After=network-online.target docker.service',
      'Wants=network-online.target',
      '',
      '[Service]',
      'Type=oneshot',
      `ExecStart=${exec}`,
      `Environment="PATH=${input.pathEnv}"`,
      // An update builds images: no start timeout.
      'TimeoutStartSec=infinity',
      '',
    ].join('\n'),
  };
}

/**
 * Installs (or refreshes) the runner: unit files, `daemon-reload`,
 * `enable --now`, and `runner.json`. Idempotent.
 *
 * @stability experimental
 */
export async function installRunner(options: RunnerInstallOptions): Promise<RunnerInfo> {
  const isRoot = options.isRoot ?? (typeof process.getuid === 'function' && process.getuid() === 0);
  if (!isRoot) throw new UsageError('Installing the update runner writes systemd units; run it as root (sudo).');

  const run = options.runCommand ?? realRunCommand;
  const paths = spoolPaths(options.deployRoot, options.spoolDir);
  const unitDir = options.unitDir ?? SYSTEMD_UNIT_DIR;
  const unitName = runnerUnitName(options.deployRoot);
  const nodePath = options.nodePath ?? process.execPath;
  const scriptPath = options.scriptPath ?? realpathSync(process.argv[1] ?? '');
  const name = options.cliName ?? currentCliName();

  ensureSpool(paths);
  const units = renderRunnerUnits({
    unitName,
    description: `${cliIdentity().productName} software update runner (${unitName})`,
    nodePath,
    scriptPath,
    deployRoot: options.deployRoot,
    requestsGlob: join(paths.requests, '*.json'),
    pathEnv: options.pathEnv ?? process.env.PATH ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  });
  atomicWrite(join(unitDir, `${unitName}.service`), units.service);
  atomicWrite(join(unitDir, `${unitName}.path`), units.path);

  await systemctl(run, ['daemon-reload']);
  await systemctl(run, ['enable', '--now', `${unitName}.path`]);

  const info: RunnerInfo = {
    v: 1,
    cliName: name,
    cliVersion: options.cliVersion ?? currentCliVersion(),
    cliPath: scriptPath,
    nodePath,
    deployRoot: options.deployRoot,
    unitName,
    installedAt: (options.now ?? (() => new Date()))().toISOString(),
  };
  atomicWrite(paths.runnerInfo, `${JSON.stringify(info, null, 2)}\n`);
  return info;
}

/**
 * Disables and removes the units and `runner.json`. Leaves the spool's runs.
 *
 * @stability experimental
 */
export async function uninstallRunner(options: RunnerInstallOptions): Promise<{ unitName: string; removed: boolean }> {
  const isRoot = options.isRoot ?? (typeof process.getuid === 'function' && process.getuid() === 0);
  if (!isRoot) throw new UsageError('Removing the update runner changes systemd units; run it as root (sudo).');

  const run = options.runCommand ?? realRunCommand;
  const paths = spoolPaths(options.deployRoot, options.spoolDir);
  const unitDir = options.unitDir ?? SYSTEMD_UNIT_DIR;
  const recorded = readRunnerInfo(paths.runnerInfo);
  const unitName = recorded?.unitName ?? runnerUnitName(options.deployRoot);

  const existed = [`${unitName}.path`, `${unitName}.service`].some((file) => existsSync(join(unitDir, file)));
  // Absent units are a normal state for a second uninstall: tolerate any exit.
  await systemctl(run, ['disable', '--now', `${unitName}.path`], true);
  await systemctl(run, ['stop', `${unitName}.service`], true);
  for (const file of [`${unitName}.path`, `${unitName}.service`]) rmSync(join(unitDir, file), { force: true });
  rmSync(paths.runnerInfo, { force: true });
  await systemctl(run, ['daemon-reload']);
  return { unitName, removed: existed || recorded !== undefined };
}

/** `runner.json`, or undefined when absent or malformed. */
export function readRunnerInfo(path: string): RunnerInfo | undefined {
  const parsed = runnerInfoSchema.safeParse(readJsonFile(path));
  return parsed.success ? parsed.data : undefined;
}

async function systemctl(run: typeof realRunCommand, args: readonly string[], tolerate = false): Promise<void> {
  await run(['systemctl', ...args], {
    cwd: '/',
    timeoutMs: 60_000,
    ...(tolerate ? { allowExitCodes: [1, 3, 4, 5] } : {}),
  });
}
