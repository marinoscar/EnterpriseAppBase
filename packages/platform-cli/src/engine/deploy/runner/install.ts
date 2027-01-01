import { existsSync, lchownSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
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
  /** Who owns a path (uid, gid), or undefined when absent; default `fs.statSync`. */
  statOwner?: ((path: string) => { uid: number; gid: number } | undefined) | undefined;
  /** The account for a uid/gid; default reads `/etc/passwd` and `/etc/group`. */
  lookupUser?: ((uid: number, gid: number) => RunnerAccount | undefined) | undefined;
  /** Changes ownership of a path (not following links); default `fs.lchownSync`. */
  chown?: ((path: string, uid: number, gid: number) => void) | undefined;
}

/** The account the runner unit runs as. */
export interface RunnerAccount {
  /** The login name. */
  name: string;
  /** The primary group's name. */
  group: string;
  /** The home directory. */
  home: string;
  /** Numeric ids, for `chown`. */
  uid: number;
  /** See `uid`. */
  gid: number;
}

/**
 * The deployment's owner: whoever owns `<deployRoot>/repo`, else `<deployRoot>`.
 * Undefined when that is root (the unit then stays root) or cannot be resolved.
 */
export function resolveRunnerAccount(
  deployRoot: string,
  seams: Pick<RunnerInstallOptions, 'statOwner' | 'lookupUser'> = {},
): RunnerAccount | undefined {
  const statOwner =
    seams.statOwner ??
    ((path: string) => {
      try {
        const { uid, gid } = statSync(path);
        return { uid, gid };
      } catch {
        return undefined;
      }
    });
  const owner = statOwner(join(deployRoot, 'repo')) ?? statOwner(deployRoot);
  if (owner === undefined || owner.uid === 0) return undefined;
  return (seams.lookupUser ?? lookupAccount)(owner.uid, owner.gid);
}

/** Reads `/etc/passwd` and `/etc/group` for a uid/gid. */
export function lookupAccount(uid: number, gid: number): RunnerAccount | undefined {
  const read = (file: string): string[][] => {
    try {
      return readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line !== '' && !line.startsWith('#'))
        .map((line) => line.split(':'));
    } catch {
      return [];
    }
  };
  const user = read('/etc/passwd').find((fields) => Number(fields[2]) === uid);
  if (user?.[0] === undefined) return undefined;
  const group = read('/etc/group').find((fields) => Number(fields[2]) === gid);
  return { name: user[0], group: group?.[0] ?? String(gid), home: user[5] ?? '/', uid, gid };
}

/** `chown` of the spool except what is inside `requests/`; see {@link installRunner}. */
function handSpoolTo(
  paths: ReturnType<typeof spoolPaths>,
  account: RunnerAccount,
  chown: (path: string, uid: number, gid: number) => void,
): void {
  const give = (path: string): void => {
    try {
      chown(path, account.uid, account.gid);
    } catch {
      // Absent or not ours to change: the runner reports it when it matters.
    }
  };
  // `requests/` itself, not its files: it is sticky (1777) and the API writes
  // there; the owner of a sticky directory may remove and rename any entry,
  // which is what lets the unprivileged runner consume the API's requests.
  for (const path of [paths.root, paths.requests, paths.lock, paths.check, paths.runnerInfo]) give(path);
  const walk = (dir: string): void => {
    give(dir);
    let names: import('node:fs').Dirent[];
    try {
      names = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of names) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else give(full);
    }
  };
  walk(paths.runs);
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
  /** Run as this account (with its HOME); absent runs as root. */
  account?: Pick<RunnerAccount, 'name' | 'group' | 'home'> | undefined;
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
      ...(input.account === undefined ? [] : [`User=${input.account.name}`, `Group=${input.account.group}`]),
      `ExecStart=${exec}`,
      `Environment="PATH=${input.pathEnv}"`,
      ...(input.account === undefined ? [] : [`Environment="HOME=${input.account.home}"`]),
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
  // The unit runs as the deployment's owner, like a terminal `deploy update`
  // (#1241): git refuses a checkout another user owns, and the operator's
  // credentials and tool configuration live in their home.
  const account = resolveRunnerAccount(options.deployRoot, options);
  const units = renderRunnerUnits({
    ...(account === undefined ? {} : { account }),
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
    ...(account === undefined ? {} : { user: account.name }),
    deployRoot: options.deployRoot,
    unitName,
    installedAt: (options.now ?? (() => new Date()))().toISOString(),
  };
  atomicWrite(paths.runnerInfo, `${JSON.stringify(info, null, 2)}\n`);
  if (account !== undefined) handSpoolTo(paths, account, options.chown ?? lchownSync);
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
