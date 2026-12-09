import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { runnerRequestEnvelopeSchema } from '@marinoscar/platform-contract/software-update';

import { SoftwareUpdatePrepareHandler } from '../../src/software-update/handlers/software-update-prepare.handler';
import { verifyPayloadSignature } from '../../src/software-update/signing';
import { harness, makeRow, SECRET, USER_ID, type Harness } from './support';

class FastHandler extends SoftwareUpdatePrepareHandler {
  protected override backupPollMs = 0;
  protected override sleep(): Promise<void> {
    return Promise.resolve();
  }
}

function build(h: Harness, backup?: unknown): FastHandler {
  return new FastHandler({ register: jest.fn() } as never, h.store, h.spool, backup as never);
}

const job = (runId: string) => ({ id: 'job-1', type: 'software_update.prepare', subjectId: runId, payload: { runId } }) as never;

function request(h: Harness, runId: string) {
  return runnerRequestEnvelopeSchema.parse(JSON.parse(readFileSync(join(h.dir, 'requests', `${runId}.json`), 'utf8')));
}

describe('software_update.prepare', () => {
  it('declares a server-only profile of 3 hours and one attempt', () => {
    const handler = build(harness());
    expect(handler.profile).toEqual({ maxRuntimeMs: 3 * 60 * 60_000, maxAttempts: 1 });
    expect('nodeResultSchema' in handler).toBe(false);
    expect('persistNodeResult' in handler).toBe(false);
  });

  it('without a backup: hands off and writes a request the runner accepts', async () => {
    const h = harness();
    const row = makeRow({ status: 'queued', backupFirst: false, ref: 'v2.0.0', noVersionBump: true, options: { force: true }, credentialKind: 'pat' });
    h.prisma.rows.push(row);
    await build(h).process(job(row.id));

    expect(row).toMatchObject({ status: 'handed_off', phase: 'handed_off' });
    expect(row.handedOffAt).toBeInstanceOf(Date);
    const envelope = request(h, row.id);
    expect(envelope.payload).toMatchObject({
      v: 1,
      kind: 'update',
      runId: row.id,
      requestedBy: { userId: USER_ID, credentialKind: 'pat' },
      update: { ref: 'v2.0.0', noVersionBump: true, options: { force: true } },
    });
    expect(verifyPayloadSignature(envelope.payload, envelope.sig, SECRET)).toBe(true);
    expect(Math.abs(Date.now() - Date.parse(envelope.payload.issuedAt))).toBeLessThan(5_000);
  });

  it('with a backup: runs it, polls until it succeeds, then hands off', async () => {
    const h = harness();
    const states: Array<'running' | 'succeeded'> = ['running', 'running', 'succeeded'];
    const backup = {
      availability: async () => ({ available: true }),
      start: jest.fn(async () => ({ backupRunId: 'backup-1' })),
      status: jest.fn(async () => states.shift() ?? 'succeeded'),
    };
    const row = makeRow({ status: 'queued', backupFirst: true });
    h.prisma.rows.push(row);
    await build(h, backup).process(job(row.id));
    expect(backup.start).toHaveBeenCalledWith({ userId: USER_ID });
    expect(backup.status).toHaveBeenCalledTimes(3);
    expect(row).toMatchObject({ status: 'handed_off', backupRunId: 'backup-1' });
    expect(existsSync(join(h.dir, 'requests', `${row.id}.json`))).toBe(true);
  });

  it('fails BACKUP_FAILED when the backup fails, and writes no request', async () => {
    const h = harness();
    const backup = { availability: async () => ({ available: true }), start: async () => ({ backupRunId: 'b' }), status: async () => 'failed' as const };
    const row = makeRow({ status: 'queued', backupFirst: true });
    h.prisma.rows.push(row);
    await build(h, backup).process(job(row.id));
    expect(row).toMatchObject({ status: 'failed', lastError: { code: 'BACKUP_FAILED' } });
    expect(existsSync(join(h.dir, 'requests', `${row.id}.json`))).toBe(false);
    expect(h.notify).toHaveBeenCalledWith('software_update.failed', USER_ID, expect.anything());
  });

  it('fails BACKUP_UNAVAILABLE when a backup is asked for and the port is unbound or unavailable', async () => {
    for (const backup of [undefined, { availability: async () => ({ available: false, reason: 'storage is not configured' }), start: jest.fn(), status: jest.fn() }]) {
      const h = harness();
      const row = makeRow({ status: 'queued', backupFirst: true });
      h.prisma.rows.push(row);
      await build(h, backup).process(job(row.id));
      expect(row).toMatchObject({ status: 'failed', lastError: { code: 'BACKUP_UNAVAILABLE' } });
      expect(existsSync(join(h.dir, 'requests', `${row.id}.json`))).toBe(false);
    }
  });

  it('stands down when the run is cancelled while the backup runs', async () => {
    const h = harness();
    const row = makeRow({ status: 'queued', backupFirst: true });
    h.prisma.rows.push(row);
    const backup = {
      availability: async () => ({ available: true }),
      start: async () => ({ backupRunId: 'b' }),
      status: jest.fn(async () => {
        await h.store.finish(row.id, 'cancelled'); // the admin cancels mid-backup
        return 'running' as const;
      }),
    };
    await build(h, backup).process(job(row.id));
    expect(row.status).toBe('cancelled');
    expect(existsSync(join(h.dir, 'requests', `${row.id}.json`))).toBe(false);
  });

  it('never writes a request for a run that is no longer queued', async () => {
    const h = harness();
    const row = makeRow({ status: 'cancelled' });
    h.prisma.rows.push(row);
    await build(h).process(job(row.id));
    expect(row.status).toBe('cancelled');
    expect(existsSync(join(h.dir, 'requests', `${row.id}.json`))).toBe(false);
  });

  it('fails SPOOL_WRITE_FAILED when the request cannot be written', async () => {
    const h = harness();
    const row = makeRow({ status: 'queued' });
    h.prisma.rows.push(row);
    // Remove the requests directory so the write fails.
    require('node:fs').rmSync(join(h.dir, 'requests'), { recursive: true });
    await build(h).process(job(row.id));
    expect(row).toMatchObject({ status: 'failed', lastError: { code: 'SPOOL_WRITE_FAILED' } });
  });
});
