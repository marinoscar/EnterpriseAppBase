// =============================================================================
// The reconciler: the spool is the truth, the table is its cache
// (epic #1228, story #1232)
// =============================================================================
//
// The host runner writes `runs/<id>/status.json` (atomic, rewritten on every
// hook and every 5 s). The API's `software_update_runs` row is a copy that
// survives the API's own restart, which an update causes. `reconcile` brings
// the copy up to date; it runs on every `GET` of a run, from the minute cron's
// `software_update.reconcile` job while a run is active, and once at module
// init (the API restarts mid-update).
//
//   runner `running`    -> run `running` (steps, step, progress, heartbeat)
//   runner `succeeded`  -> `succeeded` (result shas, `changed`)
//   runner `failed`     -> `failed` (error, rollback plan)
//   runner `cancelled`  -> `cancelled`
//   runner `rejected`   -> `failed` with the runner's code
//   `running`, stale heartbeat (RUNNER_LOST_AFTER_MS) -> `lost`
//   `handed_off`, no status.json after RUNNER_PICKUP_TIMEOUT_MS
//                       -> `failed` RUNNER_DID_NOT_PICK_UP (request moved away)
//
// A request the runner REJECTS never creates `runs/<runId>` (it goes to
// `runs/rejected-...`), so the pickup timeout is what reports those.
// =============================================================================

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  RUNNER_LOST_AFTER_MS,
  RUNNER_PICKUP_TIMEOUT_MS,
  type RunnerRunStatus,
} from '@marinoscar/platform-contract/software-update';
import { readDeployInfo, resolveDeployInfoPath } from '../host/index';

import { PLATFORM_PRISMA } from '../core/index';
import type { SoftwareUpdatePrisma, SoftwareUpdateRunRow } from './data/software-update-db';
import { SOFTWARE_UPDATE_ERROR_CODES } from './software-update.constants';
import { SoftwareUpdateSpool } from './software-update-spool.service';
import { SoftwareUpdateRunStore, isFinalStatus } from './software-update-runs.store';
import { abandonRequestFile, readRunStatus } from './spool';

/**
 * Reconciles runs with the spool.
 *
 * @stability experimental
 */
@Injectable()
export class SoftwareUpdateReconciler {
  private readonly logger = new Logger(SoftwareUpdateReconciler.name);

  constructor(
    private readonly store: SoftwareUpdateRunStore,
    private readonly spool: SoftwareUpdateSpool,
    @Inject(PLATFORM_PRISMA) private readonly prisma: SoftwareUpdatePrisma,
  ) {}

