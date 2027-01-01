// =============================================================================
// The software update hooks (epic #1228, story #1233)
// =============================================================================
//
// Reads keep a load state; a failure becomes a sentence in `error`. Writes
// resolve with the answer or `null` (the sentence in `error`) and never throw,
// because every caller is a click handler.
//
// `useSoftwareUpdateRunProgress` is the progress view's engine: while a run is
// active it re-reads the run and the next events every 2 seconds through
// `useVisiblePolling` (so a hidden tab stops asking). An update recreates the
// API container partway through: a request with no answer, or a 502, 503 or
// 504, is that restart, not a failure. The hook reports `reconnecting` and
// backs off (up to 5 seconds) until a request succeeds again.
// =============================================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  EVENTS_PAGE_MAX,
  type CheckResult,
  type RunnerEvent,
  type SoftwareUpdateForm,
  type SoftwareUpdateRun,
  type SoftwareUpdateStatus,
  type StartSoftwareUpdateInput,
} from '@marinoscar/platform-contract/software-update';

import { isPlatformApiError, useOptionalPlatformHost } from '../../core/index.js';
import { useIsMounted } from '../internal/use-is-mounted.js';
import { useVisiblePolling } from '../internal/use-visible-polling.js';
import {
  createSoftwareUpdateApi,
  type SoftwareUpdateApi,
  type SoftwareUpdateRunPage,
  type SoftwareUpdateRunsQuery,
  type StartSoftwareUpdateResponse,
} from './client.js';
import { isServerRestartingError, isSoftwareUpdateRunActive, softwareUpdateErrorMessage } from './format.js';

/**
 * How often the progress view re-asks while a run is active.
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_POLL_INTERVAL_MS = 2_000;

/**
 * The longest wait between two attempts while the server is restarting.
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_MAX_BACKOFF_MS = 5_000;

/**
 * How many log events the progress view keeps (the oldest are dropped).
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_LOG_LIMIT = 2_000;

/**
 * How long "Check for updates" waits for the host runner's answer.
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_CHECK_TIMEOUT_MS = 120_000;

/**
 * How often the wizard's version check re-reads the status while waiting.
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_VERSION_CHECK_POLL_MS = 1_000;

/**
 * How long the wizard's version check waits before it goes on without an answer.
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_VERSION_CHECK_TIMEOUT_MS = 30_000;

/**
 * Options every software update hook takes.
 *
 * @stability experimental
 */
export interface UseSoftwareUpdateOptions {
  /** The client. Default {@link createSoftwareUpdateApi} over the platform host's transport (keep its identity stable). */
  api?: SoftwareUpdateApi;
}

/**
 * The software update client: `explicit`, else one over the platform host's transport.
 *
 * @param explicit - a client to use instead (keep its identity stable).
 * @returns the client.
 * @throws Error when neither is available.
 *
 * @stability experimental
 */
export function useSoftwareUpdateApi(explicit?: SoftwareUpdateApi): SoftwareUpdateApi {
  const hostApi = useOptionalPlatformHost()?.api;
  const fromHost = useMemo(() => (hostApi ? createSoftwareUpdateApi(hostApi) : null), [hostApi]);
  const api = explicit ?? fromHost;
  if (!api) {
    throw new Error(
      'useSoftwareUpdateApi: no client. Mount PlatformHostProvider (@marinoscar/platform-web/core) or pass `api`.',
    );
  }
  return api;
}

/** Runs `load` now and on `refresh`, keeping only the newest answer. */
function useLoad<T>(load: () => Promise<T>, fallback: string) {
  const mounted = useIsMounted();
  const [data, setData] = useState<T | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const run = useCallback(
    async (showLoading: boolean) => {
      const ticket = ++seq.current;
      if (showLoading) setIsLoading(true);
      try {
        const next = await load();
        if (!mounted() || ticket !== seq.current) return;
        setData(next);
        setError(null);
      } catch (err) {
        if (mounted() && ticket === seq.current) setError(softwareUpdateErrorMessage(err, fallback));
      } finally {
        if (mounted() && ticket === seq.current) setIsLoading(false);
      }
    },
    [load, fallback, mounted],
  );

  useEffect(() => {
    void run(true);
  }, [run]);

  const refresh = useCallback(() => run(false), [run]);
  return { data, isLoading, error, refresh };
}

