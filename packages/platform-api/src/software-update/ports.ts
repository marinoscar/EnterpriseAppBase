// =============================================================================
// The software-update slice's host ports (epic #1228, story #1232)
// =============================================================================
//
// One OPTIONAL token. The slice never imports the db-backup slice: the app
// binds the token to a ready-made binding the db-backup slice exports
// (`DbBackupSoftwareUpdateBackup`), or to nothing, in which case an update
// that asks for a backup fails with `BACKUP_UNAVAILABLE` and the form
// pre-unticks it.
// =============================================================================

/**
 * Injection token of the app's {@link SoftwareUpdateBackup}. Optional.
 *
 * @example
 * ```ts
 * { provide: SOFTWARE_UPDATE_BACKUP, useExisting: DbBackupSoftwareUpdateBackup }
 * ```
 *
 * @extensionPoint token
 * @stability experimental
 */
export const SOFTWARE_UPDATE_BACKUP: unique symbol = Symbol.for('@marinoscar/platform/software-update/BACKUP');

/** Whether a backup can start. @stability experimental */
export interface SoftwareUpdateBackupAvailability {
  /** True when a backup can be started now. */
  available: boolean;
  /** Why not, when `available` is false. */
  reason?: string;
}

/** A started backup. @stability experimental */
export interface SoftwareUpdateBackupStarted {
  /** The backup run to poll. */
  backupRunId: string;
}

/**
 * Takes the database backup that precedes an update.
 *
 * @stability experimental
 */
export interface SoftwareUpdateBackup {
  /** Whether a backup can be started now, and if not, why. Never throws. */
  availability(): Promise<SoftwareUpdateBackupAvailability>;
  /**
   * Starts a backup on behalf of `userId`.
   *
   * @returns the id to poll with {@link status}.
   */
  start(input: { userId: string }): Promise<SoftwareUpdateBackupStarted>;
  /** The backup's state: `running` until it settles. A vanished backup is `failed`. */
  status(id: string): Promise<'running' | 'succeeded' | 'failed'>;
}
