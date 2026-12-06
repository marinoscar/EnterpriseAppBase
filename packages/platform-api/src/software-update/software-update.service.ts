// =============================================================================
// SoftwareUpdateService: the admin routes' logic (epic #1228, story #1232)
// =============================================================================
//
// Why a spool and not a call: the update needs git, docker compose, the shared
// proxy and the host's git credentials, and it recreates the `api` container
// partway through. So this service never runs it. `startRun` records a run and
// queues `software_update.prepare`, which drops a SIGNED request into the
// spool; a systemd `.path` unit on the host runs the app's own CLI, which
// verifies the request and calls `runUpdate` in-process.
//
// ONE ACTIVE RUN is enforced by a partial unique index on the table, never by
// a pre-check: `startRun` inserts and catches the violation. The read that
// follows only names the winner for a nicer message.
// =============================================================================

import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  EVENTS_PAGE_MAX,
  SOFTWARE_UPDATE_CONFIRMATION,
  UPDATE_FORM_OPTIONS,
  UPDATE_STEPS,
  type CheckResult,
  type SoftwareUpdateEventsResponse,
  type SoftwareUpdateForm,
  type SoftwareUpdateRun,
  type SoftwareUpdateRunListQuery,
  type SoftwareUpdateStatus,
  type StartSoftwareUpdateRequest,
} from '@marinoscar/platform-contract/software-update';

import { AUDIT_SINK, PLATFORM_PRISMA, type AuditSink } from '../core/index';
import { readDeployInfo, resolveDeployInfoPath } from '../host/index';
import { JobsService } from '../jobs/index';
import type { SoftwareUpdatePrisma } from './data/software-update-db';
import type { SoftwareUpdateCheckStarted } from './dto/software-update.dto';
import { SOFTWARE_UPDATE_BACKUP, type SoftwareUpdateBackup } from './ports';
import {
  SoftwareUpdateActiveError,
  SoftwareUpdateNotConfiguredError,
  SoftwareUpdateRunFinishedError,
  SoftwareUpdateRunNotFoundError,
  SoftwareUpdateRunnerNotInstalledError,
} from './software-update.errors';
import {
  SOFTWARE_UPDATE_AUDIT,
  SOFTWARE_UPDATE_AUDIT_TARGET_TYPE,
  SOFTWARE_UPDATE_PREPARE_TYPE,
  SOFTWARE_UPDATE_SUBJECT_TYPE,
} from './software-update.constants';
import { toSoftwareUpdateRun } from './software-update-run.mapper';
import { SoftwareUpdateReconciler } from './software-update-reconciler.service';
import { SoftwareUpdateRunStore, isFinalStatus } from './software-update-runs.store';
import { SoftwareUpdateSpool } from './software-update-spool.service';
import { signEnvelope } from './signing';
import {
  abandonRequestFile,
  readCheckResult,
  readEvents,
  readRunnerInfo,
  readRunStatus,
  writeCancelFile,
  writeRequestFile,
} from './spool';

/** Who is asking: the account and how it authenticated. @stability experimental */
export interface SoftwareUpdateActor {
  /** The user id. */
  userId: string;
  /** `session`, `pat` or `oauth`. */
  credentialKind: 'session' | 'pat' | 'oauth';
}

/** A page of runs. @stability experimental */
export interface SoftwareUpdateRunPage {
  /** The runs, newest first. */
  items: SoftwareUpdateRun[];
  /** All runs. */
  total: number;
  /** The page. */
  page: number;
  /** The page size. */
  pageSize: number;
  /** The number of pages. */
  totalPages: number;
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  // Prisma wraps the partial unique index as P2002; a raw driver error is 23505.
  return code === 'P2002' || code === '23505';
}

/**
 * The admin routes' logic.
 *
 * @stability experimental
 */
@Injectable()
export class SoftwareUpdateService {
  private readonly logger = new Logger(SoftwareUpdateService.name);

  constructor(
    @Inject(PLATFORM_PRISMA) private readonly prisma: SoftwareUpdatePrisma,
    @Inject(AUDIT_SINK) private readonly audit: AuditSink,
    private readonly jobs: JobsService,
    private readonly store: SoftwareUpdateRunStore,
    private readonly spool: SoftwareUpdateSpool,
    private readonly reconciler: SoftwareUpdateReconciler,
    @Optional() @Inject(SOFTWARE_UPDATE_BACKUP) private readonly backup?: SoftwareUpdateBackup,
  ) {}

  // ---- GET / ----------------------------------------------------------------

