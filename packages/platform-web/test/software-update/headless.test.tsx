// The software update headless layer (epic #1228, story #1233): the client's
// paths, the hooks' load state and refusals in words, "Check for updates"
// waiting for the runner's answer, the events cursor accumulating across
// polls, the restart banner state on 503 and network failures, and the pure
// helpers.
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { PlatformHostProvider } from '../../src/core/index.js';
import { createTestApiError } from '../../src/testing/index.js';
import type { TestPlatformHost } from '../../src/testing/index.js';
import {
  SOFTWARE_UPDATE_RUN_ERROR_TEXT,
  createSoftwareUpdateApi,
  formatSoftwareUpdateDuration,
  isServerRestartingError,
  softwareUpdateErrorMessage,
  softwareUpdateLogLine,
  softwareUpdateProgress,
  softwareUpdateRefError,
  softwareUpdateRunErrorText,
  softwareUpdateSteps,
  softwareUpdateVersionError,
  useSoftwareUpdateActions,
  useSoftwareUpdateCheck,
  useSoftwareUpdateRunProgress,
  useSoftwareUpdateRuns,
  useSoftwareUpdateStatus,
} from '../../src/software-update/headless/index.js';
import { BASE, CHECK_ID, RUN_ID, afterOf, event, form, hostWith, run, status } from './fixtures.js';

function wrapper(host: TestPlatformHost) {
  return ({ children }: { children: ReactNode }) => <PlatformHostProvider host={host}>{children}</PlatformHostProvider>;
}

