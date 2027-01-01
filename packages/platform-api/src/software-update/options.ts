// =============================================================================
// `SoftwareUpdateModule.forRoot()` options (epic #1228, story #1232)
// =============================================================================
//
// Every option defaults to the deployment wiring the CLI writes: the spool
// directory and the shared secret come from `UPDATE_SPOOL_DIR` and
// `UPDATE_RUNNER_SECRET`. Those two are deployment wiring (a mount path and
// a generated secret), not a runtime-configured feature, so they are
// environment variables like `DEPLOY_INFO_PATH`.
// =============================================================================

import type { DynamicModule, ForwardReference, Type } from '@nestjs/common';

import { UPDATE_RUNNER_SECRET_ENV, UPDATE_SPOOL_DIR_ENV } from './software-update.constants';

/**
 * A module the slice needs from the app (the one that binds the optional
 * backup port, and the jobs module).
 *
 * @stability experimental
 */
export type SoftwareUpdateImport = Type<unknown> | DynamicModule | Promise<DynamicModule> | ForwardReference;

/**
 * `SoftwareUpdateModule.forRoot` options. Every field is optional.
 *
 * @extensionPoint option
 * @stability experimental
 */
export interface SoftwareUpdateModuleOptions {
  /** The spool directory (`<deployRoot>/update-spool`). Default: `process.env.UPDATE_SPOOL_DIR`. */
  spoolDir?: string;
  /** The shared HMAC secret, read on every use. Default: `process.env.UPDATE_RUNNER_SECRET`. */
  runnerSecret?: () => string | undefined;
  /** The app's CLI name, used in the hint to install the runner. Default `appctl`. */
  cliName?: string;
  /** Whether the minute cron and the boot-time reconcile run in this process. Default `true`. */
  reconcileTask?: boolean;
  /** Modules to import: the jobs module and the module binding `SOFTWARE_UPDATE_BACKUP`. */
  imports?: SoftwareUpdateImport[];
}

/**
 * The options after defaults.
 *
 * @stability experimental
 */
export interface ResolvedSoftwareUpdateModuleOptions {
  /** The spool directory, or `undefined` when none is configured. */
  readonly spoolDir: string | undefined;
  /** Reads the secret. */
  readonly runnerSecret: () => string | undefined;
  /** The CLI name. */
  readonly cliName: string;
  /** Whether the reconcile task runs here. */
  readonly reconcileTask: boolean;
  /** The imports. */
  readonly imports: readonly SoftwareUpdateImport[];
}

/**
 * Applies the defaults.
 *
 * @param options - the app's options.
 * @returns the resolved, frozen options.
 *
 * @stability experimental
 */
export function resolveSoftwareUpdateModuleOptions(
  options: SoftwareUpdateModuleOptions = {},
): ResolvedSoftwareUpdateModuleOptions {
  const envDir = process.env[UPDATE_SPOOL_DIR_ENV]?.trim();

  return Object.freeze({
    spoolDir: options.spoolDir ?? (envDir !== undefined && envDir !== '' ? envDir : undefined),
    runnerSecret: options.runnerSecret ?? ((): string | undefined => process.env[UPDATE_RUNNER_SECRET_ENV]),
    cliName: options.cliName ?? 'appctl',
    reconcileTask: options.reconcileTask !== false,
    imports: Object.freeze([...(options.imports ?? [])]),
  });
}
