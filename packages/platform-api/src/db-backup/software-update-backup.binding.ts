// =============================================================================
// The software-update slice's backup port, over this slice (epic #1228, #1232)
// =============================================================================
//
// `@marinoscar/platform-api/software-update` takes the backup that precedes an
// update through its optional `SOFTWARE_UPDATE_BACKUP` port. This is the ready
// binding: it starts a MANUAL backup through the one writer of
// `database_backup_runs` (`DatabaseBackupRunnerService.queueBackup`, the same
// path as `POST /api/admin/db-backup/runs`) and reads that run's status.
//
// It implements the port's shape structurally and imports nothing from the
// software-update slice, so db-backup stays below it in the slice graph. The
// app binds the token to it:
//
//   { provide: SOFTWARE_UPDATE_BACKUP, useExisting: DbBackupSoftwareUpdateBackup }
//
// `DbBackupSoftwareUpdateBackup` is a provider the APP declares (next to the
// binding), not one `DbBackupModule` provides: a deployment that does not
// update from the admin UI carries none of this.
// =============================================================================

import { Inject, Injectable } from '@nestjs/common';

import { PLATFORM_PRISMA } from '../core/index';
import { SystemSettingsService } from '../settings/index';
import type { DbBackupPrisma } from './data/db-backup-db';
import { DatabaseBackupRunnerService } from './db-backup-runner.service';

/** What `availability()` answers. @stability experimental */
export interface SoftwareUpdateBackupAvailability {
  /** True when a backup can be started now. */
  available: boolean;
  /** Why not, when `available` is false. */
  reason?: string;
}

/** What `start()` answers. @stability experimental */
export interface SoftwareUpdateBackupStarted {
  /** The backup run to poll. */
  backupRunId: string;
}

/**
 * Takes a manual database backup for a software update and reports its state.
 *
 * @stability experimental
 */
@Injectable()
export class DbBackupSoftwareUpdateBackup {
  constructor(
    private readonly runner: DatabaseBackupRunnerService,
    private readonly settings: SystemSettingsService,
    @Inject(PLATFORM_PRISMA) private readonly prisma: DbBackupPrisma,
  ) {}

  /** Whether a backup can start now: the configured storage provider must be the active one. Never throws. */
  async availability(): Promise<SoftwareUpdateBackupAvailability> {
    try {
      const policy = await this.settings.getDatabaseBackupPolicy();
      await this.runner.assertStorageProviderUsable(policy.storageProvider);
      return { available: true };
    } catch (error) {
      return { available: false, reason: error instanceof Error ? error.message : 'A database backup cannot be started.' };
    }
  }

  /** Queues a manual backup for `userId`. @throws when one is already running or storage is not usable. */
  async start(input: { userId: string }): Promise<SoftwareUpdateBackupStarted> {
    const { run } = await this.runner.queueBackup({ trigger: 'manual', createdById: input.userId });
    return { backupRunId: run.id };
  }

  /** `completed` is `succeeded`; `failed` and `stale` are `failed`; a vanished run is `failed`. */
  async status(id: string): Promise<'running' | 'succeeded' | 'failed'> {
    const run = await this.prisma.databaseBackupRun.findUnique({ where: { id } });
    if (run === null) return 'failed';
    if (run.status === 'completed') return 'succeeded';
    if (run.status === 'failed' || run.status === 'stale') return 'failed';
    return 'running';
  }
}
