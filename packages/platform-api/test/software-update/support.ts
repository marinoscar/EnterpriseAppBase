import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { CheckResult, RunnerInfo, RunnerRunStatus } from '@marinoscar/platform-contract/software-update';

import type { SoftwareUpdateRunRow } from '../../src/software-update/data/software-update-db';
import { resolveSoftwareUpdateModuleOptions } from '../../src/software-update/options';
import { SoftwareUpdateReconciler } from '../../src/software-update/software-update-reconciler.service';
import { SoftwareUpdateRunStore } from '../../src/software-update/software-update-runs.store';
import { SoftwareUpdateService } from '../../src/software-update/software-update.service';
import { SoftwareUpdateSpool } from '../../src/software-update/software-update-spool.service';
import { spoolLayout } from '../../src/software-update/spool';

export const SECRET = 's'.repeat(40);
export const USER_ID = '00000000-0000-4000-8000-0000000000aa';

type Where = { id?: string; status?: { in: string[] } };

function matches(row: SoftwareUpdateRunRow, where: Where | undefined): boolean {
  if (where === undefined) return true;
  if (where.id !== undefined && row.id !== where.id) return false;
  if (where.status !== undefined && !where.status.in.includes(row.status)) return false;
  return true;
}

/** An in-memory `software_update_runs` plus the bits of `jobs` the slice touches. */
export class FakePrisma {
  rows: SoftwareUpdateRunRow[] = [];
  jobs = new Map<string, { id: string; status: string }>();
  enqueued: Array<{ type: string; subjectId?: string | null }> = [];
  /** Set to make the next `create` fail like the partial unique index does. */
  violateOnCreate = false;

  softwareUpdateRun = {
    findUnique: async ({ where }: { where: { id: string } }) => this.rows.find((r) => r.id === where.id) ?? null,
    findFirst: async ({ where }: { where?: Where } = {}) => [...this.rows].reverse().find((r) => matches(r, where)) ?? null,
    findMany: async ({ where, skip = 0, take }: { where?: Where; skip?: number; take?: number } = {}) => {
      const found = this.rows.filter((r) => matches(r, where)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return found.slice(skip, take === undefined ? undefined : skip + take);
    },
    count: async () => this.rows.length,
    create: async ({ data }: { data: Partial<SoftwareUpdateRunRow> }) => {
      if (this.violateOnCreate) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      const active = ['queued', 'backing_up', 'handed_off', 'running'];
      if (this.rows.some((r) => active.includes(r.status))) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      const row = makeRow(data);
      this.rows.push(row);
      return row;
    },
    update: async ({ where, data }: { where: { id: string }; data: Partial<SoftwareUpdateRunRow> }) => {
      const row = this.rows.find((r) => r.id === where.id)!;
      Object.assign(row, data);
      return row;
    },
    updateMany: async ({ where, data }: { where: Where; data: Partial<SoftwareUpdateRunRow> }) => {
      const found = this.rows.filter((r) => matches(r, where));
      for (const row of found) Object.assign(row, data);
      return { count: found.length };
    },
  };

  job = {
    findUnique: async ({ where }: { where: { id: string } }) => this.jobs.get(where.id) ?? null,
  };

  async $transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    // Roll the rows back when the callback throws, like a real transaction.
    const snapshot = this.rows.map((r) => ({ ...r }));
    try {
      return await fn(this);
    } catch (error) {
      this.rows = snapshot;
      throw error;
    }
  }
}

export function makeRow(over: Partial<SoftwareUpdateRunRow> = {}): SoftwareUpdateRunRow {
  const now = new Date();
  return {
    id: randomUUID(),
    status: 'queued',
    phase: null,
    requestedById: USER_ID,
    credentialKind: 'session',
    ref: null,
    appVersion: null,
    noVersionBump: false,
    options: {},
    backupFirst: false,
    backupRunId: null,
    jobId: null,
    fromVersion: null,
    fromSha: null,
    toVersion: null,
    toSha: null,
    changed: null,
    steps: [],
    currentStepId: null,
    progress: null,
    lastEventSeq: 0,
    lastError: null,
    rollback: null,
    journalPath: null,
    createdAt: now,
    handedOffAt: null,
    startedAt: null,
    finishedAt: null,
    heartbeatAt: null,
    updatedAt: now,
    ...over,
  };
}

