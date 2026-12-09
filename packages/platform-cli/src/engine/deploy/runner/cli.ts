import { join } from 'node:path';

import { runnerRunStatusSchema, type RunnerRunStatus } from '@marinoscar/platform-contract/software-update';

import { runCommand as realRunCommand } from '../executor.js';

import { runnerInstallCommand } from './ensure.js';
import { installRunner, readRunnerInfo, uninstallRunner, type RunnerInstallOptions } from './install.js';
import { processSpool, type ProcessOptions } from './process.js';
import { listRunDirs, readJsonFile, spoolPaths } from './spool.js';

// =============================================================================
// The `deploy runner` subcommands' bodies
// =============================================================================
// commands/deploy.ts resolves `--root` and calls these; every seam passes
// straight through.
// =============================================================================

/** The output streams. */
export interface RunnerStreams {
  /** Machine output. */
  stdout: { write(chunk: string): unknown };
  /** Human output. */
  stderr: { write(chunk: string): unknown };
}

/** `deploy runner install`. */
export async function runRunnerInstall(options: RunnerInstallOptions, io: RunnerStreams): Promise<void> {
  const info = await installRunner(options);
  io.stderr.write(
    `Installed ${info.unitName}.path: requests under ${spoolPaths(options.deployRoot, options.spoolDir).requests} now start ` +
      `\`${info.cliName} deploy runner process\`.\n`,
  );
}

/** `deploy runner uninstall`. */
export async function runRunnerUninstall(options: RunnerInstallOptions, io: RunnerStreams): Promise<void> {
  const result = await uninstallRunner(options);
  io.stderr.write(result.removed ? `Removed ${result.unitName}.\n` : `Nothing to remove (${result.unitName} is not installed).\n`);
}

/** `deploy runner process`. */
export async function runRunnerProcess(options: ProcessOptions, io: RunnerStreams): Promise<void> {
  const summary = await processSpool({ ...options, log: (line) => void io.stderr.write(`${line}\n`) });
  if (summary.locked) return;
  io.stderr.write(`Handled ${summary.handled.length} request(s).\n`);
}

/** What `status` reports. */
export interface RunnerStatusReport {
  /** `runner.json`, when installed. */
  installed: ReturnType<typeof readRunnerInfo> | null;
  /** Whether the `.path` unit is active, when systemd could say. */
  pathActive: boolean | null;
  /** The newest runs, newest first. */
  runs: Pick<RunnerRunStatus, 'runId' | 'kind' | 'state' | 'startedAt' | 'finishedAt' | 'error'>[];
}

/** `deploy runner status`. */
export async function runRunnerStatus(
  options: RunnerInstallOptions & { json?: boolean | undefined; limit?: number | undefined },
  io: RunnerStreams,
): Promise<RunnerStatusReport> {
  const paths = spoolPaths(options.deployRoot, options.spoolDir);
  const installed = readRunnerInfo(paths.runnerInfo) ?? null;
  let pathActive: boolean | null = null;
  if (installed !== null) {
    try {
      const result = await (options.runCommand ?? realRunCommand)(['systemctl', 'is-active', `${installed.unitName}.path`], {
        cwd: '/',
        timeoutMs: 10_000,
        allowExitCodes: [1, 3, 4],
      });
      pathActive = result.exitCode === 0;
    } catch {
      pathActive = null;
    }
  }
  const runs = listRunDirs(paths)
    .slice(0, options.limit ?? 10)
    .flatMap((dir) => {
      const parsed = runnerRunStatusSchema.safeParse(readJsonFile(join(paths.runs, dir, 'status.json')));
      if (!parsed.success) return [];
      const { runId, kind, state, startedAt, finishedAt, error } = parsed.data;
      return [{ runId, kind, state, startedAt, ...(finishedAt === undefined ? {} : { finishedAt }), ...(error === undefined ? {} : { error }) }];
    });
  const report: RunnerStatusReport = { installed, pathActive, runs };

  if (options.json === true) {
    io.stdout.write(`${JSON.stringify(report)}\n`);
  } else if (installed === null) {
    io.stderr.write(
      `The update runner is not installed. Install it (sudo's PATH drops the CLI's folder, so pass yours through):\n  ${runnerInstallCommand({ deployRoot: options.deployRoot })}\n`,
    );
  } else {
    io.stderr.write(
      [
        `Unit      ${installed.unitName}.path (${pathActive === null ? 'unknown' : pathActive ? 'active' : 'inactive'})`,
        `CLI       ${installed.cliName} ${installed.cliVersion}`,
        `User      ${installed.user ?? 'root'}`,
        `Installed ${installed.installedAt}`,
        runs.length === 0 ? 'No runs yet.' : 'Runs:',
        ...runs.map((run) => `  ${run.startedAt}  ${run.kind.padEnd(6)} ${run.state.padEnd(9)} ${run.runId}`),
        '',
      ].join('\n'),
    );
  }
  return report;
}