  /** The page header: runner, deployed revision, latest check, active run, backup, configured. */
  async getStatus(): Promise<SoftwareUpdateStatus> {
    const layout = this.spool.layout();
    const configured = this.spool.configured();

    let runner: SoftwareUpdateStatus['runner'];
    if (layout === undefined) {
      runner = { installed: false, problem: 'The update spool directory is not available to the API.' };
    } else {
      const read = readRunnerInfo(layout);
      runner = {
        installed: read.info !== undefined,
        ...(read.info !== undefined ? { info: read.info } : {}),
        ...(read.problem !== undefined ? { problem: read.problem } : {}),
      };
    }

    const lastCheck = layout !== undefined ? readCheckResult(layout) : undefined;
    const active = await this.store.findActive();
    let activeRun: SoftwareUpdateRun | undefined;
    if (active !== null) {
      await this.reconciler.reconcile(active.id);
      const fresh = await this.store.find(active.id);
      if (fresh !== null && !isFinalStatus(fresh.status)) activeRun = toSoftwareUpdateRun(fresh);
    }

    return {
      runner,
      deployed: await this.deployed(),
      ...(lastCheck !== undefined ? { lastCheck } : {}),
      ...(activeRun !== undefined ? { activeRun } : {}),
      backup: await this.backupAvailability(),
      configured,
    };
  }

  // ---- GET /form ------------------------------------------------------------

  /** The form's defaults, options and steps. */
  async getForm(): Promise<SoftwareUpdateForm> {
    const deployed = await this.deployed();
    const layout = this.spool.layout();
    const check: CheckResult | undefined = layout !== undefined ? readCheckResult(layout) : undefined;
    const backup = await this.backupAvailability();
    return {
      defaults: {
        ...(deployed.ref !== undefined ? { ref: deployed.ref } : {}),
        ...(check?.suggestedVersion !== undefined ? { appVersion: check.suggestedVersion } : {}),
        backupFirst: backup.available,
      },
      options: UPDATE_FORM_OPTIONS.map((option) => ({ ...option })),
      steps: UPDATE_STEPS.map((step) => ({ ...step })),
      confirmation: SOFTWARE_UPDATE_CONFIRMATION,
    };
  }

  // ---- POST /check ----------------------------------------------------------

  /** Writes a `check` request. One file write, no job. */
  async startCheck(actor: SoftwareUpdateActor): Promise<SoftwareUpdateCheckStarted> {
    const { layout, secret } = this.requireReady();
    const runId = randomUUID();
    writeRequestFile(
      layout,
      runId,
      signEnvelope(
        {
          v: 1,
          kind: 'check',
          runId,
          issuedAt: new Date().toISOString(),
          requestedBy: { userId: actor.userId, credentialKind: actor.credentialKind },
        },
        secret,
      ),
    );
    await this.audit.record({
      action: SOFTWARE_UPDATE_AUDIT.CHECK,
      actorUserId: actor.userId,
      targetType: SOFTWARE_UPDATE_AUDIT_TARGET_TYPE,
      targetId: runId,
      meta: { credentialKind: actor.credentialKind },
    });
    return { runId };
  }

  // ---- POST /runs -----------------------------------------------------------

  /**
   * Records a run and queues its prepare job.
   *
   * @throws {@link SoftwareUpdateNotConfiguredError}, {@link SoftwareUpdateRunnerNotInstalledError} (409), {@link SoftwareUpdateActiveError} (409).
   */
  async startRun(body: StartSoftwareUpdateRequest, actor: SoftwareUpdateActor): Promise<SoftwareUpdateRun> {
    this.requireReady();
    const deployed = await this.deployed();
    const id = randomUUID();

    try {
      const row = await this.prisma.$transaction(async (tx) => {
        // The insert IS the guard: the partial unique index on active statuses
        // refuses a second active run, and the violation rolls this back.
        await tx.softwareUpdateRun.create({
          data: {
            id,
            status: 'queued',
            phase: 'queued',
            requestedById: actor.userId,
            credentialKind: actor.credentialKind,
            ref: body.ref ?? null,
            appVersion: body.appVersion ?? null,
            noVersionBump: body.noVersionBump ?? false,
            options: body.options ?? {},
            backupFirst: body.backupFirst,
            fromVersion: deployed.version ?? null,
            fromSha: deployed.commitSha ?? null,
          },
        });
        const job = await this.jobs.enqueueWithin(tx, {
          type: SOFTWARE_UPDATE_PREPARE_TYPE,
          reason: 'backfill',
          subjectType: SOFTWARE_UPDATE_SUBJECT_TYPE,
          subjectId: id,
          payload: { runId: id },
        });
        return tx.softwareUpdateRun.update({ where: { id }, data: { jobId: job.id } });
      });

      await this.audit.record({
        action: SOFTWARE_UPDATE_AUDIT.START,
        actorUserId: actor.userId,
        targetType: SOFTWARE_UPDATE_AUDIT_TARGET_TYPE,
        targetId: id,
        meta: {
          credentialKind: actor.credentialKind,
          ref: body.ref ?? null,
          appVersion: body.appVersion ?? null,
          noVersionBump: body.noVersionBump ?? false,
          backupFirst: body.backupFirst,
        },
      });
      return toSoftwareUpdateRun(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        // A read, only to name the run that holds the slot.
        const active = await this.store.findActive();
        throw new SoftwareUpdateActiveError(active?.id ?? null);
      }
      throw error;
    }
  }

  // ---- GET /runs, /runs/:id, /runs/:id/events --------------------------------

