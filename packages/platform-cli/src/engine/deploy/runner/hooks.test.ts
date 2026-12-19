import { readFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { RUNNER_LOG_LINE_MAX, runnerEventSchema, runnerRunStatusSchema } from '@marinoscar/platform-contract/software-update';

import { createRedactor } from '../journal.js';

import { RunRecorder } from './hooks.js';

const SECRET = 'super-secret-value-123';

function recorder(): { rec: RunRecorder; dir: string; status: () => ReturnType<typeof runnerRunStatusSchema.parse>; events: () => ReturnType<typeof runnerEventSchema.parse>[] } {
  const dir = join(mkdtempSync(join(tmpdir(), 'rec-')), 'run');
  let tick = 0;
  const rec = new RunRecorder({
    runDir: dir,
    runId: '3f1c2a8e-5b7d-4e0a-9c11-2d6f8a9b0c3d',
    kind: 'update',
    cliName: 'appctl',
    cliVersion: '1.0.0',
    steps: [
      { id: 'preflight', title: 'Check' },
      { id: 'build', title: 'Build' },
      { id: 'migrate', title: 'Migrate' },
    ],
    redact: createRedactor([{ key: 'UPDATE_RUNNER_SECRET', value: SECRET }]),
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
  });
  return {
    rec,
    dir,
    status: () => runnerRunStatusSchema.parse(JSON.parse(readFileSync(join(dir, 'status.json'), 'utf8'))),
    events: () =>
      readFileSync(join(dir, 'events.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => runnerEventSchema.parse(JSON.parse(line))),
  };
}

describe('RunRecorder', () => {
  it('starts with every planned step pending', () => {
    const { rec, status } = recorder();
    rec.begin();
    expect(status().steps.map((s) => s.state)).toEqual(['pending', 'pending', 'pending']);
    expect(status().state).toBe('running');
  });

  it('maps step hooks to events and statuses', () => {
    const { rec, status, events } = recorder();
    rec.begin();
    const hooks = rec.hooks();
    hooks.onStepStart?.({ id: 'preflight', title: 'Check', index: 0, total: 3 });
    expect(status().currentStepId).toBe('preflight');
    expect(status().steps[0]?.state).toBe('running');
    hooks.onStepResult?.({ id: 'preflight', title: 'Check', outcome: 'ok', durationMs: 12 });
    hooks.onStepStart?.({ id: 'build', title: 'Build', index: 1, total: 3 });
    hooks.onStepResult?.({ id: 'build', title: 'Build', outcome: 'failed', durationMs: 5, detail: 'boom' });

    const steps = status().steps;
    expect(steps.map((s) => s.state)).toEqual(['ok', 'failed', 'pending']);
    expect(steps[0]?.durationMs).toBe(12);
    expect(steps[1]?.detail).toBe('boom');
    expect(events().map((e) => e.type)).toEqual(['state', 'step_start', 'step_result', 'step_start', 'step_result']);
    expect(events().map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(status().eventSeq).toBe(5);
  });

  it('inserts a step the plan did not know when it starts', () => {
    const { rec, status } = recorder();
    rec.begin();
    rec.hooks().onStepStart?.({ id: 'app-step', title: 'App thing', index: 3, total: 4 });
    expect(status().steps.map((s) => s.id)).toEqual(['preflight', 'build', 'migrate', 'app-step']);
  });

  it('records progress and the journal path in status, logs only as events', () => {
    const { rec, status, events } = recorder();
    rec.begin();
    const hooks = rec.hooks();
    hooks.onLog?.('a log line');
    expect(JSON.stringify(status())).not.toContain('a log line');
    hooks.onProgress?.('waiting for health');
    hooks.onJournal?.('/opt/app/logs/update.log');
    expect(status().progress).toBe('waiting for health');
    expect(status().journalPath).toBe('/opt/app/logs/update.log');
    expect(events().map((e) => e.type)).toEqual(['state', 'log', 'progress']);
  });

  it('redacts secrets and clips long lines in events and status', () => {
    const { rec, dir, status, events } = recorder();
    rec.begin();
    const hooks = rec.hooks();
    hooks.onLog?.(`token ${SECRET} leaked`);
    hooks.onLog?.('x'.repeat(RUNNER_LOG_LINE_MAX * 2));
    hooks.onStepStart?.({ id: 'build', title: 'Build', index: 1, total: 3 });
    hooks.onStepResult?.({ id: 'build', title: 'Build', outcome: 'failed', durationMs: 1, detail: `bad ${SECRET}` });
    rec.finish('failed', { error: { code: 'UPDATE_FAILED', message: `failed with ${SECRET}` } });

    const [, first, second] = events();
    expect(first?.message).toContain('***REDACTED:UPDATE_RUNNER_SECRET***');
    expect(second?.message?.length).toBe(RUNNER_LOG_LINE_MAX);
    expect(second?.message?.endsWith('…')).toBe(true);
    for (const file of ['status.json', 'events.jsonl']) {
      expect(readFileSync(join(dir, file), 'utf8')).not.toContain(SECRET);
    }
    expect(status().error?.message).toContain('REDACTED');
  });

  it('finish writes the outcome, and heartbeat afterwards changes nothing', () => {
    const { rec, status } = recorder();
    rec.begin();
    rec.finish('succeeded', { result: { changed: true, commitSha: 'abc', previousSha: 'def', durationMs: 9 } });
    const done = status();
    expect(done.state).toBe('succeeded');
    expect(done.result?.commitSha).toBe('abc');
    expect(done.finishedAt).toBeDefined();
    rec.heartbeat();
    expect(status().heartbeatAt).toBe(done.heartbeatAt);
  });

  it('heartbeat moves heartbeatAt while running', () => {
    const { rec, status } = recorder();
    rec.begin();
    const before = status().heartbeatAt;
    rec.heartbeat();
    expect(status().heartbeatAt).not.toBe(before);
  });
});
