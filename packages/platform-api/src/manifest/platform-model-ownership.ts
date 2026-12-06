// =============================================================================
// Platform model ownership inventory (issue #725, PP-6.5; packaged by #866)
// =============================================================================
//
// Every platform model is exactly one kind (see
// `@marinoscar/platform-api/core` `OwnershipKind`):
//
//   org           NOT NULL `org_id`, row-level security FORCED. Reached through
//                 `PrismaService.forOrg` / `runInOrg`, or the system client.
//   org-optional  nullable `org_id`, no row-level security.
//   user          personal to one user; no organisation.
//   system        deployment-wide; no organisation.
//
// The base entries were the reference app's
// `prisma/ownership/platform-model-ownership.ts`, moved unchanged; the sharing,
// settings, credentials and android-app slices classify their own models and
// are appended in the order the reference app registered them (append-only).
// `registerPlatformModelOwnership()` registers them, then the app's own, in
// core's `modelOwnershipRegistry`. The app's tripwires
// (test/tenancy/model-ownership.spec.ts, rls-coverage.db.spec.ts) and this
// package's test/manifest/ spec fail when a model has no entry, when an `org`
// model lacks the column or the policy, or a table carries `org_id` without
// its model saying why.
// =============================================================================

import { registerModelOwnership, type ModelOwnershipDef } from '../core/index';
import { ANDROID_APP_MODEL_OWNERSHIP } from '../android-app/index';
import { CREDENTIALS_MODEL_OWNERSHIP } from '../credentials/index';
import { SETTINGS_MODEL_OWNERSHIP } from '../settings/index';
import { SHARING_MODEL_OWNERSHIP } from '../sharing/index';

