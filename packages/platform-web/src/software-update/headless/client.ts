// =============================================================================
// The software update client (epic #1228, story #1233): the
// `/api/admin/software-update` routes
// =============================================================================
//
// Every route is a SYSTEM route behind the `admin` role: reads need
// `software_update:read`, writes (check, start, cancel) need
// `software_update:write`. The transport (`PlatformApiClient`) prefixes `/api`
// and unwraps the `{ data }` envelope. The API decides who may do what and
// whether an update may start; the client only builds paths.
// =============================================================================

import type {
  SoftwareUpdateCheckRequest,
  SoftwareUpdateEventsResponse,
  SoftwareUpdateForm,
  SoftwareUpdateRun,
  SoftwareUpdateStatus,
  StartSoftwareUpdateInput,
} from '@marinoscar/platform-contract/software-update';

import type { PlatformApiClient } from '../../core/index.js';

/**
 * The route base of the software update slice, relative to the API root (`/api`).
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_BASE_PATH = '/admin/software-update';

/**
 * One page of `GET /admin/software-update/runs`.
 *
 * @stability experimental
 */
export interface SoftwareUpdateRunPage {
  /** The runs on this page, newest first. */
  items: SoftwareUpdateRun[];
  /** Every run. */
  total: number;
  /** The page, from 1. */
  page: number;
  /** Rows per page. */
  pageSize: number;
  /** Pages in all. */
  totalPages: number;
}

/**
 * The paging of a run list request (one-based, as on the wire).
 *
 * @stability experimental
 */
export interface SoftwareUpdateRunsQuery {
  /** One-based page; default 1. */
  page?: number;
  /** Rows per page; default the API's (20). */
  pageSize?: number;
}

/**
 * The cursor of an events request.
 *
 * @stability experimental
 */
export interface SoftwareUpdateEventsQuery {
  /** Only events with a `seq` above this; default 0. */
  after?: number;
  /** At most this many events. */
  limit?: number;
}

/**
 * `POST /admin/software-update/runs` answer (202).
 *
 * @stability experimental
 */
export interface StartSoftwareUpdateResponse {
  /** The run, `queued`. */
  run: SoftwareUpdateRun;
  /** Where to follow it. */
  links: {
    /** The run. */
    self: string;
    /** Its events cursor. */
    events: string;
  };
}

/**
 * `POST /admin/software-update/check` answer (202).
 *
 * @stability experimental
 */
export interface SoftwareUpdateCheckStarted {
  /** The check request's id; `lastCheck.runId` carries it once the runner answered. */
  runId: string;
}

/**
 * The software update calls.
 *
 * @stability experimental
 */
export interface SoftwareUpdateApi {
  /** `GET /`: the deployed version, the runner, the latest check, the active run. */
  getStatus(): Promise<SoftwareUpdateStatus>;
  /** `GET /form`: the wizard's defaults, switches and steps. */
  getForm(): Promise<SoftwareUpdateForm>;
  /** `GET /runs`: the run history, newest first. */
  listRuns(query?: SoftwareUpdateRunsQuery): Promise<SoftwareUpdateRunPage>;
  /** `GET /runs/:id`: one run, reconciled with the host first. */
  getRun(id: string): Promise<SoftwareUpdateRun>;
  /** `GET /runs/:id/events`: the events after a cursor. */
  getEvents(id: string, query?: SoftwareUpdateEventsQuery): Promise<SoftwareUpdateEventsResponse>;
  /** `POST /check`: ask the host runner what the remote has, for a ref or the tracked one. */
  startCheck(input?: SoftwareUpdateCheckRequest): Promise<SoftwareUpdateCheckStarted>;
  /** `POST /runs`: start an update. */
  startRun(input: StartSoftwareUpdateInput): Promise<StartSoftwareUpdateResponse>;
  /** `POST /runs/:id/cancel`: cancel a run. */
  cancelRun(id: string): Promise<SoftwareUpdateRun>;
}

function queryString(values: Readonly<Record<string, number | undefined>>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

/**
 * The software update client over the app's transport.
 *
 * @param api - the app's transport (`usePlatformApi()`).
 * @returns the client.
 *
 * @example
 * ```ts
 * const updates = createSoftwareUpdateApi(usePlatformApi());
 * const { runner, deployed } = await updates.getStatus();
 * ```
 *
 * @extensionPoint hook
 * @stability experimental
 */
export function createSoftwareUpdateApi(api: PlatformApiClient): SoftwareUpdateApi {
  const run = (id: string) => `${SOFTWARE_UPDATE_BASE_PATH}/runs/${encodeURIComponent(id)}`;
  return {
    getStatus: () => api.get<SoftwareUpdateStatus>(SOFTWARE_UPDATE_BASE_PATH),
    getForm: () => api.get<SoftwareUpdateForm>(`${SOFTWARE_UPDATE_BASE_PATH}/form`),
    listRuns: (query = {}) =>
      api.get<SoftwareUpdateRunPage>(
        `${SOFTWARE_UPDATE_BASE_PATH}/runs${queryString({ page: query.page, pageSize: query.pageSize })}`,
      ),
    getRun: (id) => api.get<SoftwareUpdateRun>(run(id)),
    getEvents: (id, query = {}) =>
      api.get<SoftwareUpdateEventsResponse>(`${run(id)}/events${queryString({ after: query.after, limit: query.limit })}`),
    startCheck: (input) =>
      input?.ref
        ? api.post<SoftwareUpdateCheckStarted>(`${SOFTWARE_UPDATE_BASE_PATH}/check`, { ref: input.ref })
        : api.post<SoftwareUpdateCheckStarted>(`${SOFTWARE_UPDATE_BASE_PATH}/check`),
    startRun: (input) => api.post<StartSoftwareUpdateResponse>(`${SOFTWARE_UPDATE_BASE_PATH}/runs`, input),
    cancelRun: (id) => api.post<SoftwareUpdateRun>(`${run(id)}/cancel`),
  };
}