export interface Harness {
  dir: string;
  prisma: FakePrisma;
  notify: jest.Mock;
  audit: { record: jest.Mock };
  spool: SoftwareUpdateSpool;
  store: SoftwareUpdateRunStore;
  reconciler: SoftwareUpdateReconciler;
  service: SoftwareUpdateService;
  enqueueWithin: jest.Mock;
}

/** A spool in a temp directory with a runner installed (unless `installed: false`). */
export function harness(opts: { installed?: boolean; secret?: string | undefined; backup?: unknown; spoolDir?: string | null } = {}): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'su-spool-'));
  const layout = spoolLayout(dir);
  mkdirSync(layout.requests, { recursive: true });
  mkdirSync(layout.runs, { recursive: true });
  if (opts.installed !== false) writeFileSync(layout.runnerInfo, JSON.stringify(runnerInfo()));
  process.env.DEPLOY_INFO_PATH = join(dir, 'no-deploy-info.json');

  const prisma = new FakePrisma();
  const notify = jest.fn(async () => undefined);
  const audit = { record: jest.fn(async () => undefined) };
  const options = resolveSoftwareUpdateModuleOptions({
    spoolDir: opts.spoolDir === null ? undefined : (opts.spoolDir ?? dir),
    runnerSecret: () => ('secret' in opts ? opts.secret : SECRET),
    cliName: 'appctl',
  });
  const spool = new SoftwareUpdateSpool(options);
  const store = new SoftwareUpdateRunStore(prisma as never, { notify } as never);
  const reconciler = new SoftwareUpdateReconciler(store, spool, prisma as never);
  const enqueueWithin = jest.fn(async (_tx: unknown, input: { type: string; subjectId?: string | null }) => {
    prisma.enqueued.push(input);
    const id = randomUUID();
    prisma.jobs.set(id, { id, status: 'pending' });
    return { id };
  });
  const service = new SoftwareUpdateService(prisma as never, audit, { enqueueWithin } as never, store, spool, reconciler, opts.backup as never);
  return { dir, prisma, notify, audit, spool, store, reconciler, service, enqueueWithin };
}

export function runnerInfo(): RunnerInfo {
  return {
    v: 1,
    cliName: 'appctl',
    cliVersion: '1.0.0',
    cliPath: '/usr/bin/appctl',
    nodePath: '/usr/bin/node',
    deployRoot: '/srv/app',
    unitName: 'app-update',
    installedAt: '2026-12-06T09:00:00.000Z',
  };
}

export function runnerStatus(runId: string, over: Partial<RunnerRunStatus> = {}): RunnerRunStatus {
  const now = new Date().toISOString();
  return {
    v: 1,
    runId,
    kind: 'update',
    state: 'running',
    startedAt: now,
    heartbeatAt: now,
    cliName: 'appctl',
    cliVersion: '1.0.0',
    steps: [{ id: 'fetch', title: 'Fetch the code', state: 'running' }],
    currentStepId: 'fetch',
    eventSeq: 3,
    ...over,
  };
}

/** What the deployment records about itself: version and ref. */
export function writeDeployed(dir: string, version: string, ref = 'main'): void {
  const path = join(dir, 'deploy-info.json');
  writeFileSync(
    path,
    JSON.stringify({
      schema: 1,
      source: 'vps-install',
      installedAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      app: { name: 'app', version, commitSha: 'a'.repeat(40), ref },
    }),
  );
  process.env.DEPLOY_INFO_PATH = path;
}

/** Writes `check.json` the way the runner does. */
export function writeCheck(dir: string, over: Partial<CheckResult> = {}, ref = 'main'): void {
  const check: CheckResult = {
    v: 1,
    runId: randomUUID(),
    checkedAt: new Date().toISOString(),
    ok: true,
    deployed: { ref: 'main', version: '1.4.0' },
    remote: { ref, sha: 'b'.repeat(40), commitsBehind: 1, latestTags: [] },
    ...over,
  };
  writeFileSync(spoolLayout(dir).check, JSON.stringify(check));
}

/** Writes `runs/<id>/status.json` the way the runner does. */
export function writeStatus(dir: string, runId: string, status: RunnerRunStatus): void {
  const runDir = join(dir, 'runs', runId);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'status.json'), JSON.stringify(status));
}