/**
 * What {@link useSoftwareUpdateStatus} returns.
 *
 * @stability experimental
 */
export interface SoftwareUpdateStatusState {
  /** The status, null until loaded. */
  status: SoftwareUpdateStatus | null;
  /** True during the first load. */
  isLoading: boolean;
  /** Why the last load failed. */
  error: string | null;
  /** Re-reads without raising `isLoading`. */
  refresh: () => Promise<void>;
}

/**
 * The deployed version, the runner, the latest check and the active run.
 *
 * @param options - see {@link UseSoftwareUpdateOptions}.
 * @returns the status and its load state.
 *
 * @stability experimental
 */
export function useSoftwareUpdateStatus(options: UseSoftwareUpdateOptions = {}): SoftwareUpdateStatusState {
  const api = useSoftwareUpdateApi(options.api);
  const load = useCallback(() => api.getStatus(), [api]);
  const { data, isLoading, error, refresh } = useLoad(load, 'Could not load the software update status.');
  return { status: data, isLoading, error, refresh };
}

/**
 * What {@link useSoftwareUpdateForm} returns.
 *
 * @stability experimental
 */
export interface SoftwareUpdateFormState {
  /** The wizard's defaults, switches and steps; null until loaded. */
  form: SoftwareUpdateForm | null;
  /** True during the first load. */
  isLoading: boolean;
  /** Why the last load failed. */
  error: string | null;
  /** Re-reads. */
  refresh: () => Promise<void>;
}

/**
 * The update wizard's defaults, switches and built-in steps.
 *
 * @param options - see {@link UseSoftwareUpdateOptions}.
 * @returns the form and its load state.
 *
 * @stability experimental
 */
export function useSoftwareUpdateForm(options: UseSoftwareUpdateOptions = {}): SoftwareUpdateFormState {
  const api = useSoftwareUpdateApi(options.api);
  const load = useCallback(() => api.getForm(), [api]);
  const { data, isLoading, error, refresh } = useLoad(load, 'Could not load the update form.');
  return { form: data, isLoading, error, refresh };
}

/**
 * What {@link useSoftwareUpdateRuns} returns.
 *
 * @stability experimental
 */
export interface SoftwareUpdateRunsState {
  /** The runs on this page. */
  runs: SoftwareUpdateRun[];
  /** Every run. */
  total: number;
  /** True while loading. */
  isLoading: boolean;
  /** Why the last load failed. */
  error: string | null;
  /** Re-reads. */
  refresh: () => Promise<void>;
}

/**
 * One page of the run history.
 *
 * @param query - the page (one-based) and page size.
 * @param options - see {@link UseSoftwareUpdateOptions}.
 * @returns the page and its load state.
 *
 * @stability experimental
 */
export function useSoftwareUpdateRuns(
  query: SoftwareUpdateRunsQuery = {},
  options: UseSoftwareUpdateOptions = {},
): SoftwareUpdateRunsState {
  const api = useSoftwareUpdateApi(options.api);
  const { page, pageSize } = query;
  const load = useCallback(
    () => api.listRuns({ ...(page === undefined ? {} : { page }), ...(pageSize === undefined ? {} : { pageSize }) }),
    [api, page, pageSize],
  );
  const { data, isLoading, error, refresh } = useLoad<SoftwareUpdateRunPage>(load, 'Could not load the update history.');
  return { runs: data?.items ?? [], total: data?.total ?? 0, isLoading, error, refresh };
}

/**
 * Options of {@link useSoftwareUpdateCheck}.
 *
 * @stability experimental
 */
