// =============================================================================
// Software update permissions (epic #1228, story #1232)
// =============================================================================
//
// Pure data. The app's permission manifest registers it (`manifest/
// platform-permissions.ts`); after a change run `npm run catalog:permissions
// --workspace=api`. SYSTEM scope, `admin` only: an update replaces the running
// application, so no organization role may hold either.
// =============================================================================

import type { PermissionDeclaration } from '../core/index';

/**
 * One permission this slice declares.
 *
 * @typeParam Id - the permission string.
 *
 * @stability experimental
 */
export type SoftwareUpdatePermissionDeclaration<Id extends string = string> = PermissionDeclaration<Id>;

/**
 * The software-update permissions: system scope, `admin` only. The admin
 * `Software update` card declares `software_update:read`, the exact string
 * `SoftwareUpdateController` enforces on its reads.
 *
 * @example
 * ```ts
 * registerPermissions(SOFTWARE_UPDATE_PERMISSIONS);
 * ```
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_PERMISSIONS: {
  /** `software_update:read`: view the deployed version, the latest check and the update runs. */
  readonly SOFTWARE_UPDATE_READ: SoftwareUpdatePermissionDeclaration<'software_update:read'>;
  /** `software_update:write`: check for updates, start an update and cancel one. */
  readonly SOFTWARE_UPDATE_WRITE: SoftwareUpdatePermissionDeclaration<'software_update:write'>;
} = {
  SOFTWARE_UPDATE_READ: {
    id: 'software_update:read',
    description: 'View the deployed version, the latest update check and update runs',
    scope: 'system',
    defaultGrants: ['admin'],
  },
  SOFTWARE_UPDATE_WRITE: {
    id: 'software_update:write',
    description: 'Check for updates, update the deployed application and cancel an update',
    scope: 'system',
    defaultGrants: ['admin'],
  },
};