/** The base, identity, notifications, jobs, AI, storage and db-backup classifications. */
const BASE_MODEL_OWNERSHIP: readonly ModelOwnershipDef[] = [
  // ---------------------------------------------------------------------------
  // org: tenant data. Policy `<table>_org_isolation`, FORCE ROW LEVEL SECURITY.
  // ---------------------------------------------------------------------------
  {
    model: 'StorageObject',
    kind: 'org',
    rationale: 'An uploaded file belongs to the organisation it was uploaded in; another organisation must never list, fetch or sign it.',
  },
  {
    model: 'StorageObjectChunk',
    kind: 'org',
    rationale:
      'A multipart-upload part of a StorageObject. Carries its own org_id (a policy cannot join through its parent) and a composite foreign key (object_id, org_id) to the parent, so a chunk can never point at another organisation\'s object.',
  },
  {
    model: 'AiRun',
    kind: 'org',
    rationale: 'A background AI run holds the full prompt of a user of one organisation; it is that organisation\'s data.',
  },
  {
    model: 'AiUsageEvent',
    kind: 'org',
    orgField: 'orgId',
    rationale:
      'One provider round trip, attributed to the organisation that made it. The column stays nullable so a deployment-wide event (a catalogue sync) and the history of a deleted organisation (onDelete SetNull) survive; the policy then shows such a row to the system client only.',
  },

  // ---------------------------------------------------------------------------
  // org-optional: a nullable org_id, no row-level security in this release.
  // ---------------------------------------------------------------------------
  {
    model: 'AuditEvent',
    kind: 'org-optional',
    rationale:
      'Audit history outlives the organisation (onDelete SetNull) and system events (settings, backups, restores) belong to no organisation, so org_id is NULL for them. Organisation audit views come later; until then the table is read by administrators only.',
  },
  {
    model: 'Job',
    kind: 'org-optional',
    rationale:
      'The job queue. org_id (#734) records whose work a job is, and is NULL for a system job (housekeeping, fleet sweeps, backups) and after its organisation is deleted (onDelete SetNull). No row-level security, deliberately: the claim is one cross-organisation statement; isolation is at the API (system routes), and a handler reaches tenant tables through JobScope.run.',
  },

  // ---------------------------------------------------------------------------
  // user: personal data, reached with forUser; no organisation.
  // ---------------------------------------------------------------------------
  { model: 'UserSettings', kind: 'user', rationale: "The user's own preferences." },
  { model: 'Notification', kind: 'user', rationale: "A user's inbox entry." },
  { model: 'NotificationDelivery', kind: 'user', rationale: "A delivery attempt of one user's notification." },
  { model: 'PushSubscription', kind: 'user', rationale: "A user's own browser push endpoint." },
  { model: 'UserAiKey', kind: 'user', rationale: "A user's own bring-your-own AI key." },
  { model: 'UserIdentity', kind: 'user', rationale: 'A provider identity the user signs in with.' },
  {
    model: 'RefreshToken',
    kind: 'user',
    orgReference: 'orgId',
    rationale: 'A rotating session credential. org_id records the organisation the session is active in; it is read at refresh, before any scope exists, so it carries no policy.',
  },
  {
    model: 'PersonalAccessToken',
    kind: 'user',
    orgReference: 'orgId',
    rationale: 'A user\'s API token. org_id binds the token to an organisation; it is read at authentication, before any scope exists, so it carries no policy.',
  },
  {
    model: 'DeviceCode',
    kind: 'user',
    orgReference: 'orgId',
    rationale: 'A device-authorization exchange. org_id records the approver\'s organisation; read before any scope exists, so it carries no policy.',
  },

  // ---------------------------------------------------------------------------
  // system: deployment-wide tables.
  // ---------------------------------------------------------------------------
  { model: 'User', kind: 'system', rationale: 'The identity itself, read across organisations at login. A Membership links it to organisations.' },
  { model: 'SystemSettings', kind: 'system', rationale: 'Deployment-wide settings.' },
  { model: 'AiModel', kind: 'system', rationale: 'The deployment-wide AI model catalogue.' },
  { model: 'Role', kind: 'system', rationale: 'Global role rows (system and org scoped).' },
  { model: 'Permission', kind: 'system', rationale: 'Global permission rows.' },
  { model: 'RolePermission', kind: 'system', rationale: 'Global role-to-permission grants.' },
  { model: 'UserRole', kind: 'system', rationale: "A user's system role assignment; operates the deployment, not an organisation." },
  { model: 'AllowedEmail', kind: 'system', rationale: 'The deployment-wide sign-in allowlist.' },
  { model: 'DatabaseBackupRun', kind: 'system', rationale: 'A deployment-wide database backup or restore record.' },
  { model: 'SoftwareUpdateRun', kind: 'system', rationale: 'A deployment-wide software update run. No row-level security, like jobs: at most one is active, enforced by a raw-SQL partial unique index.' },
  { model: 'WorkerNode', kind: 'system', rationale: 'A deployment-wide worker node.' },
  { model: 'NodeCredential', kind: 'system', rationale: 'A deployment-wide worker-node credential.' },
  { model: 'WorkerNodeEvent', kind: 'system', rationale: 'An event a deployment-wide worker node reported about itself; cascades with the node.' },
  {
    model: 'AlertRule',
    kind: 'system',
    orgReference: 'orgId',
    rationale: 'A deployment-wide alert rule over the deployment telemetry and fleet. org_id is reserved (always NULL in v1) and is not a foreign key, so there is no policy.',
  },
  { model: 'AlertIncident', kind: 'system', rationale: 'One deployment-wide alert rule breached for one label set; cascades with its rule.' },
  { model: 'JobStatsRollup', kind: 'system', rationale: 'Deployment-wide queue statistics.' },
  { model: 'JobNodeSecret', kind: 'system', rationale: 'The handle of a credential brokered to a node for one job; never material.' },
  { model: 'NotificationBroadcast', kind: 'system', rationale: 'An administrator broadcast to the deployment. Organisation targeting is #738.' },
  { model: 'Organization', kind: 'system', rationale: 'The tenant itself, read across organisations at login and guarded by service code.' },
  {
    model: 'Membership',
    kind: 'system',
    orgReference: 'orgId',
    rationale: 'Links a user to an organisation; read across organisations at login, guarded by service code, so no policy.',
  },
  {
    model: 'Invite',
    kind: 'system',
    orgReference: 'orgId',
    rationale: 'An invitation to an organisation; read before the invitee has any scope, so no policy.',
  },
];

/**
 * The webhooks slice's two org tables (#1046). Both carry a nullable `org_id`
 * (NULL only for a `system`-scope endpoint and its deliveries) under forced
 * row-level security, like `AiUsageEvent`.
 */
const WEBHOOKS_MODEL_OWNERSHIP: readonly ModelOwnershipDef[] = [
  {
    model: 'WebhookEndpoint',
    kind: 'org',
    orgField: 'orgId',
    rationale:
      "An organization's (or a member's) outbound webhook destination. The column stays nullable so a system-scope endpoint, which belongs to no organization, can exist; the policy then shows such a row to the system client only.",
  },
  {
    model: 'WebhookDelivery',
    kind: 'org',
    orgField: 'orgId',
    rationale:
      "One event's delivery to one endpoint, carrying the event body. Carries the endpoint's org_id (a policy cannot join through its parent); NULL for a system-scope endpoint's deliveries, visible to the system client only.",
  },
];