export interface UseSoftwareUpdateCheckOptions extends UseSoftwareUpdateOptions {
  /** How often to re-read the status while waiting. Default 2 s. */
  pollMs?: number;
  /** How long to wait for the runner. Default {@link SOFTWARE_UPDATE_CHECK_TIMEOUT_MS}. */
  timeoutMs?: number;
}

/**
 * One call of {@link SoftwareUpdateCheckState.check}.
 *
 * @stability experimental
 */
export interface SoftwareUpdateCheckInput {
  /** The git ref to look at; absent looks at the tracked ref. */
  ref?: string | undefined;
  /** Aborting it stops the wait; `check` then resolves with null and sets no error. */
  signal?: AbortSignal | undefined;
}

/**
 * What {@link useSoftwareUpdateCheck} returns.
 *
 * @stability experimental
 */
export interface SoftwareUpdateCheckState {
  /** True from the request until the runner answered (or the wait ran out). */
  checking: boolean;
  /** Why the check could not be asked for or answered. */
  error: string | null;
  /** Asks the runner; resolves with its answer, or null (see `error`). */
  check: (input?: SoftwareUpdateCheckInput) => Promise<CheckResult | null>;
}

/**
 * "Check for updates": `POST /check`, then re-reads the status until its
 * `lastCheck.runId` is the request's.
 *
 * @param options - see {@link UseSoftwareUpdateCheckOptions}.
 * @returns the check state.
 *
 * @stability experimental
 */
export function useSoftwareUpdateCheck(options: UseSoftwareUpdateCheckOptions = {}): SoftwareUpdateCheckState {
  const api = useSoftwareUpdateApi(options.api);
  const pollMs = options.pollMs ?? SOFTWARE_UPDATE_POLL_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? SOFTWARE_UPDATE_CHECK_TIMEOUT_MS;
  const mounted = useIsMounted();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const latest = useRef(0);

  const check = useCallback(
    async ({ ref, signal }: SoftwareUpdateCheckInput = {}): Promise<CheckResult | null> => {
      const ticket = ++latest.current;
      let over = false;
      const stopped = () => over || signal?.aborted === true || !mounted();
      const current = () => mounted() && ticket === latest.current;

      const ask = async (): Promise<CheckResult | null> => {
        const { runId } = await api.startCheck(ref ? { ref } : undefined);
        while (!stopped()) {
          await new Promise((resolve) => setTimeout(resolve, pollMs));
          if (stopped()) return null;
          try {
            const status = await api.getStatus();
            if (status.lastCheck?.runId === runId) return stopped() ? null : status.lastCheck;
          } catch (err) {
            if (!isServerRestartingError(err)) throw err;
          }
        }
        return null;
      };

      // The wait ends by the clock or the signal even while a request hangs.
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      const end = new Promise<'timeout' | null>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), timeoutMs);
        onAbort = () => resolve(null);
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort);
      });

      setChecking(true);
      setError(null);
      try {
        const answer = await Promise.race([ask(), end]);
        if (answer !== 'timeout') return answer;
        if (current()) setError('The host runner did not answer the check in time. Check that the runner is installed and running.');
        return null;
      } catch (err) {
        if (current()) setError(softwareUpdateErrorMessage(err, 'Could not check for updates.'));
        return null;
      } finally {
        over = true;
        clearTimeout(timer);
        if (onAbort) signal?.removeEventListener('abort', onAbort);
        if (current()) setChecking(false);
      }
    },
    [api, mounted, pollMs, timeoutMs],
  );

  return { checking, error, check };
}

/**
 * What {@link useSoftwareUpdateActions} returns.
 *
 * @stability experimental
 */
export interface SoftwareUpdateActions {
  /** True while a write is in flight. */
  pending: boolean;
  /** Why the last write was refused. */
  error: string | null;
  /** The API's code for that refusal, e.g. `SOFTWARE_UPDATE_VERSION_NOT_NEWER`; null without one. */
  errorCode: string | null;
  /** Clears `error`. */
  reset: () => void;
  /** Starts an update; resolves with the API's answer, or null (see `error`). */
  start: (input: StartSoftwareUpdateInput) => Promise<StartSoftwareUpdateResponse | null>;
  /** Cancels a run; resolves with the run, or null (see `error`). */
  cancel: (id: string) => Promise<SoftwareUpdateRun | null>;
}

