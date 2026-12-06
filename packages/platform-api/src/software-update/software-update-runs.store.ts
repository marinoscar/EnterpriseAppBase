// =============================================================================
// The one writer of `software_update_runs` transitions (epic #1228, #1232)
// =============================================================================
//
// Three actors move a run: the HTTP service (start, cancel), the prepare job
// and the reconciler. Each transition is a CONDITIONAL `updateMany` on the
// run's current status, so two of them racing (a cancel against the hand-off, a
// GET against the cron) cannot both win: the loser sees a count of 0 and does
// nothing. The winner of a FINAL transition raises the notification, which is
// what makes it fire exactly once however many replicas reconcile.
//
// `notify()` runs after the write committed, outside any transaction.
// =============================================================================

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ACTIVE_SOFTWARE_UPDATE_RUN_STATUSES,
  type SoftwareUpdateRunStatus,
} from '@marinoscar/platform-contract/software-update';

import { PLATFORM_PRISMA } from '../core/index';
import { NotificationsService } from '../notifications/index';
import type { SoftwareUpdatePrisma, SoftwareUpdateRunRow } from './data/software-update-db';
import { SOFTWARE_UPDATE_NOTIFICATION_EVENTS } from './software-update.constants';

/** The statuses a run can still leave. @internal */
export const ACTIVE_STATUSES: readonly string[] = ACTIVE_SOFTWARE_UPDATE_RUN_STATUSES;

/** The final statuses. @internal */
export const FINAL_STATUSES: readonly string[] = ['succeeded', 'failed', 'cancelled', 'lost'];

/**
 * What a notification of a final run carries.
 *
 * @stability experimental
 */
export interface SoftwareUpdateNotificationData {
  /** The run id. */
  runId: string;
  /** `succeeded`, `failed`, `cancelled` or `lost`. */
  status: string;
  /** The version before the update, when known. */
  fromVersion: string | null;
  /** The version after a successful update, when known. */
  toVersion: string | null;
  /** The commit deployed after a successful update. */
  toSha: string | null;
  /** False when a successful update found nothing new. */
  changed: boolean | null;
  /** The failure's code, when there is one. */
  errorCode: string | null;
  /** The failure's message, when there is one. */
  errorMessage: string | null;
}

/** Whether a status is one of the four final ones. @stability experimental */
export function isFinalStatus(status: string): boolean {
  return FINAL_STATUSES.includes(status);
}

/**
 * Conditional transitions of `software_update_runs`.
 *
 * @stability experimental
 */
@Injectable()
export class SoftwareUpdateRunStore {
  private readonly logger = new Logger(SoftwareUpdateRunStore.name);

  constructor(
    @Inject(PLATFORM_PRISMA) private readonly prisma: SoftwareUpdatePrisma,
    private readonly notifications: NotificationsService,
  ) {}

  /** One run by id, or `null`. */
  find(id: string): Promise<SoftwareUpdateRunRow | null> {
    return this.prisma.softwareUpdateRun.findUnique({ where: { id } });
  }

  /** The active run (queued to running), or `null`. A read for a nicer message and the reconciler; never the guard. */
  findActive(): Promise<SoftwareUpdateRunRow | null> {
    return this.prisma.softwareUpdateRun.findFirst({ where: { status: { in: [...ACTIVE_STATUSES] } }, orderBy: { createdAt: 'desc' } });
  }

  /** Every active run, oldest first. */
  findAllActive(): Promise<SoftwareUpdateRunRow[]> {
    return this.prisma.softwareUpdateRun.findMany({ where: { status: { in: [...ACTIVE_STATUSES] } }, orderBy: { createdAt: 'asc' } });
  }

  /**
   * Moves a run between NON-final statuses, only while it is in one of
   * `from`, with extra column values.
   *
   * @returns whether this call made the transition.
   */
  async transition(
    id: string,
    from: readonly SoftwareUpdateRunStatus[],
    to: SoftwareUpdateRunStatus,
    patch: Record<string, unknown> = {},
  ): Promise<boolean> {
    const result = await this.prisma.softwareUpdateRun.updateMany({
      where: { id, status: { in: [...from] } },
      data: { ...patch, status: to },
    });
    return result.count > 0;
  }

  /** Updates columns of a run while it is still active (progress, steps, heartbeat). */
  async patchActive(id: string, patch: Record<string, unknown>): Promise<boolean> {
    const result = await this.prisma.softwareUpdateRun.updateMany({
      where: { id, status: { in: [...ACTIVE_STATUSES] } },
      data: patch,
    });
    return result.count > 0;
  }

  /**
   * Settles a run: moves it from an active status (any of `from`, default all
   * active) to a final one and, when this call won, notifies the requester.
   *
   * @returns whether this call settled the run.
   */
  async finish(
    id: string,
    to: Extract<SoftwareUpdateRunStatus, 'succeeded' | 'failed' | 'cancelled' | 'lost'>,
    patch: Record<string, unknown> = {},
    from: readonly SoftwareUpdateRunStatus[] = ACTIVE_SOFTWARE_UPDATE_RUN_STATUSES,
  ): Promise<boolean> {
    const won = await this.transition(id, from, to, { finishedAt: new Date(), ...patch });
    if (!won) return false;
    await this.announce(id);
    return true;
  }

  /** Raises `software_update.succeeded` or `.failed` to the requester. Never throws. */
  private async announce(id: string): Promise<void> {
    try {
      const run = await this.find(id);
      if (run === null || run.requestedById === null) return;
      const error = (run.lastError ?? null) as { code?: string; message?: string } | null;
      const data: SoftwareUpdateNotificationData = {
        runId: run.id,
        status: run.status,
        fromVersion: run.fromVersion,
        toVersion: run.toVersion,
        toSha: run.toSha,
        changed: run.changed,
        errorCode: error?.code ?? null,
        errorMessage: error?.message ?? null,
      };
      const event =
        run.status === 'succeeded'
          ? SOFTWARE_UPDATE_NOTIFICATION_EVENTS.SUCCEEDED
          : SOFTWARE_UPDATE_NOTIFICATION_EVENTS.FAILED;
      await this.notifications.notify(event, run.requestedById, data);
    } catch (error) {
      this.logger.warn(`Could not notify about software update run ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