/**
 * The storage slice's copy-only provider migration tables (#1093), under
 * forced row-level security on `org_id`.
 */
const STORAGE_MIGRATION_MODEL_OWNERSHIP: readonly ModelOwnershipDef[] = [
  {
    model: 'StorageMigrationRun',
    kind: 'org',
    orgField: 'orgId',
    rationale:
      'A copy-only storage provider migration run. Deployment-wide today, so its nullable org_id is NULL and the policy shows the row to the system client only; the column lets a future organization-owned run need no migration.',
  },
  {
    model: 'StorageMigrationItem',
    kind: 'org',
    rationale:
      "One object of a migration run. Carries its object's org_id (a policy cannot join through its parent) and a composite foreign key (object_id, org_id) to the object, so an item can never point at another organisation's object.",
  },
];

/**
 * The OAuth server's five tables (PP-15.2, #1180). None is under row-level
 * security: they are resolved at /authorize and the token endpoint, before any
 * organization scope exists, like `PersonalAccessToken`.
 */
const OAUTH_MODEL_OWNERSHIP: readonly ModelOwnershipDef[] = [
  { model: 'OAuthClient', kind: 'system', rationale: 'A registered, dynamic or metadata-document client: deployment data, resolved before any scope exists.' },
  {
    model: 'OAuthAuthorizationRequest',
    kind: 'user',
    rationale: 'A short-lived authorization request waiting for one user to consent; resolved before any scope exists.',
  },
  {
    model: 'OAuthGrant',
    kind: 'user',
    orgReference: 'orgId',
    rationale: "A user's consent to a client. org_id records the organisation the grant acts in; it is read at the token endpoint, before any scope exists, so it carries no policy.",
  },
  { model: 'OAuthAuthorizationCode', kind: 'user', rationale: "A single-use code of a user's grant; reached through the grant, before any scope exists." },
  { model: 'OAuthToken', kind: 'user', rationale: "An access or refresh token of a user's grant; read at authentication, before any scope exists." },
];

/**
 * Every platform model's ownership kind (`org`, `org-optional`, `user` or
 * `system`), in registration order: the base inventory, then the sharing,
 * settings, credentials, android-app and webhooks slices' own classifications.
 *
 * @stability experimental
 */
export const PLATFORM_MODEL_OWNERSHIP: readonly ModelOwnershipDef[] = Object.freeze([
  ...BASE_MODEL_OWNERSHIP,
  // The sharing slice's org tables (#728).
  ...SHARING_MODEL_OWNERSHIP,
  // The settings slice's org table (#733).
  ...SETTINGS_MODEL_OWNERSHIP,
  // The credentials slice's three models (#735).
  ...CREDENTIALS_MODEL_OWNERSHIP,
  // The android-app slice's release table.
  ...ANDROID_APP_MODEL_OWNERSHIP,
  // The webhooks slice's two org tables (#1046).
  ...WEBHOOKS_MODEL_OWNERSHIP,
  // The storage slice's provider-migration tables (#1093).
  ...STORAGE_MIGRATION_MODEL_OWNERSHIP,
  // The OAuth server tables (PP-15.2, #1180).
  ...OAUTH_MODEL_OWNERSHIP,
]);

/**
 * Registers {@link PLATFORM_MODEL_OWNERSHIP} in core's
 * `modelOwnershipRegistry`, then the app's own classifications, so a
 * collision with a platform entry names the app. Call it once, at import
 * time, from the app's model ownership manifest.
 *
 * @param appModels - the app's own classifications (typed with its own model names if it likes).
 * @throws RegistryError `INVALID_ENTRY`, `DUPLICATE_ID` or `FROZEN`.
 *
 * @example
 * ```ts
 * registerPlatformModelOwnership(APP_MODEL_OWNERSHIP);
 * ```
 *
 * @extensionPoint registry
 * @stability experimental
 */
export function registerPlatformModelOwnership<TModel extends string>(appModels: readonly ModelOwnershipDef<TModel>[] = []): void {
  registerModelOwnership(PLATFORM_MODEL_OWNERSHIP);
  registerModelOwnership(appModels);
}
