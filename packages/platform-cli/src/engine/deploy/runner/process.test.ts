import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { runnerRunStatusSchema, type RunnerRunStatus } from '@marinoscar/platform-contract/software-update';

import type { CommandResult } from '../executor.js';
import type { UpdateOptions, UpdateResult } from '../update.js';
import { TEST_SECRET, dropRequest, envelopeOf, makeDeployment, payloadOf } from '../testing/runner-fixtures.js';

import { processSpool, type ProcessOptions } from './process.js';

const PLAN = [
  { id: 'preflight', title: 'Check' },
  { id: 'build', title: 'Build' },
];

function statusOf(runDir: string | undefined): RunnerRunStatus {
  return runnerRunStatusSchema.parse(JSON.parse(readFileSync(join(runDir as string, 'status.json'), 'utf8')));
}

function ok(stdout = ''): CommandResult {
  return { argv: [], cwd: '/', exitCode: 0, stdout, stderr: '', durationMs: 0, timedOut: false };
}

function options(deployRoot: string, extra: Partial<ProcessOptions> = {}): ProcessOptions {
  return { deployRoot, planSteps: () => PLAN, heartbeatMs: 20, cancelPollMs: 10, ...extra };
}

describe('processSpool: requests', () => {
  it('runs a valid update, mapping the payload to UpdateOptions and writing the result', async () => {
    const { deployRoot, paths } = makeDeployment();
    const payload = payloadOf({
      update: { ref: 'v2.0.0', appVersion: '2.0.1', options: { force: true, maintenance: true, skipSeed: false } },
    });
    dropRequest(paths, envelopeOf(payload));
    let received: UpdateOptions | undefined;
    const runUpdate = vi.fn(async (o: UpdateOptions): Promise<UpdateResult> => {
      received = o;
      o.hooks?.onStepStart?.({ id: 'preflight', title: 'Check', index: 0, total: 2 });
      o.hooks?.onStepResult?.({ id: 'preflight', title: 'Check', outcome: 'ok', durationMs: 1 });
      return { changed: true, previousSha: 'aaa', commitSha: 'bbb', journalPath: '/x.log', durationMs: 7 };
    });

    const summary = await processSpool(options(deployRoot, { runUpdate }));

    expect(summary.handled).toHaveLength(1);
    expect(received).toMatchObject({ deployRoot, nonInteractive: true, ref: 'v2.0.0', appVersion: '2.0.1', force: true, maintenance: true });
    expect(received?.skipSeed).toBeUndefined();
    expect(received?.noVersionBump).toBeUndefined();
    const status = statusOf(summary.handled[0]?.runDir);
    expect(status.state).toBe('succeeded');
    expect(status.result).toEqual({ changed: true, previousSha: 'aaa', commitSha: 'bbb', durationMs: 7 });
    expect(status.steps[0]?.state).toBe('ok');
    expect(existsSync(join(paths.runs, payload.runId, 'request.json'))).toBe(true);
    expect(readdirSync(paths.requests)).toEqual([]);
    expect(existsSync(paths.lock)).toBe(false);
  });

  it('records a failure with a redacted error and a roll-back hint', async () => {
    const { deployRoot, paths } = makeDeployment();
    const payload = payloadOf();
    dropRequest(paths, envelopeOf(payload));
    writeFileSync(join(deployRoot, '.appctl-deploy.json'), '{}'); // unreadable state: no rollback known
    const runUpdate = async (): Promise<UpdateResult> => {
      throw new Error(`Build images failed: token ${TEST_SECRET}`);
    };
    const summary = await processSpool(options(deployRoot, { runUpdate }));
    const status = statusOf(summary.handled[0]?.runDir);
    expect(status.state).toBe('failed');
    expect(status.error?.code).toBe('UPDATE_FAILED');
    expect(status.error?.message).not.toContain(TEST_SECRET);
    expect(status.error?.message).toContain('REDACTED');
  });

  it('writes a rollback to the previously deployed sha when the state records one', async () => {
    const { deployRoot, paths } = makeDeployment();
    dropRequest(paths, envelopeOf(payloadOf()));
    const state = { version: 2, repoUrl: 'u', ref: 'main', commitSha: 'prev123', bindPort: 1, deployRoot, installedAt: 'x', lastDeployedAt: 'x', lastCommand: 'install', appctlVersion: '1' };
    writeFileSync(join(deployRoot, '.appctl-deploy.json'), JSON.stringify(state));
    const summary = await processSpool(options(deployRoot, { runUpdate: async () => { throw new Error('nope'); } }));
    expect(statusOf(summary.handled[0]?.runDir).rollback).toEqual({ ref: 'prev123', force: true });
  });

  it.each([
    ['a tampered payload', (): string => { const e = envelopeOf(payloadOf()); e.payload.requestedBy.userId = 'someone-else'; return JSON.stringify(e); }, 'INVALID_SIGNATURE'],
    ['the wrong secret', (): string => JSON.stringify(envelopeOf(payloadOf(), 'c'.repeat(64))), 'INVALID_SIGNATURE'],
    ['garbage', (): string => 'not json', 'INVALID_REQUEST'],
    ['an expired request', (): string => JSON.stringify(envelopeOf(payloadOf({ issuedAt: '2020-01-01T00:00:00.000Z' }))), 'EXPIRED'],
  ])('rejects %s without running anything and deletes the request', async (_name, make, code) => {
    const { deployRoot, paths } = makeDeployment();
    dropRequest(paths, make());
    const runUpdate = vi.fn();
    const summary = await processSpool(options(deployRoot, { runUpdate }));
    expect(runUpdate).not.toHaveBeenCalled();
    expect(summary.handled[0]).toMatchObject({ outcome: 'rejected', code });
    const status = statusOf(summary.handled[0]?.runDir);
    expect(status.state).toBe('rejected');
    expect(status.error?.code).toBe(code);
    expect(readdirSync(paths.requests)).toEqual([]);
  });

  it('puts a rejected unsigned request in a rejected-* folder, never a real run id', async () => {
    const { deployRoot, paths } = makeDeployment();
    const payload = payloadOf();
    dropRequest(paths, JSON.stringify({ payload, sig: '0'.repeat(64) }));
    const summary = await processSpool(options(deployRoot));
    expect(summary.handled[0]?.runDir).toContain('rejected-');
    expect(existsSync(join(paths.runs, payload.runId))).toBe(false);
  });

  it('refuses a replay without touching the first run', async () => {
    const { deployRoot, paths } = makeDeployment();
    const payload = payloadOf();
    const runUpdate = vi.fn(async (): Promise<UpdateResult> => ({ changed: false, commitSha: 'c', journalPath: '/j', durationMs: 1 }));
    dropRequest(paths, envelopeOf(payload));
    await processSpool(options(deployRoot, { runUpdate }));
    const before = readFileSync(join(paths.runs, payload.runId, 'status.json'), 'utf8');

    dropRequest(paths, envelopeOf(payload), 'again.json');
    const summary = await processSpool(options(deployRoot, { runUpdate }));

    expect(runUpdate).toHaveBeenCalledTimes(1);
    expect(summary.handled[0]).toMatchObject({ outcome: 'rejected', code: 'REPLAY' });
    expect(readFileSync(join(paths.runs, payload.runId, 'status.json'), 'utf8')).toBe(before);
  });

  it('rejects everything with NO_SECRET when the .env has none', async () => {
    const { deployRoot, paths } = makeDeployment({ SOMETHING: 'else' });
    dropRequest(paths, envelopeOf(payloadOf()));
    const summary = await processSpool(options(deployRoot));
    expect(summary.handled[0]).toMatchObject({ outcome: 'rejected', code: 'NO_SECRET' });
  });

  it('handles requests oldest first, and loops until the spool is empty', async () => {
    const { deployRoot, paths } = makeDeployment();
    const order: string[] = [];
    const a = payloadOf({ update: { ref: 'a', options: {} } });
    const b = payloadOf({ update: { ref: 'b', options: {} } });
    const fileA = dropRequest(paths, envelopeOf(a));
    const fileB = dropRequest(paths, envelopeOf(b));
    utimesSync(fileA, new Date(2026, 0, 1), new Date(2026, 0, 1));
    utimesSync(fileB, new Date(2026, 0, 2), new Date(2026, 0, 2));
    const runUpdate = async (o: UpdateOptions): Promise<UpdateResult> => {
      order.push(o.ref ?? '');
      return { changed: false, commitSha: 'c', journalPath: '/j', durationMs: 1 };
    };
    await processSpool(options(deployRoot, { runUpdate }));
    expect(order).toEqual(['a', 'b']);
  });
});