describe('createSoftwareUpdateApi', () => {
  it('addresses every route under /admin/software-update', async () => {
    const host = hostWith({
      [`GET ${BASE}`]: status(),
      [`GET ${BASE}/form`]: form(),
      [`GET ${BASE}/runs`]: { items: [], total: 0, page: 2, pageSize: 5, totalPages: 0 },
      [`GET ${BASE}/runs/${RUN_ID}`]: run(),
      [`GET ${BASE}/runs/${RUN_ID}/events`]: { events: [], nextAfter: 3, done: false },
      [`POST ${BASE}/check`]: { runId: CHECK_ID },
      [`POST ${BASE}/runs`]: { run: run({ status: 'queued' }), links: { self: 'x', events: 'y' } },
      [`POST ${BASE}/runs/${RUN_ID}/cancel`]: run({ status: 'cancelled' }),
    });
    const api = createSoftwareUpdateApi(host.api);
    await api.getStatus();
    await api.getForm();
    await api.listRuns({ page: 2, pageSize: 5 });
    await api.getRun(RUN_ID);
    await api.getEvents(RUN_ID, { after: 3, limit: 100 });
    await api.startCheck();
    await api.startCheck({ ref: 'v1.4.0' });
    await api.startRun({ confirmation: 'UPDATE', ref: 'v1.4.0' });
    await api.cancelRun(RUN_ID);
    expect(host.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET ${BASE}`,
      `GET ${BASE}/form`,
      `GET ${BASE}/runs?page=2&pageSize=5`,
      `GET ${BASE}/runs/${RUN_ID}`,
      `GET ${BASE}/runs/${RUN_ID}/events?after=3&limit=100`,
      `POST ${BASE}/check`,
      `POST ${BASE}/check`,
      `POST ${BASE}/runs`,
      `POST ${BASE}/runs/${RUN_ID}/cancel`,
    ]);
    expect(host.requests[5]?.body).toBeUndefined();
    expect(host.requests[6]?.body).toEqual({ ref: 'v1.4.0' });
    expect(host.requests[7]?.body).toEqual({ confirmation: 'UPDATE', ref: 'v1.4.0' });
  });
});

describe('the read hooks', () => {
  it('loads the status and the history page (the transport already unwrapped the envelope)', async () => {
    const host = hostWith({
      [`GET ${BASE}`]: status(),
      [`GET ${BASE}/runs`]: { items: [run()], total: 1, page: 1, pageSize: 10, totalPages: 1 },
    });
    const statusHook = renderHook(() => useSoftwareUpdateStatus(), { wrapper: wrapper(host) });
    const runsHook = renderHook(() => useSoftwareUpdateRuns({ page: 1, pageSize: 10 }), { wrapper: wrapper(host) });
    await waitFor(() => expect(statusHook.result.current.status?.deployed.version).toBe('1.3.0'));
    await waitFor(() => expect(runsHook.result.current.runs).toHaveLength(1));
    expect(runsHook.result.current.total).toBe(1);
    expect(host.requests.some((r) => r.path === `${BASE}/runs?page=1&pageSize=10`)).toBe(true);
  });

  it('puts a 403 in words', async () => {
    const host = hostWith({
      [`GET ${BASE}`]: () => {
        throw createTestApiError(403, 'Forbidden');
      },
    });
    const { result } = renderHook(() => useSoftwareUpdateStatus(), { wrapper: wrapper(host) });
    await waitFor(() => expect(result.current.error).toBe('You do not have permission to manage software updates.'));
  });
});

describe('useSoftwareUpdateCheck', () => {
  it('asks the runner, then re-reads the status until lastCheck carries the request id', async () => {
    let reads = 0;
    const answer = {
      v: 1 as const,
      runId: CHECK_ID,
      checkedAt: '2026-12-01T10:00:00.000Z',
      ok: true,
      deployed: {},
      remote: { ref: 'main', sha: '1234567abcdef', commitsBehind: 3, latestTags: ['v1.3.0'] },
    };
    const host = hostWith({
      [`POST ${BASE}/check`]: { runId: CHECK_ID },
      [`GET ${BASE}`]: () => {
        reads += 1;
        if (reads === 1) throw createTestApiError(503, 'Service Unavailable');
        return reads < 3 ? status({ lastCheck: { ...answer, runId: 'older-check' } }) : status({ lastCheck: answer });
      },
    });
    const { result } = renderHook(() => useSoftwareUpdateCheck({ pollMs: 5 }), { wrapper: wrapper(host) });
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.check();
    });
    expect(outcome).toEqual(answer);
    expect(reads).toBe(3);
    expect(result.current.checking).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('reports a refusal and a runner that never answers', async () => {
    const refused = hostWith({
      [`POST ${BASE}/check`]: () => {
        throw createTestApiError(409, 'no runner', 'RUNNER_NOT_INSTALLED');
      },
    });
    const a = renderHook(() => useSoftwareUpdateCheck({ pollMs: 5 }), { wrapper: wrapper(refused) });
    await act(async () => {
      await a.result.current.check();
    });
    expect(a.result.current.error).toMatch(/runner is not installed/);

    const silent = hostWith({ [`POST ${BASE}/check`]: { runId: CHECK_ID }, [`GET ${BASE}`]: status() });
    const b = renderHook(() => useSoftwareUpdateCheck({ pollMs: 5, timeoutMs: 20 }), { wrapper: wrapper(silent) });
    await act(async () => {
      await b.result.current.check();
    });
    expect(b.result.current.error).toMatch(/did not answer the check in time/);
  });
});

describe('useSoftwareUpdateCheck for one ref (#1260)', () => {
  it('sends the ref, and stops polling without an error when aborted', async () => {
    const host = hostWith({ [`POST ${BASE}/check`]: { runId: CHECK_ID }, [`GET ${BASE}`]: status() });
    const { result } = renderHook(() => useSoftwareUpdateCheck({ pollMs: 5 }), { wrapper: wrapper(host) });
    const controller = new AbortController();
    let outcome: unknown = 'pending';
    await act(async () => {
      const waiting = result.current.check({ ref: 'v1.4.0', signal: controller.signal });
      await new Promise((resolve) => setTimeout(resolve, 30));
      controller.abort();
      outcome = await waiting;
    });
    expect(outcome).toBeNull();
    expect(host.requests[0]).toMatchObject({ method: 'POST', path: `${BASE}/check`, body: { ref: 'v1.4.0' } });
    expect(result.current.error).toBeNull();
    expect(result.current.checking).toBe(false);
    const count = host.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(host.requests.length).toBe(count);
  });

  it('gives up at the timeout even while a request hangs', async () => {
    const host = hostWith({ [`POST ${BASE}/check`]: () => new Promise(() => {}) });
    const { result } = renderHook(() => useSoftwareUpdateCheck({ pollMs: 5, timeoutMs: 20 }), { wrapper: wrapper(host) });
    await act(async () => {
      expect(await result.current.check()).toBeNull();
    });
    expect(result.current.error).toMatch(/did not answer the check in time/);
  });
});

describe('useSoftwareUpdateActions', () => {
  it('keeps the refusal code and the API’s own sentence for a version that is not newer', async () => {
    const host = hostWith({
      [`POST ${BASE}/runs`]: () => {
        throw createTestApiError(400, '1.4.0 is already taken.', 'SOFTWARE_UPDATE_VERSION_NOT_NEWER');
      },
    });
    const { result } = renderHook(() => useSoftwareUpdateActions(), { wrapper: wrapper(host) });
    await act(async () => {
      await result.current.start({ confirmation: 'UPDATE' });
    });
    expect(result.current.errorCode).toBe('SOFTWARE_UPDATE_VERSION_NOT_NEWER');
    expect(result.current.error).toBe('1.4.0 is already taken.');
    act(() => result.current.reset());
    expect(result.current.errorCode).toBeNull();
  });

  it('resolves with the answer, or null and the refusal in words', async () => {
    let calls = 0;
    const host = hostWith({
      [`POST ${BASE}/runs`]: () => {
        calls += 1;
        if (calls === 1) throw createTestApiError(409, 'busy', 'SOFTWARE_UPDATE_ACTIVE');
        return { run: run({ status: 'queued' }), links: { self: 's', events: 'e' } };
      },
    });
    const { result } = renderHook(() => useSoftwareUpdateActions(), { wrapper: wrapper(host) });
    let first: unknown;
    await act(async () => {
      first = await result.current.start({ confirmation: 'UPDATE' });
    });
    expect(first).toBeNull();
    expect(result.current.error).toBe('An update is already queued or running. Wait for it to finish, or cancel it.');
    let second: { run: { status: string } } | null = null;
    await act(async () => {
      second = await result.current.start({ confirmation: 'UPDATE' });
    });
    expect(second!.run.status).toBe('queued');
    expect(result.current.error).toBeNull();
  });
});

describe('useSoftwareUpdateRunProgress', () => {
  it('accumulates events across polls by following nextAfter, and stops once the run ended', async () => {
    let runReads = 0;
    const host = hostWith({
      [`GET ${BASE}/runs/${RUN_ID}`]: () => {
        runReads += 1;
        return runReads < 3 ? run() : run({ status: 'succeeded', finishedAt: '2026-12-01T10:05:00.000Z' });
      },
      [`GET ${BASE}/runs/${RUN_ID}/events`]: (request: { path: string }) => {
        const after = afterOf(request.path);
        if (after === 0) return { events: [event(1), event(2)], nextAfter: 2, done: false };
        if (after === 2) return { events: [event(3)], nextAfter: 3, done: false };
        return { events: [], nextAfter: 3, done: runReads >= 3 };
      },
    });
    const { result } = renderHook(() => useSoftwareUpdateRunProgress(RUN_ID, { intervalMs: 20 }), { wrapper: wrapper(host) });
    await waitFor(() => expect(result.current.finished).toBe(true), { timeout: 5000 });
    expect(result.current.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(result.current.run?.status).toBe('succeeded');
    const afters = host.requests.filter((r) => r.path.includes('/events')).map((r) => afterOf(r.path));
    expect(afters.slice(0, 3)).toEqual([0, 2, 3]);
    // No read after the run ended.
    const count = host.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(host.requests.length).toBe(count);
  });

  it('keeps each event once when a page of events repeats (#1237)', async () => {
    const host = hostWith({
      [`GET ${BASE}/runs/${RUN_ID}`]: run(),
      [`GET ${BASE}/runs/${RUN_ID}/events`]: { events: [event(1), event(2)], nextAfter: 2, done: false },
    });
    const { result } = renderHook(() => useSoftwareUpdateRunProgress(RUN_ID, { intervalMs: 20 }), { wrapper: wrapper(host) });
    await waitFor(() => expect(host.requests.filter((r) => r.path.includes('/events')).length).toBeGreaterThanOrEqual(4), {
      timeout: 5000,
    });
    expect(result.current.events.map((e) => e.seq)).toEqual([1, 2]);
  });

  it('keeps only the newest events past the log limit', async () => {
    const host = hostWith({
      [`GET ${BASE}/runs/${RUN_ID}`]: run({ status: 'failed', finishedAt: '2026-12-01T10:05:00.000Z' }),
      [`GET ${BASE}/runs/${RUN_ID}/events`]: {
        events: [event(1), event(2), event(3), event(4)],
        nextAfter: 4,
        done: true,
      },
    });
    const { result } = renderHook(() => useSoftwareUpdateRunProgress(RUN_ID, { intervalMs: 20, logLimit: 2 }), {
      wrapper: wrapper(host),
    });
    await waitFor(() => expect(result.current.finished).toBe(true));
    expect(result.current.events.map((e) => e.seq)).toEqual([3, 4]);
  });

  it('reports reconnecting while the server restarts (503, no response), and clears it when a read succeeds', async () => {
    let reads = 0;
    let failing = true;
    const host = hostWith({
      [`GET ${BASE}/runs/${RUN_ID}`]: () => {
        reads += 1;
        if (reads === 1) return run();
        if (failing) {
          if (reads % 2 === 0) throw createTestApiError(503, 'Service Unavailable');
          throw new TypeError('Failed to fetch');
        }
        return run();
      },
      [`GET ${BASE}/runs/${RUN_ID}/events`]: { events: [], nextAfter: 0, done: false },
    });
    const { result } = renderHook(() => useSoftwareUpdateRunProgress(RUN_ID, { intervalMs: 20, maxBackoffMs: 40 }), {
      wrapper: wrapper(host),
    });
    await waitFor(() => expect(result.current.reconnecting).toBe(true), { timeout: 5000 });
    expect(result.current.error).toBeNull();
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(4), { timeout: 5000 });
    failing = false;
    await waitFor(() => expect(result.current.reconnecting).toBe(false), { timeout: 5000 });
    expect(result.current.run?.status).toBe('running');
  });

  it('reports a 404 as an error and stops', async () => {
    const host = hostWith({
      [`GET ${BASE}/runs/${RUN_ID}`]: () => {
        throw createTestApiError(404, 'Software update run not found', 'SOFTWARE_UPDATE_RUN_NOT_FOUND');
      },
    });
    const { result } = renderHook(() => useSoftwareUpdateRunProgress(RUN_ID, { intervalMs: 20 }), { wrapper: wrapper(host) });
    await waitFor(() => expect(result.current.error).toBe('That update run no longer exists.'));
    expect(result.current.reconnecting).toBe(false);
    const count = host.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(host.requests.length).toBe(count);
  });
});

describe('the helpers', () => {
  it('explains every recorded error code in plain words', () => {
    for (const code of [
      'BACKUP_FAILED',
      'BACKUP_UNAVAILABLE',
      'RUNNER_DID_NOT_PICK_UP',
      'RUNNER_LOST',
      'SPOOL_WRITE_FAILED',
      'CANCELLED',
      'PREPARE_FAILED',
      'UPDATE_FAILED',
    ]) {
      expect(softwareUpdateRunErrorText({ status: 'failed', lastError: { code, message: 'raw' } })).toBe(
        SOFTWARE_UPDATE_RUN_ERROR_TEXT[code],
      );
    }
    expect(softwareUpdateRunErrorText({ status: 'failed', lastError: { code: 'SOMETHING_NEW', message: 'Raw text.' } })).toBe('Raw text.');
    expect(softwareUpdateRunErrorText({ status: 'lost' })).toBe(SOFTWARE_UPDATE_RUN_ERROR_TEXT['RUNNER_LOST']);
    expect(softwareUpdateRunErrorText({ status: 'succeeded' })).toBeNull();
  });

  it('tells a restart from a real failure', () => {
    expect(isServerRestartingError(new TypeError('Failed to fetch'))).toBe(true);
    for (const code of [502, 503, 504]) expect(isServerRestartingError(createTestApiError(code, 'x'))).toBe(true);
    expect(isServerRestartingError(createTestApiError(500, 'x'))).toBe(false);
    expect(isServerRestartingError(createTestApiError(409, 'x'))).toBe(false);
  });

  it('maps refusals, keeps a 400 message and names a dead server', () => {
    expect(softwareUpdateErrorMessage(createTestApiError(409, 'x', 'NOT_CONFIGURED'), 'f')).toMatch(/not configured/);
    expect(softwareUpdateErrorMessage(createTestApiError(400, 'appVersion: Invalid'), 'f')).toBe('appVersion: Invalid');
    expect(softwareUpdateErrorMessage(new TypeError('Failed to fetch'), 'f')).toBe('The server is not responding.');
  });

  it('draws the built-in steps as pending until the runner reports its own, and counts progress', () => {
    const fallback = softwareUpdateSteps(run({ steps: [] }), [{ id: 'a', title: 'A' }]);
    expect(fallback).toEqual([{ id: 'a', title: 'A', state: 'pending' }]);
    expect(softwareUpdateProgress(run().steps)).toEqual({ done: 2, total: 4, percent: 50 });
  });

  it('validates the ref and version, formats durations and log lines', () => {
    expect(softwareUpdateRefError('')).toBeNull();
    expect(softwareUpdateRefError('release/1.4')).toBeNull();
    expect(softwareUpdateRefError('../etc')).not.toBeNull();
    expect(softwareUpdateRefError('-rf')).not.toBeNull();
    expect(softwareUpdateVersionError('1.4.0')).toBeNull();
    expect(softwareUpdateVersionError('next')).not.toBeNull();
    expect(softwareUpdateVersionError('')).toBeNull();
    expect(softwareUpdateVersionError('1.4.0-rc.1')).toMatch(/is not a version/);
    expect(softwareUpdateVersionError('1.4.0', '1.4.0', '1.5.0')).toMatch(/already taken\. Use 1\.5\.0/);
    expect(formatSoftwareUpdateDuration(125_000)).toBe('2m 05s');
    expect(softwareUpdateLogLine(event(1, { type: 'step_result', title: 'Build', outcome: 'ok', durationMs: 1500, message: undefined }))).toBe(
      '✓ Build ok (1.5 s)',
    );
  });
});