/**
 * Start and cancel.
 *
 * @param options - see {@link UseSoftwareUpdateOptions}.
 * @returns the actions.
 *
 * @stability experimental
 */
export function useSoftwareUpdateActions(options: UseSoftwareUpdateOptions = {}): SoftwareUpdateActions {
  const api = useSoftwareUpdateApi(options.api);
  const mounted = useIsMounted();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ message: string; code: string | null } | null>(null);

  const perform = useCallback(
    async <T>(call: () => Promise<T>, fallback: string): Promise<T | null> => {
      setPending(true);
      setFailure(null);
      try {
        return await call();
      } catch (err) {
        if (mounted()) {
          setFailure({
            message: softwareUpdateErrorMessage(err, fallback),
            code: isPlatformApiError(err) ? (err.code ?? null) : null,
          });
        }
        return null;
      } finally {
        if (mounted()) setPending(false);
      }
    },
    [mounted],
  );

  const start = useCallback(
    (input: StartSoftwareUpdateInput) => perform(() => api.startRun(input), 'Could not start the update.'),
    [api, perform],
  );
  const cancel = useCallback((id: string) => perform(() => api.cancelRun(id), 'Could not cancel the update.'), [api, perform]);
  const reset = useCallback(() => setFailure(null), []);

  const error = failure?.message ?? null;
  const errorCode = failure?.code ?? null;
  return useMemo(
    () => ({ pending, error, errorCode, reset, start, cancel }),
    [pending, error, errorCode, reset, start, cancel],
  );
}

/**
 * Options of {@link useSoftwareUpdateRunProgress}.
 *
 * @stability experimental
 */
export interface UseSoftwareUpdateRunProgressOptions extends UseSoftwareUpdateOptions {
  /** The poll period while the run is active. Default {@link SOFTWARE_UPDATE_POLL_INTERVAL_MS}; 0 polls never. */
  intervalMs?: number;
  /** The longest back-off while the server restarts. Default {@link SOFTWARE_UPDATE_MAX_BACKOFF_MS}. */
  maxBackoffMs?: number;
  /** How many events to keep. Default {@link SOFTWARE_UPDATE_LOG_LIMIT}. */
  logLimit?: number;
}

/**
 * What {@link useSoftwareUpdateRunProgress} returns.
 *
 * @stability experimental
 */
export interface SoftwareUpdateRunProgress {
  /** The run as last read; null until loaded. */
  run: SoftwareUpdateRun | null;
  /** Every event read so far, oldest first, capped at the log limit. */
  events: RunnerEvent[];
  /** True while requests fail the way a restarting server does. */
  reconnecting: boolean;
  /** Why the last read failed (not a restart). */
  error: string | null;
  /** True once the run has ended and every event was read. */
  finished: boolean;
  /** Reads now, outside the poll. */
  refresh: () => Promise<void>;
}

/**
 * Follows one run: the run and its events cursor, every 2 seconds while it is
 * active, through a server restart. Changing `runId` starts over.
 *
 * @param runId - the run to follow, or null for none.
 * @param options - see {@link UseSoftwareUpdateRunProgressOptions}.
 * @returns the progress.
 *
 * @stability experimental
 */
