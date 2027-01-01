import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { startSoftwareUpdateRequestSchema } from '@marinoscar/platform-contract/software-update';

import { spoolLayout, writeRequestFile } from '../../src/software-update/spool';
import { signEnvelope } from '../../src/software-update/signing';
import { harness, makeRow, runnerStatus, SECRET, USER_ID, writeCheck, writeDeployed, writeStatus } from './support';

const actor = { userId: USER_ID, credentialKind: 'pat' } as const;
const body = startSoftwareUpdateRequestSchema.parse({ confirmation: 'UPDATE', backupFirst: false });

describe('SoftwareUpdateService.startRun', () => {
  it('records a queued run, queues the prepare job against it, and audits the start', async () => {
    const h = harness();
    const run = await h.service.startRun({ ...body, ref: 'main', options: { force: true } }, actor);
    expect(run).toMatchObject({ status: 'queued', credentialKind: 'pat', requestedById: USER_ID, ref: 'main', options: { force: true }, backupFirst: false });
    expect(h.prisma.enqueued).toEqual([{ type: 'software_update.prepare', reason: 'backfill', subjectType: 'software_update_run', subjectId: run.id, payload: { runId: run.id } }]);
    expect(h.prisma.rows[0]!.jobId).not.toBeNull();
    expect(h.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'software_update:start', actorUserId: USER_ID, targetId: run.id }));
  });

  it('409 NOT_CONFIGURED without a spool directory or with a short secret', async () => {
    for (const h of [harness({ spoolDir: null }), harness({ secret: 'too-short' }), harness({ secret: undefined })]) {
      await expect(h.service.startRun(body, actor)).rejects.toMatchObject({ status: 409, response: { code: 'NOT_CONFIGURED' } });
      expect(h.prisma.rows).toHaveLength(0);
    }
  });

  it('409 RUNNER_NOT_INSTALLED when runner.json is absent, naming the CLI command', async () => {
    const h = harness({ installed: false });
    await expect(h.service.startRun(body, actor)).rejects.toMatchObject({
      status: 409,
      response: { code: 'RUNNER_NOT_INSTALLED', message: expect.stringContaining('appctl deploy runner install') },
    });
  });

  it('409 SOFTWARE_UPDATE_ACTIVE when the unique index refuses a second active run, naming the winner', async () => {
    const h = harness();
    const first = await h.service.startRun(body, actor);
    await expect(h.service.startRun(body, actor)).rejects.toMatchObject({
      status: 409,
      response: { code: 'SOFTWARE_UPDATE_ACTIVE', details: { activeRunId: first.id } },
    });
    expect(h.prisma.rows).toHaveLength(1);
  });

  it('treats a raw 23505 as the same conflict, and rethrows any other database error', async () => {
    const h = harness();
    h.prisma.softwareUpdateRun.create = async () => {
      throw Object.assign(new Error('duplicate key'), { code: '23505' });
    };
    await expect(h.service.startRun(body, actor)).rejects.toMatchObject({ status: 409, response: { code: 'SOFTWARE_UPDATE_ACTIVE' } });
    h.prisma.softwareUpdateRun.create = async () => {
      throw new Error('connection reset');
    };
    await expect(h.service.startRun(body, actor)).rejects.toThrow('connection reset');
  });

  it('can start again once the previous run is final', async () => {
    const h = harness();
    const first = await h.service.startRun(body, actor);
    h.prisma.rows.find((r) => r.id === first.id)!.status = 'succeeded';
    await expect(h.service.startRun(body, actor)).resolves.toMatchObject({ status: 'queued' });
  });
});

