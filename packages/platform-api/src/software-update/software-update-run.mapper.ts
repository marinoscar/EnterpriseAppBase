// =============================================================================
// A `software_update_runs` row, as the API publishes it (epic #1228, #1232)
// =============================================================================
//
// One function every path that returns a run goes through, so what it returns
// is what goes on the wire: dates are ISO strings, nullable columns are
// omitted rather than `null` (the contract's optional fields), and the JSON
// columns are cast to their contract shapes (the reconciler wrote them from
// the contract-validated `status.json`).
// =============================================================================

import type {
  RollbackPlan,
  RunnerStep,
  SoftwareUpdateError,
  SoftwareUpdateRun,
  SoftwareUpdateRunStatus,
  UpdateOptionsInput,
} from '@marinoscar/platform-contract/software-update';

import type { SoftwareUpdateRunRow } from './data/software-update-db';

const iso = (date: Date | null): string | undefined => (date === null ? undefined : date.toISOString());
const opt = <T>(value: T | null): T | undefined => (value === null ? undefined : value);

/**
 * Projects a row onto the contract's `SoftwareUpdateRun`.
 *
 * @param row - the row.
 *
 * @stability experimental
 */
export function toSoftwareUpdateRun(row: SoftwareUpdateRunRow): SoftwareUpdateRun {
  const out: SoftwareUpdateRun = {
    id: row.id,
    status: row.status as SoftwareUpdateRunStatus,
    requestedById: row.requestedById,
    credentialKind: row.credentialKind as SoftwareUpdateRun['credentialKind'],
    noVersionBump: row.noVersionBump,
    options: (row.options ?? {}) as UpdateOptionsInput,
    backupFirst: row.backupFirst,
    steps: (Array.isArray(row.steps) ? row.steps : []) as RunnerStep[],
    createdAt: row.createdAt.toISOString(),
  };
  const optional: Partial<Record<keyof SoftwareUpdateRun, unknown>> = {
    phase: opt(row.phase),
    ref: opt(row.ref),
    appVersion: opt(row.appVersion),
    backupRunId: opt(row.backupRunId),
    fromVersion: opt(row.fromVersion),
    fromSha: opt(row.fromSha),
    toVersion: opt(row.toVersion),
    toSha: opt(row.toSha),
    changed: opt(row.changed),
    currentStepId: opt(row.currentStepId),
    progress: opt(row.progress),
    lastError: opt(row.lastError as SoftwareUpdateError | null),
    rollback: opt(row.rollback as RollbackPlan | null),
    journalPath: opt(row.journalPath),
    handedOffAt: iso(row.handedOffAt),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
    heartbeatAt: iso(row.heartbeatAt),
  };
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined) (out as unknown as Record<string, unknown>)[key] = value;
  }
  return out;
}