export function useSoftwareUpdateRunProgress(
  runId: string | null,
  options: UseSoftwareUpdateRunProgressOptions = {},
): SoftwareUpdateRunProgress {
  const api = useSoftwareUpdateApi(options.api);
  const intervalMs = options.intervalMs ?? SOFTWARE_UPDATE_POLL_INTERVAL_MS;
  const maxBackoffMs = options.maxBackoffMs ?? SOFTWARE_UPDATE_MAX_BACKOFF_MS;
  const logLimit = options.logLimit ?? SOFTWARE_UPDATE_LOG_LIMIT;
  const mounted = useIsMounted();

  const [run, setRun] = useState<SoftwareUpdateRun | null>(null);
  const [events, setEvents] = useState<RunnerEvent[]>([]);
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [finished, setFinished] = useState(false);

  // The cursor and the schedule live in refs: a tick reads the latest values
  // without re-creating the poll.
  const cursor = useRef({ runId, after: 0, eventsDone: false, runFinal: false, stopped: false });
  const inFlight = useRef(false);
  const nextAt = useRef(0);
  const backoff = useRef(0);

  useEffect(() => {
    cursor.current = { runId, after: 0, eventsDone: false, runFinal: false, stopped: runId === null };
    inFlight.current = false;
    nextAt.current = 0;
    backoff.current = 0;
    setRun(null);
    setEvents([]);
    setReconnecting(false);
    setError(null);
    setFinished(false);
  }, [runId]);

  const read = useCallback(async () => {
    const current = cursor.current;
    const id = current.runId;
    if (id === null || inFlight.current) return;
    inFlight.current = true;
    try {
      const nextRun = await api.getRun(id);
      if (!mounted() || cursor.current.runId !== id) return;
      setRun(nextRun);
      current.runFinal = !isSoftwareUpdateRunActive(nextRun.status);

      // Drain the cursor: a page at the limit means more are waiting.
      const fresh: RunnerEvent[] = [];
      let high = current.after;
      for (let page = 0; page < 4; page += 1) {
        const answer = await api.getEvents(id, { after: current.after });
        if (!mounted() || cursor.current.runId !== id) return;
        // A repeated page (a retry after a reconnect, an older runner) never shows a line twice.
        for (const event of answer.events) {
          if (event.seq > high) {
            fresh.push(event);
            high = event.seq;
          }
        }
        current.after = Math.max(current.after, answer.nextAfter);
        current.eventsDone = answer.done;
        if (answer.done || answer.events.length < EVENTS_PAGE_MAX) break;
      }
      if (fresh.length > 0) {
        setEvents((previous) => {
          const merged = previous.concat(fresh);
          return merged.length > logLimit ? merged.slice(merged.length - logLimit) : merged;
        });
      }
      backoff.current = 0;
      nextAt.current = Date.now() + intervalMs;
      setReconnecting(false);
      setError(null);
      // A finished run whose events never report `done` (an older runner)
      // stops with the run.
      if (current.runFinal && (current.eventsDone || fresh.length === 0)) {
        current.stopped = true;
        setFinished(true);
      }
    } catch (err) {
      if (!mounted() || cursor.current.runId !== id) return;
      if (isServerRestartingError(err)) {
        backoff.current = Math.min(maxBackoffMs, backoff.current === 0 ? intervalMs : Math.round(backoff.current * 1.5));
        nextAt.current = Date.now() + backoff.current;
        setReconnecting(true);
        return;
      }
      setReconnecting(false);
      setError(softwareUpdateErrorMessage(err, 'Could not read the update’s progress.'));
      if (isPlatformApiError(err) && err.status === 404) current.stopped = true;
      nextAt.current = Date.now() + intervalMs;
    } finally {
      inFlight.current = false;
    }
  }, [api, intervalMs, logLimit, maxBackoffMs, mounted]);

  // First read as soon as there is a run to follow.
  useEffect(() => {
    if (runId !== null) void read();
  }, [runId, read]);

  // The poll ticks at half the period so a back-off is honoured to within a
  // second; a tick before `nextAt` does nothing.
  const tickMs = intervalMs <= 0 ? 0 : Math.max(250, Math.floor(intervalMs / 2));
  useVisiblePolling(() => {
    if (cursor.current.stopped || Date.now() < nextAt.current) return;
    void read();
  }, tickMs);

  const refresh = useCallback(() => read(), [read]);
  return { run, events, reconnecting, error, finished, refresh };
}