describe('SoftwareUpdateService.startRun release version', () => {
  const start = (h: ReturnType<typeof harness>, appVersion: string, ref?: string) =>
    h.service.startRun({ ...body, appVersion, ...(ref === undefined ? {} : { ref }) }, actor);

  it('refuses a version at or below the floor of the check, writing nothing', async () => {
    const h = harness();
    writeDeployed(h.dir, '1.4.0');
    writeCheck(h.dir, { versionFloor: '1.6.0', suggestedVersion: '1.7.0' });
    for (const version of ['1.6.0', '1.5.9']) {
      await expect(start(h, version)).rejects.toMatchObject({
        status: 400,
        response: {
          code: 'SOFTWARE_UPDATE_VERSION_NOT_NEWER',
          message: expect.stringContaining('Use 1.7.0'),
          details: { floor: '1.6.0', suggestedVersion: '1.7.0' },
        },
      });
    }
    expect(h.prisma.rows).toHaveLength(0);
    expect(h.enqueueWithin).not.toHaveBeenCalled();
    expect(h.audit.record).not.toHaveBeenCalled();
    await expect(start(h, '1.6.1')).resolves.toMatchObject({ status: 'queued', appVersion: '1.6.1' });
  });

  it('falls back to the deployed version for a runner without versionFloor, whatever it suggested', async () => {
    const h = harness();
    writeDeployed(h.dir, '1.4.0');
    writeCheck(h.dir, { suggestedVersion: '1.3.0' });
    await expect(start(h, '1.4.0')).rejects.toMatchObject({
      response: { details: { floor: '1.4.0', suggestedVersion: '1.4.1' } },
    });
    await expect(start(h, '1.4.1')).resolves.toMatchObject({ status: 'queued' });
  });

  it('ignores the floor of a failed check or of another ref', async () => {
    for (const check of [{ ok: false }, { remote: { ref: 'other', sha: 'c'.repeat(40), commitsBehind: 0, latestTags: [] } }]) {
      const h = harness();
      writeDeployed(h.dir, '1.4.0');
      writeCheck(h.dir, { versionFloor: '2.0.0', ...check });
      await expect(start(h, '1.5.0')).resolves.toMatchObject({ status: 'queued' });
    }
  });

  it('uses the floor of the check of the requested ref', async () => {
    const h = harness();
    writeDeployed(h.dir, '1.4.0');
    writeCheck(h.dir, { versionFloor: '2.0.0' }, 'release');
    await expect(start(h, '1.5.0', 'release')).rejects.toMatchObject({ response: { details: { floor: '2.0.0', suggestedVersion: '2.0.1' } } });
  });
});

describe('request body validation (the contract schema behind the DTO)', () => {
  const parse = (input: unknown) => startSoftwareUpdateRequestSchema.safeParse(input);

  it('refuses a wrong or missing confirmation', () => {
    expect(parse({ confirmation: 'update' }).success).toBe(false);
    expect(parse({}).success).toBe(false);
    expect(parse({ confirmation: 'UPDATE' }).success).toBe(true);
  });

  it('refuses a bad ref, a bad version, both a version and no-bump, and an unknown or CLI-only option', () => {
    expect(parse({ confirmation: 'UPDATE', ref: '--upload-pack=evil' }).success).toBe(false);
    expect(parse({ confirmation: 'UPDATE', ref: 'a..b' }).success).toBe(false);
    expect(parse({ confirmation: 'UPDATE', appVersion: 'one' }).success).toBe(false);
    expect(parse({ confirmation: 'UPDATE', appVersion: '1.2.3', noVersionBump: true }).success).toBe(false);
    expect(parse({ confirmation: 'UPDATE', options: { allowSuperuser: true } }).success).toBe(false);
    expect(parse({ confirmation: 'UPDATE', extra: 1 }).success).toBe(false);
  });

  it('defaults backupFirst to true', () => {
    expect(parse({ confirmation: 'UPDATE' })).toMatchObject({ success: true, data: { backupFirst: true } });
  });
});

describe('SoftwareUpdateService.startCheck', () => {
  it('writes a signed check request and audits it', async () => {
    const h = harness();
    const { runId } = await h.service.startCheck(actor);
    expect(existsSync(join(h.dir, 'requests', `${runId}.json`))).toBe(true);
    expect(h.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'software_update:check', targetId: runId }));
  });

  it('puts the ref in the signed payload only when it differs from the deployed one', async () => {
    const h = harness();
    writeDeployed(h.dir, '1.4.0', 'main');
    const payload = async (request?: { ref?: string }) => {
      const { runId } = await h.service.startCheck(actor, request);
      return JSON.parse(readFileSync(join(h.dir, 'requests', `${runId}.json`), 'utf8')).payload;
    };
    expect(await payload()).not.toHaveProperty('check');
    expect(await payload({})).not.toHaveProperty('check');
    expect(await payload({ ref: 'main' })).not.toHaveProperty('check');
    expect((await payload({ ref: 'release' })).check).toEqual({ ref: 'release' });
  });

  it('409s when not configured or the runner is not installed', async () => {
    await expect(harness({ spoolDir: null }).service.startCheck(actor)).rejects.toMatchObject({ response: { code: 'NOT_CONFIGURED' } });
    await expect(harness({ installed: false }).service.startCheck(actor)).rejects.toMatchObject({ response: { code: 'RUNNER_NOT_INSTALLED' } });
  });
});

