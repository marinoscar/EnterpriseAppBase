// =============================================================================
// Where the cron-enqueue-only rule looks (issues #353, #694, #703, #734)
// =============================================================================
//
// The API's own sources, plus every platform slice whose `@Cron` tasks run in
// this API and whose source lives in this repository. A slice that moves out
// of `apps/api/src` (the telemetry slice did, #703: its
// `TelemetryRetentionTask`), or ships a cron of its own (the sharing slice's
// `GrantsPruneTask`, #729), is still this application's cron, so the rule
// must still see it. The jobs and nodes slices moved out too (#734), with the
// three permanent exemptions. Shared by the `cron-enqueue-only` and
// `on-event-no-io` conformance suites (`conformance.spec.ts`) and the proof that the roots are scanned
// (`cron-source-roots.spec.ts`).
// =============================================================================

import { join } from 'node:path';

const REPO = join(__dirname, '..', '..', '..', '..');

/** The API's own source root. */
export const API_SOURCE_ROOT = join(REPO, 'apps', 'api', 'src');

/** The packaged telemetry slice's source root. */
export const TELEMETRY_SLICE_SOURCE_ROOT = join(REPO, 'packages', 'platform-api', 'src', 'telemetry');

/** The packaged sharing slice's source root (#729: `GrantsPruneTask`). */
export const SHARING_SLICE_SOURCE_ROOT = join(REPO, 'packages', 'platform-api', 'src', 'sharing');

/** The packaged jobs slice's source root (#734: the queue's crons, two of the three exemptions). */
export const JOBS_SLICE_SOURCE_ROOT = join(REPO, 'packages', 'platform-api', 'src', 'jobs');

/** The packaged nodes slice's source root (#734: the fleet crons and the secret sweep). */
export const NODES_SLICE_SOURCE_ROOT = join(REPO, 'packages', 'platform-api', 'src', 'nodes');

/** The packaged storage slice's source root (#736: the stale-upload cleanup cron). */
export const STORAGE_SLICE_SOURCE_ROOT = join(REPO, 'packages', 'platform-api', 'src', 'storage');

/** The packaged notifications slice's source root (#738: the `job.settled` and `nodes.node.offline` listeners). */
export const NOTIFICATIONS_SLICE_SOURCE_ROOT = join(REPO, 'packages', 'platform-api', 'src', 'notifications');

/** The packaged exports slice's source root (#744: the export expiry cron). */
export const EXPORTS_SLICE_SOURCE_ROOT = join(REPO, 'packages', 'platform-api', 'src', 'exports');

/** The packaged AI slice's source root (#739: the catalogue refresh, key recheck and usage purge crons). */
export const AI_SLICE_SOURCE_ROOT = join(REPO, 'packages', 'platform-api', 'src', 'ai');

/** The packaged db-backup slice's source root (#740: the backup schedule tick). */
export const DB_BACKUP_SLICE_SOURCE_ROOT = join(REPO, 'packages', 'platform-api', 'src', 'db-backup');

/** The packaged user-data slice's source root (#743: three jobs, no cron). */
export const USER_DATA_SLICE_SOURCE_ROOT = join(REPO, 'packages', 'platform-api', 'src', 'user-data');

/** The packaged host slice's source root (#867: the event bus, metrics and maintenance; no cron). */
export const HOST_SLICE_SOURCE_ROOT = join(REPO, 'packages', 'platform-api', 'src', 'host');

/** The packaged alerts slice's source root (#1047: the evaluation and purge crons, the node-event listener). */
export const ALERTS_SLICE_SOURCE_ROOT = join(REPO, 'packages', 'platform-api', 'src', 'alerts');

/** The packaged webhooks slice's source root (#1046: the delivery purge cron, the domain-event bridges). */
export const WEBHOOKS_SLICE_SOURCE_ROOT = join(REPO, 'packages', 'platform-api', 'src', 'webhooks');

/** The packaged software-update slice's source root (#1232: the reconcile cron). */
export const SOFTWARE_UPDATE_SLICE_SOURCE_ROOT = join(REPO, 'packages', 'platform-api', 'src', 'software-update');

/** Every root the rule scans. */
export const CRON_SOURCE_ROOTS: readonly string[] = [
  API_SOURCE_ROOT,
  TELEMETRY_SLICE_SOURCE_ROOT,
  SHARING_SLICE_SOURCE_ROOT,
  JOBS_SLICE_SOURCE_ROOT,
  NODES_SLICE_SOURCE_ROOT,
  STORAGE_SLICE_SOURCE_ROOT,
  NOTIFICATIONS_SLICE_SOURCE_ROOT,
  EXPORTS_SLICE_SOURCE_ROOT,
  AI_SLICE_SOURCE_ROOT,
  DB_BACKUP_SLICE_SOURCE_ROOT,
  USER_DATA_SLICE_SOURCE_ROOT,
  HOST_SLICE_SOURCE_ROOT,
  WEBHOOKS_SLICE_SOURCE_ROOT,
  ALERTS_SLICE_SOURCE_ROOT,
  SOFTWARE_UPDATE_SLICE_SOURCE_ROOT,
];
