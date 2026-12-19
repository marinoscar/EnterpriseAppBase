import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { RUNNER_LOST_AFTER_MS, RUNNER_PICKUP_TIMEOUT_MS } from '@marinoscar/platform-contract/software-update';

import { spoolLayout, writeRequestFile } from '../../src/software-update/spool';
import { signEnvelope } from '../../src/software-update/signing';
import { harness, makeRow, runnerStatus, SECRET, USER_ID, writeStatus, type Harness } from './support';

function seed(h: Harness, over: Parameters<typeof makeRow>[0]) {
  const row = makeRow(over);
  h.prisma.rows.push(row);
  return row;
}

describe('SoftwareUpdateReconciler', () => {
  it('maps a running runner to a running run and copies steps, step, progress and the event cursor', async () => {
    const h = harness();
    const row = seed(h, { status: 'handed_off', handedOffAt: new Date() });
    writeStatus(h.dir, row.id, runnerStatus(row.id, { progress: 'building', eventSeq: 7, journalPath: '/srv/app/journal.json' }));
    await h.reconciler.reconcile(row.id);
    expect(row).toMatchObject({ status: 'running', currentStepId: 'fetch', progress: 'building', lastEventSeq: 7, journalPath: '/srv/app/journal.json' });
    expect(row.steps).toHaveLength(1);
    expect(row.startedAt).toBeInstanceOf(Date);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('maps a succeeded runner to succeeded with the result shas, and notifies the requester once', async () => {
    const h = harness();
    const row = seed(h, { status: 'running', fromSha: 'a'.repeat(40) });
    writeStatus(
      h.dir,
      row.id,
      runnerStatus(row.id, {
        state: 'succeeded',
        finishedAt: new Date().toISOString(),
        result: { changed: true, previousSha: 'a'.repeat(40), commitSha: 'b'.repeat(40), durationMs: 1234 },
      }),
    );
    await h.reconciler.reconcile(row.id);
    await h.reconciler.reconcile(row.id); // a second reconcile is a no-op
    expect(row).toMatchObject({ status: 'succeeded', changed: true, toSha: 'b'.repeat(40), phase: 'done' });
    expect(row.finishedAt).toBeInstanceOf(Date);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledWith('software_update.succeeded', USER_ID, expect.objectContaining({ runId: row.id, status: 'succeeded' }));
  });

  it('maps a failed runner to failed with its error and rollback plan', async () => {
    const h = harness();
    const row = seed(h, { status: 'running' });
    writeStatus(
      h.dir,
      row.id,
      runnerStatus(row.id, { state: 'failed', error: { code: 'UPDATE_FAILED', message: 'build broke' }, rollback: { ref: 'c'.repeat(40), force: true } }),
    );
    await h.reconciler.reconcile(row.id);
    expect(row).toMatchObject({ status: 'failed', lastError: { code: 'UPDATE_FAILED', message: 'build broke' }, rollback: { ref: 'c'.repeat(40), force: true } });
    expect(h.notify).toHaveBeenCalledWith('software_update.failed', USER_ID, expect.objectContaining({ errorCode: 'UPDATE_FAILED' }));
  });

  it('maps a cancelled runner to cancelled (notified as failed)', async () => {
    const h = harness();
    const row = seed(h, { status: 'running' });
    writeStatus(h.dir, row.id, runnerStatus(row.id, { state: 'cancelled' }));
    await h.reconciler.reconcile(row.id);
    expect(row.status).toBe('cancelled');
    expect(h.notify).toHaveBeenCalledWith('software_update.failed', USER_ID, expect.objectContaining({ status: 'cancelled' }));
  });

  it('maps a rejected runner to failed with the runner\'s code', async () => {
    const h = harness();
    const row = seed(h, { status: 'handed_off', handedOffAt: new Date() });
    writeStatus(h.dir, row.id, runnerStatus(row.id, { state: 'rejected', error: { code: 'EXPIRED', message: 'outside its validity window' } }));
    await h.reconciler.reconcile(row.id);
    expect(row).toMatchObject({ status: 'failed', lastError: { code: 'EXPIRED' } });
  });

  it('marks a running run lost when the heartbeat is older than RUNNER_LOST_AFTER_MS', async () => {
    const h = harness();
    const row = seed(h, { status: 'running' });
    const stale = new Date(Date.now() - RUNNER_LOST_AFTER_MS - 60_000).toISOString();
    writeStatus(h.dir, row.id, runnerStatus(row.id, { heartbeatAt: stale }));
    await h.reconciler.reconcile(row.id);
    expect(row).toMatchObject({ status: 'lost', lastError: { code: 'RUNNER_LOST' } });
    expect(h.notify).toHaveBeenCalledWith('software_update.failed', USER_ID, expect.objectContaining({ status: 'lost' }));
  });

  it('keeps a running run running while the heartbeat is fresh', async () => {
    const h = harness();
    const row = seed(h, { status: 'running' });
    writeStatus(h.dir, row.id, runnerStatus(row.id));
    await h.reconciler.reconcile(row.id);
    expect(row.status).toBe('running');
  });

  it('fails a handed-off run the runner never picked up, and moves the request file away', async () => {
    const h = harness();
    const layout = spoolLayout(h.dir);
    const row = seed(h, { status: 'handed_off', handedOffAt: new Date(Date.now() - RUNNER_PICKUP_TIMEOUT_MS - 5_000) });
    writeRequestFile(layout, row.id, signEnvelope({ v: 1, kind: 'update', runId: row.id, issuedAt: new Date().toISOString(), requestedBy: { userId: USER_ID, credentialKind: 'session' }, update: { options: {} } }, SECRET));
    await h.reconciler.reconcile(row.id);
    expect(row).toMatchObject({ status: 'failed', lastError: { code: 'RUNNER_DID_NOT_PICK_UP' } });
    expect(existsSync(join(layout.requests, `${row.id}.json`))).toBe(false);
    expect(existsSync(join(layout.requests, `${row.id}.json.abandoned`))).toBe(true);
  });

  it('also fails a handed-off run with no request file and no status (a rejected request leaves no run directory)', async () => {
    const h = harness();
    const row = seed(h, { status: 'handed_off', handedOffAt: new Date(Date.now() - RUNNER_PICKUP_TIMEOUT_MS - 5_000) });
    await h.reconciler.reconcile(row.id);
    expect(row).toMatchObject({ status: 'failed', lastError: { code: 'RUNNER_DID_NOT_PICK_UP' } });
  });

  it('leaves a fresh handed-off run alone', async () => {
    const h = harness();
    const row = seed(h, { status: 'handed_off', handedOffAt: new Date() });
    await h.reconciler.reconcile(row.id);
    expect(row.status).toBe('handed_off');
  });

  it('fails a queued run whose prepare job failed for good', async () => {
    const h = harness();
    h.prisma.jobs.set('job-1', { id: 'job-1', status: 'failed' });
    const row = seed(h, { status: 'queued', jobId: 'job-1' });
    await h.reconciler.reconcile();
    expect(row).toMatchObject({ status: 'failed', lastError: { code: 'PREPARE_FAILED' } });
  });

  it('does nothing without a configured spool', async () => {
    const h = harness({ spoolDir: null });
    const row = seed(h, { status: 'running' });
    await expect(h.reconciler.reconcile()).resolves.toBe(1);
    expect(row.status).toBe('running');
  });

  it('never overwrites a run that is already final', async () => {
    const h = harness();
    const row = seed(h, { status: 'cancelled' });
    writeStatus(h.dir, row.id, runnerStatus(row.id, { state: 'succeeded', result: { changed: true, commitSha: 'b'.repeat(40), durationMs: 1 } }));
    await h.reconciler.reconcile(row.id);
    expect(row.status).toBe('cancelled');
  });
});
