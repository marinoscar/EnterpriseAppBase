// =============================================================================
// `software_update.reconcile` (epic #1228, story #1232)
// =============================================================================
//
// Housekeeping: copies the host runner's progress from the spool into the run
// table. Enqueued by `SoftwareUpdateReconcileTask` every minute while a run is
// active, and once at module init (the API restarts during an update).
// SERVER-ONLY: it reads the host spool.
// =============================================================================

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';

import { JobHandlerRegistry, type Job, type JobExecutionProfile, type JobHandler } from '../../jobs/index';
import { SOFTWARE_UPDATE_RECONCILE_TYPE } from '../software-update.constants';
import { SoftwareUpdateReconciler } from '../software-update-reconciler.service';

/**
 * Reconciles every active run with the spool.
 *
 * @stability experimental
 */
@Injectable()
export class SoftwareUpdateReconcileHandler implements JobHandler, OnModuleInit {
  private readonly logger = new Logger(SoftwareUpdateReconcileHandler.name);

  readonly type = SOFTWARE_UPDATE_RECONCILE_TYPE;
  readonly label = 'Software update: reconcile';
  readonly profile: JobExecutionProfile = { maxRuntimeMs: 60_000, maxAttempts: 1 };

  constructor(
    private readonly registry: JobHandlerRegistry,
    private readonly reconciler: SoftwareUpdateReconciler,
  ) {}

  /** Registers the handler with the job registry. */
  onModuleInit(): void {
    this.registry.register(this);
  }

  /** Reconciles every active run. */
  async process(job: Job): Promise<void> {
    const examined = await this.reconciler.reconcile();
    if (examined > 0) this.logger.debug(`Reconciled ${examined} active software update run(s) (job ${job.id})`);
  }
}
