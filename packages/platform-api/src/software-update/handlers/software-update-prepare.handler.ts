// =============================================================================
// `software_update.prepare` (epic #1228, story #1232)
// =============================================================================
//
// The part of an update the API does: the optional backup, then the signed
// request into the spool. SERVER-ONLY (no `nodeResultSchema`): it holds the
// runner secret and writes the host's spool, neither of which a worker node
// may ever see.
//
// `{ maxRuntimeMs: 3 h, maxAttempts: 1 }`: a backup can take a long time, and
// re-running a prepare that half-ran is never right (the run row says what
// happened; a retry would re-take the backup).
//
// HAND-OFF ORDER. The run moves `queued|backing_up -> handed_off` FIRST, as a
// conditional update, and the request file is written second. A cancel racing
// this is a conditional update on the same statuses, so exactly one wins: a
// cancelled run never gets a request file.
// =============================================================================

import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { updateOptionsSchema, type RunnerRequestPayload } from '@marinoscar/platform-contract/software-update';

import { JobHandlerRegistry, type Job, type JobExecutionProfile, type JobHandler } from '../../jobs/index';
import { SOFTWARE_UPDATE_BACKUP, type SoftwareUpdateBackup } from '../ports';
import {
  BACKUP_POLL_MS,
  SOFTWARE_UPDATE_ERROR_CODES as CODES,
  SOFTWARE_UPDATE_PREPARE_TYPE,
} from '../software-update.constants';
import type { SoftwareUpdateRunRow } from '../data/software-update-db';
import { SoftwareUpdateRunStore } from '../software-update-runs.store';
import { SoftwareUpdateSpool } from '../software-update-spool.service';
import { signEnvelope } from '../signing';
import { writeRequestFile } from '../spool';

/**
 * Runs the backup (when asked) and hands the update to the host runner.
 *
 * @stability experimental
 */
@Injectable()
export class SoftwareUpdatePrepareHandler implements JobHandler, OnModuleInit {
  private readonly logger = new Logger(SoftwareUpdatePrepareHandler.name);

  readonly type = SOFTWARE_UPDATE_PREPARE_TYPE;
  readonly label = 'Software update: prepare';
  readonly profile: JobExecutionProfile = { maxRuntimeMs: 3 * 60 * 60_000, maxAttempts: 1 };

  /** Milliseconds between polls of the backup port. A test seam. */
  protected backupPollMs = BACKUP_POLL_MS;

  constructor(
    private readonly registry: JobHandlerRegistry,
    private readonly store: SoftwareUpdateRunStore,
    private readonly spool: SoftwareUpdateSpool,
    @Optional() @Inject(SOFTWARE_UPDATE_BACKUP) private readonly backup?: SoftwareUpdateBackup,
  ) {}

  /** Registers the handler with the job registry. */
  onModuleInit(): void {
    this.registry.register(this);
  }

  /** Never throws for a run's own failure: it is recorded on the run. Throws only when the database is unreadable. */
  async process(job: Job): Promise<void> {
    const runId = job.subjectId ?? (job.payload as { runId?: string } | null)?.runId;
    if (typeof runId !== 'string') return;

    const run = await this.store.find(runId);
    if (run === null || run.status !== 'queued') {
      this.logger.log(`Prepare job ${job.id}: run ${runId} is ${run?.status ?? 'gone'}; nothing to do`);
      return;
    }

    try {
      if (run.backupFirst && !(await this.takeBackup(run))) return;
      await this.handOff(run);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Prepare of software update ${runId} failed: ${message}`);
      await this.fail(runId, CODES.PREPARE_FAILED, `The update could not be prepared: ${message}`);
    }
  }

  /** @returns false when the run ended (failed or cancelled) and the hand-off must not happen. */
  private async takeBackup(run: SoftwareUpdateRunRow): Promise<boolean> {
    if (this.backup === undefined) {
      await this.fail(run.id, CODES.BACKUP_UNAVAILABLE, 'A backup was requested but no database backup is available for software updates. Untick "Back up first" to update without one.');
      return false;
    }
    const availability = await this.backup.availability();
    if (!availability.available || run.requestedById === null) {
      await this.fail(
        run.id,
        CODES.BACKUP_UNAVAILABLE,
        `A backup was requested but cannot be taken: ${availability.reason ?? 'the backup is unavailable'}. Untick "Back up first" to update without one.`,
      );
      return false;
    }

    let backupRunId: string;
    try {
      backupRunId = (await this.backup.start({ userId: run.requestedById })).backupRunId;
    } catch (error) {
      await this.fail(run.id, CODES.BACKUP_FAILED, `The backup could not be started: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    if (!(await this.store.transition(run.id, ['queued'], 'backing_up', { phase: 'backup', backupRunId }))) return false; // cancelled meanwhile

    for (;;) {
      await this.sleep(this.backupPollMs);
      const current = await this.store.find(run.id);
      if (current === null || current.status !== 'backing_up') return false; // cancelled
      const state = await this.backup.status(backupRunId);
      if (state === 'succeeded') return true;
      if (state === 'failed') {
        await this.fail(run.id, CODES.BACKUP_FAILED, 'The database backup taken before the update failed. The application was not updated.', ['backing_up']);
        return false;
      }
    }
  }

  private async handOff(run: SoftwareUpdateRunRow): Promise<void> {
    const layout = this.spool.layout();
    const secret = this.spool.secret();
    if (layout === undefined || secret === undefined) {
      await this.fail(run.id, CODES.NOT_CONFIGURED, 'The update spool or the runner secret is not configured for this API.');
      return;
    }

    if (!(await this.store.transition(run.id, ['queued', 'backing_up'], 'handed_off', { phase: 'handed_off', handedOffAt: new Date() }))) {
      return; // cancelled
    }

    const options = updateOptionsSchema.parse(run.options ?? {});
    const payload: RunnerRequestPayload = {
      v: 1,
      kind: 'update',
      runId: run.id,
      issuedAt: new Date().toISOString(),
      requestedBy: {
        userId: run.requestedById ?? 'unknown',
        credentialKind: run.credentialKind as 'session' | 'pat' | 'oauth',
      },
      update: {
        ...(run.ref !== null ? { ref: run.ref } : {}),
        ...(run.appVersion !== null ? { appVersion: run.appVersion } : {}),
        ...(run.noVersionBump ? { noVersionBump: true } : {}),
        options,
      },
    };

    try {
      writeRequestFile(layout, run.id, signEnvelope(payload, secret));
    } catch (error) {
      await this.fail(
        run.id,
        CODES.SPOOL_WRITE_FAILED,
        `The request could not be written to the update spool: ${error instanceof Error ? error.message : String(error)}`,
        ['handed_off'],
      );
    }
  }

  private async fail(runId: string, code: string, message: string, from: Parameters<SoftwareUpdateRunStore['finish']>[3] = ['queued', 'backing_up']): Promise<void> {
    await this.store.finish(runId, 'failed', { phase: 'failed', lastError: { code, message } }, from);
  }

  /** Waits `ms`. A test seam. */
  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
