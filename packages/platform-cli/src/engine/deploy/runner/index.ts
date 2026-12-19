// The host runner of the software update slice (epic #1228, story #1230):
// the spool, the signed-request check, the spool writer, the processor, the
// check, and the systemd install. Documented in ../../../../README.md.
export { runCheck, type CheckOptions } from './check.js';
export { runRunnerInstall, runRunnerProcess, runRunnerStatus, runRunnerUninstall, type RunnerStatusReport, type RunnerStreams } from './cli.js';
export { RunRecorder, type RunOutcome, type RunRecorderOptions } from './hooks.js';
export {
  SYSTEMD_UNIT_DIR,
  installRunner,
  readRunnerInfo,
  lookupAccount,
  renderRunnerUnits,
  resolveRunnerAccount,
  type RunnerAccount,
  runnerUnitName,
  uninstallRunner,
  type RunnerInstallOptions,
} from './install.js';
export { CANCEL_POLL_MS, processSpool, type HandledRequest, type ProcessOptions, type ProcessSummary } from './process.js';
export { classifyRequest, type ClassifyOptions, type RejectCode, type RequestVerdict } from './request.js';
export { signPayload, verifySignature } from './signing.js';
export { UPDATE_SPOOL_DIRNAME, applyRetention, atomicWrite, ensureSpool, spoolPaths, type SpoolPaths } from './spool.js';
export { ensureRunner, onPath, runnerInstallCommand, type EnsureRunnerOptions, type EnsureRunnerResult } from './ensure.js';
