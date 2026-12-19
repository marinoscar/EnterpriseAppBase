// =============================================================================
// The reconcile cron (epic #1228, story #1232)
// =============================================================================
//
// Decides one thing: is a run active? If so it enqueues
// `software_update.reconcile`; the handler does the work. Also enqueues once
// at module init, because the API restarts partway through an update and the
// run it left behind must be picked up without waiting for a request.
// =============================================================================

import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { PLATFORM_PRISMA } from '../../core/index';
import { JobsService, enqueueHousekeepingJob, type JobsPrisma } from '../../jobs/index';
import type { SoftwareUpdatePrisma } from '../data/software-update-db';
import { SOFTWARE_UPDATE_RECONCILE_TYPE } from '../software-update.constants';
import { ACTIVE_STATUSES } from '../software-update-runs.store';

/**
 * Queues `software_update.reconcile` every minute while a run is active.
 *
 * @stability experimental
 */
@Injectable()
export class SoftwareUpdateReconcileTask implements OnApplicationBootstrap {
  private readonly logger = new Logger(SoftwareUpdateReconcileTask.name);

  constructor(
    private readonly jobs: JobsService,
    @Inject(PLATFORM_PRISMA) private readonly prisma: SoftwareUpdatePrisma,
  ) {}

  /** The cron tick: decide whether a run is active, and queue the reconcile if so. */
  @Cron(CronExpression.EVERY_MINUTE)
  async handleCron(): Promise<void> {
    try {
      const active = await this.prisma.softwareUpdateRun.findFirst({
        where: { status: { in: [...ACTIVE_STATUSES] } },
        select: { id: true },
      });
      if (active === null) return;
    } catch (error) {
      this.logger.error(`Could not look for an active software update run: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    await enqueueHousekeepingJob({
      jobs: this.jobs,
      prisma: this.prisma as unknown as JobsPrisma,
      logger: this.logger,
      type: SOFTWARE_UPDATE_RECONCILE_TYPE,
      what: 'software update reconcile',
    });
  }

  /** Once at boot: an update that restarted the API left a run to reconcile. */
  async onApplicationBootstrap(): Promise<void> {
    await this.handleCron();
  }
}