  /**
   * Reconciles one run, or every active run. Never throws for one run's
   * failure: a poll must not fail because the spool is mid-update.
   *
   * @param runId - the run to reconcile; omitted, every active run.
   * @param now - the clock (a test seam).
   *
   * @returns the number of runs examined.
   */
  async reconcile(runId?: string, now: Date = new Date()): Promise<number> {
    const runs = runId !== undefined ? await this.oneRun(runId) : await this.store.findAllActive();
    for (const run of runs) {
      try {
        await this.reconcileRun(run, now);
      } catch (error) {
        this.logger.warn(`Could not reconcile software update run ${run.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return runs.length;
  }

  private async oneRun(runId: string): Promise<SoftwareUpdateRunRow[]> {
    const row = await this.store.find(runId);
    return row !== null && !isFinalStatus(row.status) ? [row] : [];
  }

  private async reconcileRun(run: SoftwareUpdateRunRow, now: Date): Promise<void> {
    if (run.status === 'queued' || run.status === 'backing_up') {
      await this.reconcilePrepare(run);
      return;
    }
    const layout = this.spool.layout();
    if (layout === undefined) return;

    const status = readRunStatus(layout, run.id);
    if (status !== undefined) {
      await this.applyStatus(run, status, now);
      return;
    }

    // No status.json: the runner has not started this run (or it vanished).
    if (run.status === 'handed_off') {
      const since = run.handedOffAt ?? run.createdAt;
      if (now.getTime() - since.getTime() > RUNNER_PICKUP_TIMEOUT_MS) {
        abandonRequestFile(layout, run.id);
        await this.store.finish(
          run.id,
          'failed',
          {
            phase: 'failed',
            lastError: {
              code: SOFTWARE_UPDATE_ERROR_CODES.RUNNER_DID_NOT_PICK_UP,
              message: 'The host update runner did not pick up the request. Check that it is installed and that its systemd path unit is active.',
            },
          },
          ['handed_off'],
        );
      }
      return;
    }

    // `running` with no status.json: judge by the last heartbeat we copied.
    await this.markLostIfStale(run, run.heartbeatAt ?? run.startedAt ?? run.createdAt, now);
  }

  /** A queued or backing-up run whose prepare job is gone for good was abandoned. */
  private async reconcilePrepare(run: SoftwareUpdateRunRow): Promise<void> {
    if (run.jobId === null) return;
    const job = await this.prisma.job.findUnique({ where: { id: run.jobId }, select: { status: true } });
    if (job !== null && job.status === 'failed') {
      await this.store.finish(
        run.id,
        'failed',
        {
          phase: 'failed',
          lastError: { code: SOFTWARE_UPDATE_ERROR_CODES.PREPARE_FAILED, message: 'The update could not be prepared: its background job failed.' },
        },
        ['queued', 'backing_up'],
      );
    }
  }

  private async applyStatus(run: SoftwareUpdateRunRow, status: RunnerRunStatus, now: Date): Promise<void> {
    const common: Record<string, unknown> = {
      steps: status.steps,
      currentStepId: status.currentStepId ?? null,
      progress: status.progress ?? null,
      lastEventSeq: status.eventSeq,
      journalPath: status.journalPath ?? run.journalPath,
      heartbeatAt: new Date(status.heartbeatAt),
      startedAt: run.startedAt ?? new Date(status.startedAt),
    };

    switch (status.state) {
      case 'running': {
        if (await this.markLostIfStale(run, new Date(status.heartbeatAt), now)) return;
        await this.store.patchActive(run.id, { ...common, status: 'running', phase: 'running' });
        return;
      }
      case 'succeeded': {
        const toVersion = await this.deployedVersion();
        await this.store.finish(run.id, 'succeeded', {
          ...common,
          phase: 'done',
          changed: status.result?.changed ?? null,
          toSha: status.result?.commitSha ?? null,
          fromSha: run.fromSha ?? status.result?.previousSha ?? null,
          toVersion: toVersion ?? run.toVersion,
          finishedAt: status.finishedAt !== undefined ? new Date(status.finishedAt) : new Date(),
        });
        return;
      }
      case 'cancelled':
        await this.store.finish(run.id, 'cancelled', {
          ...common,
          phase: 'cancelled',
          lastError: status.error ?? { code: SOFTWARE_UPDATE_ERROR_CODES.CANCELLED, message: 'The update was cancelled.' },
          rollback: status.rollback ?? null,
          finishedAt: status.finishedAt !== undefined ? new Date(status.finishedAt) : new Date(),
        });
        return;
      case 'failed':
      case 'rejected':
        await this.store.finish(run.id, 'failed', {
          ...common,
          phase: 'failed',
          lastError: status.error ?? { code: 'UPDATE_FAILED', message: 'The update failed.' },
          rollback: status.rollback ?? null,
          finishedAt: status.finishedAt !== undefined ? new Date(status.finishedAt) : new Date(),
        });
        return;
    }
  }

  private async markLostIfStale(run: SoftwareUpdateRunRow, heartbeat: Date, now: Date): Promise<boolean> {
    if (run.status !== 'running') return false;
    if (now.getTime() - heartbeat.getTime() <= RUNNER_LOST_AFTER_MS) return false;
    return this.store.finish(
      run.id,
      'lost',
      {
        phase: 'lost',
        lastError: {
          code: SOFTWARE_UPDATE_ERROR_CODES.RUNNER_LOST,
          message: 'The update runner stopped reporting progress. The update may still be running on the host; check the journal.',
        },
      },
      ['running'],
    );
  }

  private async deployedVersion(): Promise<string | null> {
    try {
      const info = await readDeployInfo(resolveDeployInfoPath());
      return info.document?.app.version ?? null;
    } catch {
      return null;
    }
  }
}