  /** Runs, newest first. Active ones are reconciled first. */
  async listRuns(query: SoftwareUpdateRunListQuery): Promise<SoftwareUpdateRunPage> {
    await this.reconciler.reconcile();
    const [rows, total] = await Promise.all([
      this.prisma.softwareUpdateRun.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.softwareUpdateRun.count(),
    ]);
    return {
      items: rows.map(toSoftwareUpdateRun),
      total,
      page: query.page,
      pageSize: query.pageSize,
      totalPages: Math.ceil(total / query.pageSize),
    };
  }

  /** One run, reconciled first. */
  async getRun(id: string): Promise<SoftwareUpdateRun> {
    await this.reconciler.reconcile(id);
    return toSoftwareUpdateRun(await this.requireRun(id));
  }

  /**
   * Events with `seq > after`, at most `limit`. `done` is true when the run is
   * final and nothing more can be read.
   */
  async getEvents(id: string, after: number, limit: number): Promise<SoftwareUpdateEventsResponse> {
    const run = await this.requireRun(id);
    const layout = this.spool.layout();
    const capped = Math.min(Math.max(limit, 1), EVENTS_PAGE_MAX);
    const events = layout !== undefined ? await readEvents(layout, id, after, capped) : [];
    const nextAfter = events.length > 0 ? events[events.length - 1]!.seq : after;
    // Re-read: the run may have settled while the file was read.
    const settled = isFinalStatus((await this.requireRun(run.id)).status);
    const exhausted = events.length < capped;
    return { events, nextAfter, done: settled && exhausted };
  }

  // ---- POST /runs/:id/cancel --------------------------------------------------

  /**
   * Cancels a run. Before hand-off the run is marked `cancelled` and the
   * prepare job stands down; after hand-off an unclaimed request is moved out
   * of the runner's glob, or a `.cancel` file asks the runner to abort.
   *
   * @throws {@link SoftwareUpdateRunNotFoundError}, {@link SoftwareUpdateRunFinishedError} (409).
   */
  async cancelRun(id: string, actor: SoftwareUpdateActor): Promise<SoftwareUpdateRun> {
    const run = await this.requireRun(id);
    if (isFinalStatus(run.status)) throw new SoftwareUpdateRunFinishedError(run.status);

    const cancelled = { phase: 'cancelled', lastError: { code: 'CANCELLED', message: 'The update was cancelled.' } };
    let handled = await this.store.finish(id, 'cancelled', cancelled, ['queued', 'backing_up']);

    if (!handled) {
      // Past hand-off (or it just happened).
      const current = await this.requireRun(id);
      if (isFinalStatus(current.status)) throw new SoftwareUpdateRunFinishedError(current.status);
      const layout = this.spool.layout();
      if (layout === undefined) throw new SoftwareUpdateNotConfiguredError();
      if (current.status === 'handed_off' && readRunStatus(layout, id) === undefined && abandonRequestFile(layout, id)) {
        handled = await this.store.finish(id, 'cancelled', cancelled, ['handed_off']);
      }
      if (!handled) writeCancelFile(layout, id);
    }

    await this.audit.record({
      action: SOFTWARE_UPDATE_AUDIT.CANCEL,
      actorUserId: actor.userId,
      targetType: SOFTWARE_UPDATE_AUDIT_TARGET_TYPE,
      targetId: id,
      meta: { credentialKind: actor.credentialKind, status: run.status },
    });
    return toSoftwareUpdateRun(await this.requireRun(id));
  }

  // ---- internals --------------------------------------------------------------

  private requireReady(): { layout: NonNullable<ReturnType<SoftwareUpdateSpool['layout']>>; secret: string } {
    const layout = this.spool.layout();
    const secret = this.spool.secret();
    if (layout === undefined || secret === undefined) throw new SoftwareUpdateNotConfiguredError();
    if (readRunnerInfo(layout).info === undefined) throw new SoftwareUpdateRunnerNotInstalledError(this.spool.cliName());
    return { layout, secret };
  }

  private async requireRun(id: string): Promise<NonNullable<Awaited<ReturnType<SoftwareUpdateRunStore['find']>>>> {
    const row = await this.store.find(id);
    if (row === null) throw new SoftwareUpdateRunNotFoundError();
    return row;
  }

  private async deployed(): Promise<SoftwareUpdateStatus['deployed']> {
    try {
      const info = await readDeployInfo(resolveDeployInfoPath());
      const app = info.document?.app;
      if (app === undefined) return {};
      return {
        ...(app.version !== null ? { version: app.version } : {}),
        ...(app.commitSha !== null ? { commitSha: app.commitSha } : {}),
        ...(app.ref !== null ? { ref: app.ref } : {}),
        ...(info.document?.updatedAt != null ? { deployedAt: info.document.updatedAt } : {}),
      };
    } catch (error) {
      this.logger.debug(`Could not read the deploy info: ${error instanceof Error ? error.message : String(error)}`);
      return {};
    }
  }

  private async backupAvailability(): Promise<{ available: boolean; reason?: string }> {
    if (this.backup === undefined) return { available: false, reason: 'No database backup is bound to software updates in this deployment.' };
    try {
      return await this.backup.availability();
    } catch (error) {
      return { available: false, reason: error instanceof Error ? error.message : 'The backup availability check failed.' };
    }
  }
}