describe('processSpool: cancel, lock, retention', () => {
  it('aborts a running update when requests/<runId>.cancel appears, and ends cancelled', async () => {
    const { deployRoot, paths } = makeDeployment();
    const payload = payloadOf();
    dropRequest(paths, envelopeOf(payload));
    // A fake long command: it ends only when the signal the runner wrapped in fires.
    const fake = vi.fn(
      (_argv: readonly string[], opts: { signal?: AbortSignal }): Promise<CommandResult> =>
        new Promise((_resolve, reject) => {
          opts.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const runUpdate = async (o: UpdateOptions): Promise<UpdateResult> => {
      setTimeout(() => writeFileSync(join(paths.requests, `${payload.runId}.cancel`), ''), 30);
      await o.runCommand?.(['docker', 'compose', 'build'], { cwd: '/' });
      throw new Error('unreachable');
    };
    const summary = await processSpool(options(deployRoot, { runUpdate, runCommand: fake as never }));
    const status = statusOf(summary.handled[0]?.runDir);
    expect(status.state).toBe('cancelled');
    expect(status.error?.code).toBe('CANCELLED');
    expect(existsSync(join(paths.requests, `${payload.runId}.cancel`))).toBe(false);
  });

  it('rewrites the heartbeat while a run is going', async () => {
    const { deployRoot, paths } = makeDeployment();
    const payload = payloadOf();
    dropRequest(paths, envelopeOf(payload));
    const beats: string[] = [];
    const runUpdate = async (): Promise<UpdateResult> => {
      for (let i = 0; i < 3; i += 1) {
        await new Promise((r) => setTimeout(r, 30));
        beats.push(statusOf(join(paths.runs, payload.runId)).heartbeatAt);
      }
      return { changed: false, commitSha: 'c', journalPath: '/j', durationMs: 1 };
    };
    await processSpool(options(deployRoot, { runUpdate }));
    expect(new Set(beats).size).toBeGreaterThan(1);
  });

  it('exits 0 doing nothing when a live process holds the lock', async () => {
    const { deployRoot, paths } = makeDeployment();
    writeFileSync(paths.lock, `${process.pid}\n`);
    dropRequest(paths, envelopeOf(payloadOf()));
    const runUpdate = vi.fn();
    const summary = await processSpool(options(deployRoot, { runUpdate, isProcessAlive: () => true }));
    expect(summary).toEqual({ locked: true, handled: [] });
    expect(runUpdate).not.toHaveBeenCalled();
    expect(readdirSync(paths.requests)).toHaveLength(1);
    expect(existsSync(paths.lock)).toBe(true);
  });

  it('takes over a stale lock whose process is gone', async () => {
    const { deployRoot, paths } = makeDeployment();
    writeFileSync(paths.lock, '999999\n');
    dropRequest(paths, envelopeOf(payloadOf()));
    const runUpdate = vi.fn(async (): Promise<UpdateResult> => ({ changed: false, commitSha: 'c', journalPath: '/j', durationMs: 1 }));
    const summary = await processSpool(options(deployRoot, { runUpdate, isProcessAlive: () => false }));
    expect(summary.locked).toBe(false);
    expect(runUpdate).toHaveBeenCalledTimes(1);
  });

  it('keeps the newest 20 runs', async () => {
    const { deployRoot, paths } = makeDeployment();
    for (let i = 0; i < 25; i += 1) {
      const dir = join(paths.runs, `old-${String(i).padStart(2, '0')}`);
      mkdirSync(dir);
      const at = new Date(2025, 0, 1, 0, i);
      utimesSync(dir, at, at);
    }
    const payload = payloadOf();
    dropRequest(paths, envelopeOf(payload));
    await processSpool(options(deployRoot, { runUpdate: async () => ({ changed: false, commitSha: 'c', journalPath: '/j', durationMs: 1 }) }));
    const left = readdirSync(paths.runs);
    expect(left).toHaveLength(20);
    expect(left).toContain(payload.runId);
    expect(left).not.toContain('old-00');
    expect(left).toContain('old-24');
  });
});

describe('processSpool: check', () => {
  it('runs git through runCommand, writes check.json and a check status', async () => {
    const { deployRoot, paths } = makeDeployment();
    const payload = payloadOf({ kind: 'check' });
    delete payload.update;
    dropRequest(paths, envelopeOf(payload));
    const calls: string[][] = [];
    const runCommand = vi.fn(async (argv: readonly string[]): Promise<CommandResult> => {
      calls.push([...argv]);
      const key = argv.slice(1).join(' ');
      if (key.startsWith('rev-parse')) return ok('remote123\n');
      if (key.startsWith('rev-list')) return ok('3\n');
      if (key.startsWith('tag')) return ok('v1.2.0\nv1.1.0\n');
      if (key.startsWith('show')) return ok('{"version":"1.1.0"}');
      return ok();
    });
    const state = { version: 2, repoUrl: 'u', ref: 'main', commitSha: 'dep456', bindPort: 1, deployRoot, installedAt: 'x', lastDeployedAt: 'x', lastCommand: 'install', appctlVersion: '1' };
    writeFileSync(join(deployRoot, '.appctl-deploy.json'), JSON.stringify(state));

    const summary = await processSpool(options(deployRoot, { runCommand: runCommand as never }));

    const check = JSON.parse(readFileSync(paths.check, 'utf8'));
    expect(check).toMatchObject({ ok: true, runId: payload.runId, deployed: { ref: 'main', sha: 'dep456' }, remote: { ref: 'main', sha: 'remote123', commitsBehind: 3, latestTags: ['v1.2.0', 'v1.1.0'] } });
    expect(check).toMatchObject({ suggestedVersion: '1.1.1', versionFloor: '1.1.0', remote: { version: '1.1.0' } });
    expect(statusOf(summary.handled[0]?.runDir)).toMatchObject({ kind: 'check', state: 'succeeded' });
    expect(calls.every((argv) => argv[0] === 'git')).toBe(true);
    expect(calls[0]).toEqual(['git', 'fetch', '--tags', '--force', '--prune', 'origin']);
    expect(calls.find((argv) => argv[1] === 'rev-list')).toEqual(['git', 'rev-list', '--count', 'dep456..remote123']);
  });

  /** A check of `ref` against a fake git that knows only the refs given. */
  async function checkOf(ref: string | undefined, known: readonly string[]) {
    const { deployRoot, paths } = makeDeployment();
    const payload = payloadOf({ kind: 'check', ...(ref === undefined ? {} : { check: { ref } }) });
    delete payload.update;
    dropRequest(paths, envelopeOf(payload));
    const calls: string[] = [];
    const runCommand = async (argv: readonly string[]): Promise<CommandResult> => {
      const key = argv.slice(1).join(' ');
      calls.push(key);
      if (key.startsWith('rev-parse')) {
        const found = known.some((name) => key.endsWith(`/${name}^{commit}`));
        return found ? ok('remote123\n') : { ...ok(), exitCode: 1 };
      }
      if (key.startsWith('show')) return ok('{"version":"9.0.0"}');
      return ok();
    };
    const state = { version: 2, repoUrl: 'u', ref: 'main', commitSha: 'dep456', bindPort: 1, deployRoot, installedAt: 'x', lastDeployedAt: 'x', lastCommand: 'install', appctlVersion: '1' };
    writeFileSync(join(deployRoot, '.appctl-deploy.json'), JSON.stringify(state));
    const summary = await processSpool(options(deployRoot, { runCommand: runCommand as never }));
    return { check: JSON.parse(readFileSync(paths.check, 'utf8')), calls, status: statusOf(summary.handled[0]?.runDir) };
  }

  it("looks at the request's ref instead of the tracked one", async () => {
    const { check, calls } = await checkOf('release', ['main', 'release']);

    expect(check).toMatchObject({
      ok: true,
      deployed: { ref: 'main' },
      remote: { ref: 'release', sha: 'remote123', version: '9.0.0' },
      versionFloor: '9.0.0',
      suggestedVersion: '9.0.1',
    });
    expect(calls).toContain('rev-parse --verify --quiet refs/remotes/origin/release^{commit}');
    expect(calls.some((call) => call.includes('origin/main'))).toBe(false);
  });

  it('answers UNKNOWN_REF for a ref the remote does not have', async () => {
    const { check, status } = await checkOf('nope', ['main']);

    expect(check).toMatchObject({ ok: false, error: { code: 'UNKNOWN_REF', message: 'The remote has no ref nope' } });
    expect(status.state).toBe('failed');
  });

  it('reports a failed fetch as ok:false with a redacted CHECK_FAILED', async () => {
    const { deployRoot, paths } = makeDeployment();
    const payload = payloadOf({ kind: 'check' });
    delete payload.update;
    dropRequest(paths, envelopeOf(payload));
    const runCommand = async (): Promise<CommandResult> => {
      throw new Error(`fetch failed for ${TEST_SECRET}`);
    };
    const summary = await processSpool(options(deployRoot, { runCommand: runCommand as never }));
    const check = JSON.parse(readFileSync(paths.check, 'utf8'));
    expect(check).toMatchObject({ ok: false, error: { code: 'CHECK_FAILED' } });
    expect(JSON.stringify(check)).not.toContain(TEST_SECRET);
    expect(statusOf(summary.handled[0]?.runDir).state).toBe('failed');
  });
});