describe('SoftwareUpdateService.cancelRun', () => {
  it('cancels a queued run at once and audits it', async () => {
    const h = harness();
    const row = makeRow({ status: 'queued' });
    h.prisma.rows.push(row);
    const run = await h.service.cancelRun(row.id, actor);
    expect(run).toMatchObject({ status: 'cancelled', lastError: { code: 'CANCELLED' } });
    expect(h.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'software_update:cancel' }));
  });

  it('moves an unclaimed request out of the runner\'s way and cancels a handed-off run', async () => {
    const h = harness();
    const row = makeRow({ status: 'handed_off', handedOffAt: new Date() });
    h.prisma.rows.push(row);
    writeRequestFile(spoolLayout(h.dir), row.id, signEnvelope({ v: 1, kind: 'update', runId: row.id, issuedAt: new Date().toISOString(), requestedBy: { userId: USER_ID, credentialKind: 'session' }, update: { options: {} } }, SECRET));
    await h.service.cancelRun(row.id, actor);
    expect(row.status).toBe('cancelled');
    expect(existsSync(join(h.dir, 'requests', `${row.id}.json`))).toBe(false);
    expect(existsSync(join(h.dir, 'requests', `${row.id}.cancel`))).toBe(false);
  });

  it('writes the cancel file for a run the runner has started, and leaves its status to the runner', async () => {
    const h = harness();
    const row = makeRow({ status: 'running' });
    h.prisma.rows.push(row);
    writeStatus(h.dir, row.id, runnerStatus(row.id));
    const run = await h.service.cancelRun(row.id, actor);
    expect(existsSync(join(h.dir, 'requests', `${row.id}.cancel`))).toBe(true);
    expect(run.status).toBe('running');
  });

  it('409s a finished run and 404s an unknown one', async () => {
    const h = harness();
    const row = makeRow({ status: 'succeeded' });
    h.prisma.rows.push(row);
    await expect(h.service.cancelRun(row.id, actor)).rejects.toMatchObject({ status: 409, response: { code: 'SOFTWARE_UPDATE_RUN_FINISHED' } });
    await expect(h.service.cancelRun('44444444-4444-4444-8444-444444444444', actor)).rejects.toMatchObject({ status: 404 });
  });
});

describe('SoftwareUpdateService reads', () => {
  it('getStatus reports runner, configuration, the reconciled active run and backup availability', async () => {
    const h = harness();
    const row = makeRow({ status: 'handed_off', handedOffAt: new Date() });
    h.prisma.rows.push(row);
    writeStatus(h.dir, row.id, runnerStatus(row.id));
    const status = await h.service.getStatus();
    expect(status.configured).toBe(true);
    expect(status.runner.installed).toBe(true);
    expect(status.activeRun).toMatchObject({ id: row.id, status: 'running' });
    expect(status.backup.available).toBe(false); // no port bound
  });

  it('getStatus is not configured, not installed and has no active run on an empty deployment', async () => {
    const h = harness({ spoolDir: null });
    const status = await h.service.getStatus();
    expect(status).toMatchObject({ configured: false, runner: { installed: false }, deployed: {} });
    expect(status.activeRun).toBeUndefined();
  });

  it('getForm offers the options, steps and confirmation, and pre-unticks the backup when none is available', async () => {
    const h = harness();
    const form = await h.service.getForm();
    expect(form.confirmation).toBe('UPDATE');
    expect(form.options.map((o) => o.option)).toContain('maintenance');
    expect(form.steps.length).toBeGreaterThan(3);
    expect(form.defaults.backupFirst).toBe(false);
  });

  it('getForm offers the backup when the port says it is available', async () => {
    const h = harness({ backup: { availability: async () => ({ available: true }), start: jest.fn(), status: jest.fn() } });
    expect((await h.service.getForm()).defaults.backupFirst).toBe(true);
  });

  it('getForm never offers a version that starting would refuse', async () => {
    const h = harness();
    writeDeployed(h.dir, '1.4.0');
    expect((await h.service.getForm()).defaults.appVersion).toBeUndefined();

    writeCheck(h.dir, { suggestedVersion: '1.3.1' }); // stale, from an older runner
    expect((await h.service.getForm()).defaults.appVersion).toBe('1.4.1');

    writeCheck(h.dir, { suggestedVersion: '1.6.0', versionFloor: '1.6.0' });
    expect((await h.service.getForm()).defaults.appVersion).toBe('1.6.1');

    writeCheck(h.dir, { suggestedVersion: '1.7.0', versionFloor: '1.6.0' });
    expect((await h.service.getForm()).defaults.appVersion).toBe('1.7.0');
  });

  it('lists runs newest first with paging', async () => {
    const h = harness();
    for (let i = 0; i < 3; i += 1) h.prisma.rows.push(makeRow({ status: 'succeeded', createdAt: new Date(2026, 11, 1 + i) }));
    const page = await h.service.listRuns({ page: 1, pageSize: 2 });
    expect(page).toMatchObject({ total: 3, page: 1, pageSize: 2, totalPages: 2 });
    expect(page.items.map((r) => r.createdAt)).toEqual([new Date(2026, 11, 3).toISOString(), new Date(2026, 11, 2).toISOString()]);
  });
});
