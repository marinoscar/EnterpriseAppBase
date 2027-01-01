// =============================================================================
// The data the software-update slice reads and writes, structurally
// =============================================================================
//
// Like every other slice, this one never imports a generated Prisma client:
// the client arrives through the core port `PLATFORM_PRISMA`. The row mirrors
// the `software-update` fragment of `@marinoscar/platform-db` column for
// column.
// =============================================================================

import type { JobsDelegate, JobsQueryArgs, JobsTx } from '../../jobs/index';

/** One `software_update_runs` row. @stability experimental */
export interface SoftwareUpdateRunRow {
  /** The run id. */
  id: string;
  /** The run status. */
  status: string;
  /** The runner phase, when known. */
  phase: string | null;
  /** The administrator who started the run. */
  requestedById: string | null;
  /** How the requester authenticated (`session`, `pat`, ...). */
  credentialKind: string;
  /** The git ref requested, when given. */
  ref: string | null;
  /** The version requested, when given. */
  appVersion: string | null;
  /** Whether the update keeps the version unchanged. */
  noVersionBump: boolean;
  /** The validated request options (JSON). */
  options: unknown;
  /** Whether a backup runs before the update. */
  backupFirst: boolean;
  /** The pre-update backup run, when one was started. */
  backupRunId: string | null;
  /** The `software_update.prepare` job. */
  jobId: string | null;
  /** The version before the update. */
  fromVersion: string | null;
  /** The commit before the update. */
  fromSha: string | null;
  /** The version after the update. */
  toVersion: string | null;
  /** The commit after the update. */
  toSha: string | null;
  /** False when nothing new was found. */
  changed: boolean | null;
  /** The runner steps (JSON). */
  steps: unknown;
  /** The step in progress. */
  currentStepId: string | null;
  /** A short progress line. */
  progress: string | null;
  /** The last event sequence read. */
  lastEventSeq: number;
  /** The recorded error `{code, message}` (JSON). */
  lastError: unknown;
  /** The rollback outcome (JSON). */
  rollback: unknown;
  /** The runner journal path. */
  journalPath: string | null;
  /** When the run was recorded. */
  createdAt: Date;
  /** When the request file was written. */
  handedOffAt: Date | null;
  /** When the runner started. */
  startedAt: Date | null;
  /** When the run reached a final status. */
  finishedAt: Date | null;
  /** The runner heartbeat last seen. */
  heartbeatAt: Date | null;
  /** When the row last changed. */
  updatedAt: Date;
}

/** The delegate over `software_update_runs`. @stability experimental */
export interface SoftwareUpdateRunDelegate extends JobsDelegate<SoftwareUpdateRunRow> {
  /** Finds one row or throws. */
  findUniqueOrThrow(args: JobsQueryArgs): Promise<SoftwareUpdateRunRow>;
}

/** The transaction client the slice uses. @stability experimental */
export interface SoftwareUpdateTx extends JobsTx {
  /** The `software_update_runs` delegate. */
  softwareUpdateRun: SoftwareUpdateRunDelegate;
}

/** The `PLATFORM_PRISMA` port, as the slice sees it. @stability experimental */
export interface SoftwareUpdatePrisma extends SoftwareUpdateTx {
  /** Runs `fn` in one interactive transaction. */
  $transaction<T>(fn: (tx: SoftwareUpdateTx) => Promise<T>, options?: { maxWait?: number; timeout?: number }): Promise<T>;
}
